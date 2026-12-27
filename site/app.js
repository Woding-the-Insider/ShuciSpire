(function () {
  'use strict';

  var E = window.ShucitaEngine;
  var LS_PROGRESS = 'shucita_progress_v1';
  var LS_GAME = 'shucita_game_v1';
  var LS_PENDING = 'shucita_pending_v1';
  var LS_FALLBACK = 'shucita_fallback_v1';

  var DB_NAME = 'shucita_db';
  var DB_VER = 1;

  var DATA_FILES = {
    words: 'data/bank_words.json',
    ce: 'data/bank_ce.json',
    syn: 'data/bank_syn.json',
    art: 'data/bank_art.json',
    'if': 'data/bank_if.json'
  };
  var TOTAL_FLOORS = 20;

  var state = {
    progress: {},
    answers: [],
    flags: [],
    pending: [],
    banks: null,
    db: null
  };

  var store = { mode: 'idb' };

  var game = null;
  var shownAt = 0;
  var currentView = 'home';
  var recState = { mode: 'wrong', qtype: '' };
  var toastTimer = null;
  var seenCids = {};
  var selectedFiles = [];
  var swReg = null;
  var hadController = false;
  var reloadingForUpdate = false;
  var modalResolve = null;

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg, ms) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 2600);
  }

  /* ---------------- 时间 ---------------- */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function nowIso() {
    // 与旧版 server.py 一致：东八区 ISO 秒级，带 +08:00
    var d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) +
      'T' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds()) + '+08:00';
  }

  function localDateStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function tsVal(s) {
    if (typeof s !== 'string' || !s) return 0;
    var t = Date.parse(s);
    return isNaN(t) ? 0 : t;
  }

  function randHex(n) {
    var chars = '0123456789abcdef', out = '';
    for (var i = 0; i < n; i++) out += chars[Math.floor(Math.random() * 16)];
    return out;
  }

  /* ---------------- 本地持久化：localStorage（progress/草稿）+ IndexedDB（answers/flags） ---------------- */

  function loadProgress() {
    try {
      var d = JSON.parse(localStorage.getItem(LS_PROGRESS) || '{}');
      return (d && typeof d === 'object' && !Array.isArray(d)) ? d : {};
    } catch (e) { return {}; }
  }

  function saveProgress() {
    try {
      localStorage.setItem(LS_PROGRESS, JSON.stringify(state.progress));
      return true;
    } catch (e) {
      toast('本机存储空间不足，进度可能未保存');
      return false;
    }
  }

  function loadPending() {
    try {
      var d = JSON.parse(localStorage.getItem(LS_PENDING) || '[]');
      return Array.isArray(d) ? d : [];
    } catch (e) { return []; }
  }

  function savePending() {
    try { localStorage.setItem(LS_PENDING, JSON.stringify(state.pending)); } catch (e) {}
  }

  function fbLoad() {
    try {
      var d = JSON.parse(localStorage.getItem(LS_FALLBACK) || '{}');
      return {
        answers: Array.isArray(d.answers) ? d.answers : [],
        flags: Array.isArray(d.flags) ? d.flags : []
      };
    } catch (e) { return { answers: [], flags: [] }; }
  }

  function fbSave() {
    var data = { answers: state.answers, flags: state.flags };
    try {
      localStorage.setItem(LS_FALLBACK, JSON.stringify(data));
      return true;
    } catch (e) {
      // 容量兜底：只保留最近 1500 条 answers，避免超额报错卡死
      try {
        localStorage.setItem(LS_FALLBACK, JSON.stringify({
          answers: state.answers.slice(-1500), flags: state.flags
        }));
        toast('本机存储接近上限：已只保留最近 1500 条答题记录');
        return true;
      } catch (e2) {
        toast('本机存储读写失败，请尽快导出备份');
        return false;
      }
    }
  }

  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('浏览器不支持 IndexedDB')); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('answers')) db.createObjectStore('answers', { autoIncrement: true });
        if (!db.objectStoreNames.contains('flags')) db.createObjectStore('flags', { autoIncrement: true });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
      req.onblocked = function () { reject(new Error('IndexedDB 被占用')); };
    });
  }

  function idbGetAll(name) {
    return new Promise(function (resolve, reject) {
      var tx = state.db.transaction(name, 'readonly');
      var req = tx.objectStore(name).getAll();
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { reject(req.error || new Error('读取失败')); };
    });
  }

  function idbAddMany(name, recs) {
    return new Promise(function (resolve, reject) {
      if (!recs.length) { resolve(); return; }
      var tx = state.db.transaction(name, 'readwrite');
      var st = tx.objectStore(name);
      recs.forEach(function (r) { st.add(r); });
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('写入失败')); };
      tx.onabort = function () { reject(tx.error || new Error('写入中止')); };
    });
  }

  function idbReplace(name, recs) {
    return new Promise(function (resolve, reject) {
      var tx = state.db.transaction(name, 'readwrite');
      var st = tx.objectStore(name);
      st.clear();
      recs.forEach(function (r) { st.add(r); });
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('写入失败')); };
      tx.onabort = function () { reject(tx.error || new Error('写入中止')); };
    });
  }

  store.addAnswers = function (recs) {
    if (!recs || !recs.length) return Promise.resolve();
    if (this.mode === 'ls') return fbSave() ? Promise.resolve() : Promise.reject(new Error('本机存储写入失败'));
    return idbAddMany('answers', recs);
  };
  store.replaceAnswers = function (recs) {
    if (this.mode === 'ls') return fbSave() ? Promise.resolve() : Promise.reject(new Error('本机存储写入失败'));
    return idbReplace('answers', recs);
  };
  store.addFlags = function (recs) {
    if (!recs || !recs.length) return Promise.resolve();
    if (this.mode === 'ls') return fbSave() ? Promise.resolve() : Promise.reject(new Error('本机存储写入失败'));
    return idbAddMany('flags', recs);
  };
  store.replaceFlags = function (recs) {
    if (this.mode === 'ls') return fbSave() ? Promise.resolve() : Promise.reject(new Error('本机存储写入失败'));
    return idbReplace('flags', recs);
  };

  function initStorage() {
    return openDB().then(function (db) {
      state.db = db;
      store.mode = 'idb';
      return Promise.all([idbGetAll('answers'), idbGetAll('flags')]);
    }).then(function (res) {
      state.answers = res[0] || [];
      state.flags = res[1] || [];
      return true;
    }).catch(function () {
      state.db = null;
      store.mode = 'ls';
      var fb = fbLoad();
      state.answers = fb.answers;
      state.flags = fb.flags;
      return false;
    }).then(function () {
      // 把未落盘的 pending 记录并入内存并尝试重试
      var seen = {};
      state.answers.forEach(function (a) { if (a && a.cid) seen[a.cid] = 1; });
      state.pending.forEach(function (r) {
        if (r && r.cid && !seen[r.cid]) { seen[r.cid] = 1; state.answers.push(r); }
      });
      state.answers.forEach(function (a) { if (a && a.cid) seenCids[a.cid] = 1; });
      renderBackupSummary();
      if (state.pending.length) tryFlushPending();
    });
  }

  function tryFlushPending() {
    if (!state.pending.length) return;
    var batch = state.pending.slice();
    store.addAnswers(batch).then(function () {
      state.pending = state.pending.slice(batch.length);
      savePending();
      if (game && game.result && !game.result.saved) {
        for (var i = 0; i < batch.length; i++) {
          if (batch[i].cid === game.result.cid) {
            game.result.saved = true;
            saveGame();
            break;
          }
        }
      }
      updateSaveStatus();
    }).catch(function () { /* 保持待发，下次再试 */ });
  }

  /* ---------------- 对局草稿（localStorage） ---------------- */

  function saveGame() {
    if (!game) return;
    try { localStorage.setItem(LS_GAME, JSON.stringify(game)); } catch (e) {}
  }

  function loadGame() {
    try {
      var g = JSON.parse(localStorage.getItem(LS_GAME) || 'null');
      if (g && g.session && Array.isArray(g.questions) && g.questions.length &&
          typeof g.idx === 'number' && g.idx >= 0 && g.idx < g.questions.length) {
        return g;
      }
    } catch (e) {}
    return null;
  }

  function clearSavedGame() {
    try { localStorage.removeItem(LS_GAME); } catch (e) {}
  }

  /* ---------------- 词库加载 ---------------- */

  function loadBanks() {
    var keys = Object.keys(DATA_FILES);
    return Promise.all(keys.map(function (k) {
      return fetch(DATA_FILES[k], { cache: 'no-cache' }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      }).then(function (doc) {
        return { k: k, doc: doc, err: '' };
      }).catch(function (err) {
        return { k: k, doc: null, err: (err && err.message) || '加载失败' };
      });
    })).then(function (results) {
      var raws = { errors: {} };
      results.forEach(function (r) {
        raws[r.k] = r.doc;
        if (r.err) raws.errors[r.k] = r.err;
      });
      return E.prepareBanks(raws);
    });
  }

  /* ---------------- 视图切换 ---------------- */

  function showView(name) {
    currentView = name;
    ['home', 'quiz', 'records', 'backup'].forEach(function (v) {
      var el = $('view-' + v);
      if (el) el.hidden = (v !== name);
    });
    var navs = document.querySelectorAll('.nav-btn');
    for (var i = 0; i < navs.length; i++) {
      var b = navs[i];
      var target = b.dataset.view;
      var active = (name === 'records' && target === 'records') ||
                   (name === 'backup' && target === 'backup') ||
                   ((name === 'home' || name === 'quiz') && target === 'home');
      b.classList.toggle('active', active);
    }
    window.scrollTo(0, 0);
    if (name === 'home') refreshHome();
    if (name === 'records') loadRecords();
    if (name === 'backup') renderBackupSummary();
  }

  /* ---------------- 首页 / 统计 ---------------- */

  function refreshHome() {
    if (!state.banks) return;
    var stats = E.computeStats(state.banks, state.progress, state.answers, state.flags);
    renderStats(stats);
  }

  function setBanner(bannerId, textId, show, title, html) {
    var el = $(bannerId);
    if (!el) return;
    el.hidden = !show;
    if (show) {
      if (title && $(bannerId + '-title')) $(bannerId + '-title').textContent = title;
      if (textId) $(textId).innerHTML = html || '';
    }
  }

  function renderAuxBankCard(cfg, bank, statsInfo) {
    // cfg: { bankKey:'art', banner:'art-missing', text:'art-missing-text', line:'art-bank-line', name:'冠词与可数性性'... }
    var bannerId = cfg.banner;
    var bannerEl = $(bannerId);
    var titleEl = bannerEl ? bannerEl.querySelector('.banner-title') : null;
    var textEl = $(cfg.text);
    var lineEl = $(cfg.line);
    var info = statsInfo;
    if (!bank.ok) {
      if (bannerEl) bannerEl.hidden = false;
      if (titleEl) titleEl.textContent = cfg.name + '题库缺失';
      if (textEl) textEl.innerHTML = '加载失败：' + esc(info.error || '未知错误') +
        '<br>本局 ' + cfg.qtype + ' 的 3 题由 T1 补足，其余题型照常。';
      if (lineEl) lineEl.textContent = cfg.name + '题库不可用 · 本局跳过 ' + cfg.qtype + '（由 T1 补足）';
      return;
    }
    if (!info.count) {
      if (bannerEl) bannerEl.hidden = false;
      if (titleEl) titleEl.textContent = cfg.name + '题库为空';
      if (textEl) textEl.innerHTML = '题库已加载但暂无条目（v' + esc(info.version || '?') +
        '）。本局 ' + cfg.qtype + ' 的 3 题由 T1 补足，不报错不卡死。';
      if (lineEl) lineEl.textContent = cfg.name + '题库 v' + (info.version || '?') + ' · 0 条（待补题，本局由 T1 补足）';
      return;
    }
    if (bannerEl) bannerEl.hidden = true;
    var txt = cfg.name + '题库 v' + (info.version || '?') + ' · ' + info.count + ' 条';
    if (info.skipped) txt += ' · 跳过异常 ' + info.skipped + ' 条';
    if (lineEl) lineEl.textContent = txt;
  }

  function renderStats(s) {
    $('st-total').textContent = s.total;
    $('st-acc').textContent = s.total ? Number(s.accuracy).toFixed(1) + '%' : '–';
    $('st-mastered').textContent = s.mastered;

    var cards = document.querySelectorAll('.type-card');
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var t = card.dataset.t;
      var d = (s.by_type && s.by_type[t]) || { total: 0, correct: 0, accuracy: 0 };
      card.querySelector('.type-val').textContent = d.total ? Number(d.accuracy).toFixed(1) + '%' : '–';
      if (d.total) {
        card.querySelector('.type-sub').textContent = d.correct + ' / ' + d.total + ' 题';
      } else {
        card.querySelector('.type-sub').textContent = (t === 'T3') ? '已停出 · 暂无历史' : '暂无记录';
      }
    }

    // 主词库
    var bank = s.bank || {};
    if (bank.ok) {
      $('bank-missing').hidden = true;
      var txt = '词库 v' + (bank.version || '?') + ' · ' + bank.count + ' 条';
      if (bank.skipped) txt += ' · 跳过异常 ' + bank.skipped + ' 条';
      $('bank-line').textContent = txt;
      if (!state.banks.words.entries.length) {
        $('bank-missing').hidden = false;
        $('bank-missing-text').innerHTML = '词库为空，无法开局。请先运行 build_pages.py 重新打包词库。';
        $('btn-start').disabled = true;
      } else {
        $('btn-start').disabled = false;
      }
    } else {
      $('bank-missing').hidden = false;
      $('bank-missing-text').innerHTML = '词库加载失败：' + esc(bank.error || '未知错误') +
        '<br>请检查 site/data/bank_words.json 是否已随构建生成。';
      $('bank-line').textContent = '词库不可用';
      $('btn-start').disabled = true;
    }

    // T5 小词
    var ce = s.ce_bank || {};
    if (ce.ok) {
      $('ce-missing').hidden = true;
      var ceTxt = '小词题库 v' + (ce.version || '?') + ' · ' + ce.count + ' 条';
      if (ce.skipped) ceTxt += ' · 跳过异常 ' + ce.skipped + ' 条';
      if (ce.playable !== undefined && ce.playable !== ce.count) ceTxt += ' · 可出题 ' + ce.playable + ' 条';
      if (ce.playable4 !== undefined && ce.playable4 !== ce.count) ceTxt += ' · 四选项 ' + ce.playable4 + ' 条';
      $('ce-bank-line').textContent = ceTxt;
      if (ce.count && !ce.playable) {
        $('ce-missing').hidden = false;
        $('ce-missing-title').textContent = '小词题库无可用条目';
        $('ce-missing-text').innerHTML = '没有能出题的条目，本局 T5 由 T1 补足。';
      }
    } else {
      $('ce-missing').hidden = false;
      $('ce-missing-title').textContent = '小词题库缺失';
      $('ce-missing-text').innerHTML = '加载失败：' + esc(ce.error || '') + '。本局跳过 T5，由 T1 补足。';
      $('ce-bank-line').textContent = '小词题库不可用 · 本局跳过 T5（由 T1 补足）';
    }

    // T6 近义
    var syn = s.syn_bank || {};
    if (syn.ok && syn.count) {
      $('syn-missing').hidden = true;
      var synTxt = '近义辨析题库 v' + (syn.version || '?') + ' · ' + syn.count + ' 条';
      if (syn.skipped) synTxt += ' · 跳过异常 ' + syn.skipped + ' 条';
      $('syn-bank-line').textContent = synTxt;
    } else {
      $('syn-missing').hidden = false;
      $('syn-missing-title').textContent = syn.ok ? '近义辨析题库为空' : '近义辨析题库缺失';
      $('syn-missing-text').innerHTML = (syn.ok ? '暂无条目' : '加载失败：' + esc(syn.error || '')) +
        '。本局跳过 T6，由 T1 补足。';
      $('syn-bank-line').textContent = '近义辨析题库不可用 · 本局跳过 T6（由 T1 补足）';
    }

    // T7 / T8
    renderAuxBankCard({
      name: '冠词可数', qtype: 'T7',
      banner: 'art-missing', text: 'art-missing-text', line: 'art-bank-line'
    }, state.banks.art, s.art_bank || {});
    renderAuxBankCard({
      name: '接口与时态', qtype: 'T8',
      banner: 'if-missing', text: 'if-missing-text', line: 'if-bank-line'
    }, state.banks['if'], s.if_bank || {});

    var saved = loadGame();
    var resume = $('btn-resume');
    if (saved && saved.idx < saved.questions.length) {
      var floorNo = saved.idx + 1;
      resume.hidden = false;
      resume.textContent = '继续未完成的爬塔（第 ' + floorNo + ' 层 · 已答 ' + (saved.done || 0) + ' / ' + saved.questions.length + '）';
    } else {
      resume.hidden = true;
    }
  }

  /* ---------------- 开局与答题 ---------------- */

  function startGame() {
    if (!state.banks || !state.banks.words.ok || !state.banks.words.entries.length) {
      toast('词库不可用，无法开局');
      return;
    }
    var res = E.generateGame(state.banks, state.progress, state.answers);
    if (res.error || !res.questions.length) {
      toast('开局失败：' + (res.error || '题目生成失败'));
      return;
    }
    var session = Math.floor(Date.now() / 1000) + '-' + randHex(6);
    game = {
      session: session,
      questions: res.questions,
      idx: 0,
      result: null,
      done: 0,
      right: 0,
      streak: 0,
      meta: res.meta
    };
    shownAt = Date.now();
    saveGame();
    $('finish-panel').hidden = true;
    $('q-card').hidden = false;
    document.querySelector('.quiz-actions').hidden = false;
    showView('quiz');
    renderQuestion();
  }

  function resumeGame() {
    var g = loadGame();
    if (!g) return;
    game = g;
    game.done = game.done || 0;
    game.right = game.right || 0;
    game.streak = game.streak || 0;
    if (!game.result) shownAt = Date.now();
    $('finish-panel').hidden = true;
    $('q-card').hidden = false;
    document.querySelector('.quiz-actions').hidden = false;
    showView('quiz');
    renderQuestion();
    tryFlushPending();
  }

  function repairSavedGame(g) {
    if (!g || !g.result || g.result.saved) return;
    var found = false;
    for (var i = 0; i < state.answers.length; i++) {
      if (state.answers[i].cid === g.result.cid) { found = true; break; }
    }
    if (found) {
      g.result.saved = true;
      return;
    }
    // 极端情况：上次写入未落盘。按当前档位补回一条记录，避免结果丢失
    var q = g.questions[g.idx];
    if (!q) return;
    var ts = nowIso();
    var rec = E.makeRecord(q, {
      ts: ts, session: g.session, cid: g.result.cid,
      chosen: g.result.chosen, correct: g.result.correct, ms: g.result.ms,
      levelAfter: (state.progress[q.key] && state.progress[q.key].level) || 0
    });
    state.answers.push(rec);
    seenCids[rec.cid] = 1;
    store.addAnswers([rec]).then(function () {
      g.result.saved = true;
      saveGame();
      updateSaveStatus();
    }).catch(function () {
      state.pending.push(rec);
      savePending();
    });
  }

  function promptFor(q) {
    if (q.qtype === 'T1') return '句中高亮部分的意思是';
    if (q.qtype === 'T2') return '下面哪句里的 <span class="word">' + esc(q.head) + '</span> 表示这个义项？';
    if (q.qtype === 'T4') return '这个中文意思对应哪个英文搭配？';
    if (q.qtype === 'T5') return '这个中文小词对应哪个英文？';
    if (q.qtype === 'T6') return '选出最恰当的一项填入句中 ＿ 处（近义词辨析）';
    if (q.qtype === 'T7') return '选出最恰当的一项填入句中 ＿ 处（冠词可数）';
    if (q.qtype === 'T8') return '选出最恰当的一项填入句中 ＿ 处（接口与时态陷阱）';
    return '选出正确答案';
  }

  function highlightStem(stem, hl) {
    if (!hl) return esc(stem);
    var idx = String(stem).toLowerCase().indexOf(String(hl).toLowerCase());
    if (idx < 0) return esc(stem);
    return esc(stem.slice(0, idx)) +
      '<mark class="hl">' + esc(stem.slice(idx, idx + hl.length)) + '</mark>' +
      esc(stem.slice(idx + hl.length));
  }

  function enStemHtml(stem, highlight) {
    if (highlight) return highlightStem(stem, highlight);
    return esc(stem).replace(/＿/g, '<span class="blank">＿</span>');
  }

  function stemSizeClass(len) {
    return len <= 70 ? '' : len <= 105 ? ' sz-m' : len <= 140 ? ' sz-s' : ' sz-xs';
  }

  function renderStem(q) {
    if (q.qtype === 'T1') {
      return '<div class="stem-en' + stemSizeClass(String(q.stem || '').length) + '">' +
        highlightStem(q.stem, q.highlight) + '</div>';
    }
    if (q.qtype === 'T2' || q.qtype === 'T4') {
      return '<div class="stem-cn">' + esc(q.sense) + '</div>';
    }
    if (q.qtype === 'T5') {
      return '<div class="stem-cn stem-t5-zh">' + esc(q.stem) + '</div>';
    }
    if (q.qtype === 'T6' || q.qtype === 'T7' || q.qtype === 'T8') {
      return '<div class="stem-en' + stemSizeClass(String(q.stem || '').length) + '">' +
        enStemHtml(q.stem, '') + '</div>';
    }
    return '<div class="stem-cn">' + esc(q.sense) + '</div>';
  }

  function optionClass(q, opt, res) {
    var cls = 'opt';
    if (q.qtype === 'T1') cls += ' opt-cn';
    else if (q.qtype === 'T2') {
      cls += ' opt-sentence';
      if (opt.length > 100) cls += ' xlong';
      else if (opt.length > 70) cls += ' long';
    } else if (q.qtype === 'T5') {
      cls += ' opt-en opt-t5';
    } else {
      cls += ' opt-en';
    }
    if (res) {
      if (opt === q.answer) cls += ' correct';
      else if (opt === res.chosen) cls += ' wrong';
      else cls += ' dim';
    }
    return cls;
  }

  function explanationActionsHTML() {
    return '<div class="exp-actions">' +
      '<button type="button" class="flag-btn" id="btn-flag">这题有问题</button>' +
      '<span class="save-status" id="save-status"></span>' +
      '</div>' +
      '<div class="flag-box" id="flag-box" hidden>' +
      '<textarea id="flag-note" placeholder="哪里有问题（可选，例如：选项也说得通 / 高亮错位）"></textarea>' +
      '<div class="flag-actions">' +
      '<button type="button" class="btn btn-small btn-primary" id="flag-submit">提交</button>' +
      '<button type="button" class="btn btn-small btn-ghost" id="flag-cancel">取消</button>' +
      '</div></div>';
  }

  function subtypeLabel(st) {
    if (st === 'prep') return '介词';
    if (st === 'tense') return '时态';
    return '';
  }

  function explanationHTML(q, res) {
    if (q.qtype === 'T5') {
      var t5Verdict = res.correct
        ? '<div class="exp-verdict ok">✓ 答对了</div>'
        : '<div class="exp-verdict bad">✗ 答错了</div>';
      var t5Lines = '';
      if (!res.correct) {
        t5Lines += '<div class="exp-ansline">你选的：<span class="bad">' + esc(res.chosen) + '</span></div>';
      }
      var also = (q.also || []).filter(function (a) { return a && a !== q.answer; });
      var alsoHtml = also.length
        ? '<span class="t5-also">（也可：' + also.map(esc).join(' ／ ') + '）</span>' : '';
      t5Lines += '<div class="exp-ansline t5-correct">正确：<span class="good">' + esc(q.answer) + '</span>' +
        alsoHtml + '</div>';
      return '<div class="exp exp-t5">' +
        t5Verdict + t5Lines +
        '<div class="exp-sentence t5-example"><span class="lbl">示范句</span> ' +
        esc(q.example || q.sentence || '') + '</div>' +
        '<div class="exp-row t5-source"><span class="lbl">出处</span> ' +
        esc(q.source || q.src || '') + '</div>' +
        '</div>' + explanationActionsHTML();
    }

    if (q.qtype === 'T6' || q.qtype === 'T7' || q.qtype === 'T8') {
      var sVerdict = res.correct
        ? '<div class="exp-verdict ok">✓ 答对了</div>'
        : '<div class="exp-verdict bad">✗ 答错了</div>';
      var sLines = res.correct
        ? '<div class="exp-ansline">正确项：<span class="good">' + esc(q.answer) + '</span></div>'
        : '<div class="exp-ansline">你选的：<span class="bad">' + esc(res.chosen) + '</span></div>' +
          '<div class="exp-ansline">正确答案：<span class="good">' + esc(q.answer) + '</span></div>';
      var sub = subtypeLabel(q.subtype);
      var subHtml = sub ? '<span class="exp-sub">' + esc(sub) + '</span>' : '';
      var cueHtml = q.cue
        ? '<div class="exp-row"><span class="lbl">依据</span>' + esc(q.cue) + '</div>' : '';
      var srcStr = q.source || q.src || '';
      var srcHtml = srcStr
        ? '<div class="exp-row t6-source"><span class="lbl">出处</span> ' + esc(srcStr) + '</div>' : '';
      return '<div class="exp exp-t6">' +
        '<div class="exp-head"><span class="exp-word">' + esc(q.group || q.sense) + '</span>' + subHtml + '</div>' +
        sVerdict + sLines + cueHtml + srcHtml +
        '</div>' + explanationActionsHTML();
    }

    var isPair = q.kind === 'pair';
    var formHtml = (q.highlight && String(q.highlight).toLowerCase() !== String(q.head).toLowerCase())
      ? '<span class="exp-form">句中形式：' + esc(q.highlight) + '</span>' : '';

    var verdict, ansLines;
    if (res.correct) {
      verdict = '<div class="exp-verdict ok">✓ 答对了</div>';
      ansLines = '<div class="exp-ansline">正确项：<span class="good">' + esc(q.answer) + '</span></div>';
    } else {
      verdict = '<div class="exp-verdict bad">✗ 答错了</div>';
      ansLines = '<div class="exp-ansline">你选的：<span class="bad">' + esc(res.chosen) + '</span></div>' +
                 '<div class="exp-ansline">正确答案：<span class="good">' + esc(q.answer) + '</span></div>';
    }

    var altHtml = '';
    if (isPair) {
      var gloss = q.gloss || {};
      altHtml = '<div class="exp-row"><span class="lbl">同组搭配</span>' +
        (q.alt || []).map(function (a) {
          return esc(a) + (gloss[a] ? '＝' + esc(gloss[a]) : '');
        }).join(' ／ ') + '</div>';
    } else if ((q.alt || []).length) {
      if (res.correct) {
        altHtml = '<div class="exp-row"><span class="lbl">该词另有</span>' +
          q.alt.map(esc).join(' ／ ') + '</div>';
      } else {
        altHtml = '<div class="exp-row"><span class="lbl">该词另有</span></div>' +
          '<div class="exp-alt-list">' + q.alt.map(function (a) { return '<div>· ' + esc(a) + '</div>'; }).join('') + '</div>';
      }
    }

    var sentHtml = q.qtype === 'T2' ? '' :
      '<div class="exp-sentence"><span class="lbl">' + (isPair ? '示范句' : '原句') + '</span> ' +
      esc(q.sentence) + '</div>';

    return '<div class="exp">' +
      '<div class="exp-head"><span class="exp-word">' + esc(q.head) + '</span>' +
      '<span class="exp-pos">' + esc(q.pos) + '</span>' + formHtml + '</div>' +
      verdict + ansLines +
      '<div class="exp-row"><span class="lbl">义项</span><span class="val-strong">' + esc(q.sense) + '</span></div>' +
      '<div class="exp-row"><span class="lbl">依据</span>' + esc(q.cue) + '</div>' +
      altHtml + sentHtml +
      '</div>' + explanationActionsHTML();
  }

  function updateSaveStatus() {
    var el = $('save-status');
    if (!el) return;
    if (!game || !game.result) { el.textContent = ''; return; }
    if (game.result.saved) {
      el.className = 'save-status ok';
      el.textContent = '已保存到本机';
    } else {
      el.className = 'save-status pending';
      el.innerHTML = '保存中… <button type="button" class="btn-mini" id="btn-retry-save">重试</button>';
      var b = $('btn-retry-save');
      if (b) b.onclick = function () { tryFlushPending(); };
    }
  }

  function bindFlagEvents(q) {
    var toggle = $('btn-flag');
    var box = $('flag-box');
    if (!toggle || !box) return;
    toggle.onclick = function () {
      box.hidden = !box.hidden;
      if (!box.hidden) {
        var ta = $('flag-note');
        if (ta) ta.focus();
      }
    };
    $('flag-cancel').onclick = function () { box.hidden = true; };
    $('flag-submit').onclick = function () {
      var btn = $('flag-submit');
      var note = ($('flag-note').value || '').trim();
      btn.disabled = true;
      btn.textContent = '提交中…';
      var rec = {
        ts: nowIso(),
        key: String(q.key),
        qtype: q.qtype,
        stem: String(q.stem),
        options: q.options,
        note: note,
        session: game ? game.session : '',
        head: String(q.head || ''),
        sense: String(q.sense || '')
      };
      state.flags.push(rec);
      store.addFlags([rec]).then(function () {
        if ($('flag-box')) $('flag-box').innerHTML = '<div class="save-status ok">已记录，感谢反馈。</div>';
        toggle.disabled = true;
        toggle.textContent = '已反馈';
      }).catch(function () {
        btn.disabled = false;
        btn.textContent = '重试提交';
        toast('反馈保存失败');
      });
    };
  }

  function renderQuestion() {
    if (!game) return;
    var q = game.questions[game.idx];
    var res = game.result;
    var total = game.questions.length;

    var floorLabel = '第 ' + (game.idx + 1) + ' / ' + total + ' 层';
    if (total === TOTAL_FLOORS && game.idx === total - 1) floorLabel += ' · 首领层';
    else if (total === TOTAL_FLOORS && game.idx === 9) floorLabel += ' · 精英层';
    $('q-progress').textContent = floorLabel;
    var badge = $('q-badge');
    badge.textContent = q.qtype;
    badge.className = 'badge ' + String(q.qtype).toLowerCase();
    var streakEl = $('q-streak');
    if (streakEl) {
      if ((game.streak || 0) >= 2) {
        streakEl.hidden = false;
        streakEl.textContent = '连击 ×' + game.streak;
      } else {
        streakEl.hidden = true;
      }
    }
    var filled = game.idx + (res ? 1 : 0);
    $('q-bar').style.width = Math.round(filled / total * 100) + '%';

    $('q-prompt').innerHTML = promptFor(q);
    $('q-stem').innerHTML = renderStem(q);

    var html = '';
    for (var i = 0; i < q.options.length; i++) {
      var opt = q.options[i];
      html += '<button type="button" class="' + optionClass(q, opt, res) + '" data-idx="' + i + '"' +
        (res ? ' disabled' : '') + '>' + esc(opt) + '</button>';
    }
    $('q-options').innerHTML = html;

    var expEl = $('q-explanation');
    if (res) {
      var isLast = game.idx === total - 1;
      expEl.innerHTML = explanationHTML(q, res) +
        '<button type="button" class="btn btn-primary" id="btn-next">' +
        (isLast ? '查看本局战果' : '下一层') + '</button>';
      bindFlagEvents(q);
      updateSaveStatus();
    } else {
      expEl.innerHTML = '';
      shownAt = Date.now();
    }
    window.scrollTo(0, 0);
  }

  function persistNewAnswer(record) {
    store.addAnswers([record]).then(function () {
      if (game && game.result && game.result.cid === record.cid) {
        game.result.saved = true;
        saveGame();
        updateSaveStatus();
      }
    }).catch(function () {
      state.pending.push(record);
      savePending();
      if (game && game.result && game.result.cid === record.cid) updateSaveStatus();
    });
  }

  function choose(optIndex) {
    if (!game || game.result) return;
    var q = game.questions[game.idx];
    if (optIndex < 0 || optIndex >= q.options.length) return;
    var chosen = q.options[optIndex];
    var correct = (chosen === q.answer);
    var ms = Math.max(0, Date.now() - shownAt);
    var cid = game.session + '-' + game.idx + '-' + Date.now().toString(36) +
      Math.random().toString(36).slice(2, 6);
    if (seenCids[cid]) return;
    seenCids[cid] = 1;

    var ts = nowIso();
    var key = q.key;
    var old = (state.progress[key] && typeof state.progress[key] === 'object') ? state.progress[key] : null;
    var oldLevel = old && typeof old.level === 'number' ? old.level : 0;
    var newLevel = correct ? Math.min(4, oldLevel + 1) : 0;
    state.progress[key] = {
      level: newLevel,
      right: (old ? (Number(old.right) || 0) : 0) + (correct ? 1 : 0),
      wrong: (old ? (Number(old.wrong) || 0) : 0) + (correct ? 0 : 1),
      last: ts
    };
    saveProgress();

    var record = E.makeRecord(q, {
      ts: ts, session: game.session, cid: cid,
      chosen: chosen, correct: correct, ms: ms, levelAfter: newLevel
    });
    state.answers.push(record);

    game.result = { chosen: chosen, correct: correct, ms: ms, cid: cid, saved: false };
    game.done = (game.done || 0) + 1;
    if (correct) game.right = (game.right || 0) + 1;
    game.streak = correct ? (game.streak || 0) + 1 : 0;
    saveGame();

    renderQuestion();
    persistNewAnswer(record);
  }

  function nextQuestion() {
    if (!game) return;
    if (game.idx >= game.questions.length - 1) {
      finishGame();
      return;
    }
    game.idx += 1;
    game.result = null;
    saveGame();
    shownAt = Date.now();
    renderQuestion();
  }

  function finishGame() {
    var total = game.questions.length;
    var done = game.done || 0;
    var right = game.right || 0;
    var acc = done ? Math.round(right / done * 100) : 0;
    clearSavedGame();
    game = null;
    $('q-card').hidden = true;
    document.querySelector('.quiz-actions').hidden = true;
    $('finish-panel').hidden = false;
    $('q-progress').textContent = '本局结束';
    var streakEl = $('q-streak');
    if (streakEl) streakEl.hidden = true;
    $('q-badge').textContent = '—';
    $('q-badge').className = 'badge';
    $('q-bar').style.width = '100%';
    $('finish-score').textContent = right + ' / ' + (done || total);
    var title = '本局完成';
    if (acc === 100 && done === total) title = '无伤登顶 · 塔顶通关';
    else if (acc >= 85) title = '击败塔顶首领';
    else if (acc >= 70) title = '通过精英层';
    else if (acc >= 50) title = '爬过半座塔';
    else title = '在低层绊了一下 —— 再来一局';
    $('finish-title').textContent = title;
    $('finish-sub').textContent = '本局正确率 ' + acc + '% · 可回营地看累计统计';
    refreshHome();
    window.scrollTo(0, 0);
  }

  function quitToHome() {
    saveGame();
    showView('home');
  }

  /* ---------------- 记录页 ---------------- */

  function loadRecords() {
    var items = E.getRecords(state.answers, recState.mode, recState.qtype, 100);
    if (!items.length) {
      $('rec-list').innerHTML = '<div class="empty">' +
        (recState.mode === 'wrong' ? '暂无错题' : '暂无答题记录') + '</div>';
      return;
    }
    $('rec-list').innerHTML = items.map(recHTML).join('');
  }

  function recHTML(r) {
    var ts = String(r.ts || '').replace('T', ' ').slice(0, 16);
    var qt = String(r.qtype || '').toLowerCase();
    var ans = r.correct
      ? '<div class="rec-line">答案：<span class="good">' + esc(r.answer) + '</span></div>'
      : '<div class="rec-line">你选：<span class="bad">' + esc(r.chosen) + '</span></div>' +
        '<div class="rec-line">正确：<span class="good">' + esc(r.answer) + '</span></div>';
    var stemHtml = (r.stem && r.stem !== r.sense)
      ? '<div class="rec-stem">' + esc(r.stem) + '</div>' : '';
    return '<div class="rec-card' + (r.correct ? '' : ' wrong') + '">' +
      '<div class="rec-top"><span class="badge ' + qt + '">' + esc(r.qtype) + '</span>' +
      '<span class="rec-head">' + esc(r.head || '') + '</span>' +
      '<span class="rec-ts">' + esc(ts) + '</span></div>' +
      '<div class="rec-sense">' + esc(r.sense || '') + '</div>' +
      ans + stemHtml +
      '</div>';
  }

  /* ---------------- 弹窗 ---------------- */

  function showModal(opts) {
    return new Promise(function (resolve) {
      modalResolve = resolve;
      $('modal-title').textContent = opts.title || '';
      $('modal-body').innerHTML = opts.bodyHtml || '';
      var wrap = $('modal-actions');
      wrap.innerHTML = '';
      var buttons = opts.buttons || [{ label: '知道了', value: true, cls: 'btn-primary' }];
      buttons.forEach(function (b) {
        var el = document.createElement('button');
        el.type = 'button';
        el.className = 'btn ' + (b.cls || 'btn-ghost');
        el.textContent = b.label;
        el.addEventListener('click', function () { closeModal(b.value); });
        wrap.appendChild(el);
      });
      $('modal').hidden = false;
    });
  }

  function closeModal(val) {
    $('modal').hidden = true;
    var r = modalResolve;
    modalResolve = null;
    if (r) r(val);
  }

  /* ---------------- 备份：导出 ---------------- */

  function buildBackupObject() {
    return {
      version: 1,
      exported_at: nowIso(),
      progress: state.progress,
      answers: state.answers,
      flags: state.flags
    };
  }

  function sortedStringify(obj, indent) {
    function sortVal(v) {
      if (Array.isArray(v)) return v.map(sortVal);
      if (v && typeof v === 'object') {
        var o = {};
        Object.keys(v).sort().forEach(function (k) { o[k] = sortVal(v[k]); });
        return o;
      }
      return v;
    }
    return JSON.stringify(sortVal(obj), null, indent);
  }

  function downloadText(filename, text, mime) {
    try {
      var blob = new Blob([text], { type: (mime || 'application/json') + ';charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      return true;
    } catch (e) {
      toast('下载失败：' + (e.message || '浏览器不支持'));
      return false;
    }
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('copy failed'));
      } catch (e) { reject(e); }
    });
  }

  function exportAll() {
    var obj = buildBackupObject();
    var text = JSON.stringify(obj);
    var name = 'shucita_backup_' + localDateStr() + '.json';
    var ok = downloadText(name, text, 'application/json');
    if (ok) toast('已导出 ' + name + '（答题 ' + state.answers.length + ' 条）', 3200);
  }

  function copyBackup() {
    var text = JSON.stringify(buildBackupObject());
    copyText(text).then(function () {
      showModal({
        title: '已复制备份 JSON',
        bodyHtml: '<div>共 ' + text.length + ' 字符，已复制到剪贴板。</div>' +
          '<div class="hint" style="margin-top:8px">可粘贴保存到备忘录 / 网盘 / 发给自己。若剪贴板不可用，可在下方手动全选复制：</div>' +
          '<textarea id="backup-copy-ta" readonly></textarea>',
        buttons: [{ label: '好', value: true, cls: 'btn-primary' }]
      });
      var ta = $('backup-copy-ta');
      if (ta) ta.value = text;
    }).catch(function () {
      showModal({
        title: '自动复制失败，请手动复制',
        bodyHtml: '<div class="hint">长按/全选下方文本框内容复制保存：</div>' +
          '<textarea id="backup-copy-ta" readonly></textarea>',
        buttons: [{ label: '好', value: true, cls: 'btn-primary' }]
      });
      var ta2 = $('backup-copy-ta');
      if (ta2) ta2.value = text;
    });
  }

  function exportAnswersJsonl() {
    var text = state.answers.map(function (r) { return JSON.stringify(r); }).join('\n');
    if (text) text += '\n';
    if (downloadText('answers.jsonl', text, 'application/x-ndjson')) toast('已导出 answers.jsonl（' + state.answers.length + ' 条）');
  }

  function exportProgressJson() {
    var text = sortedStringify(state.progress, 1) + '\n';
    if (downloadText('progress.json', text, 'application/json')) {
      toast('已导出 progress.json（' + Object.keys(state.progress).length + ' 条）');
    }
  }

  function exportFlagsJsonl() {
    var text = state.flags.map(function (r) { return JSON.stringify(r); }).join('\n');
    if (text) text += '\n';
    if (downloadText('flags.jsonl', text, 'application/x-ndjson')) toast('已导出 flags.jsonl（' + state.flags.length + ' 条）');
  }

  function renderBackupSummary() {
    var el = $('backup-summary');
    if (!el) return;
    el.textContent = '本机记录：答题 ' + state.answers.length + ' 条 · 进度 ' +
      Object.keys(state.progress).length + ' 条 · 反馈 ' + state.flags.length + ' 条' +
      (store.mode === 'ls' ? '（localStorage 兜底模式）' : '（IndexedDB 本地存储）');
  }

  /* ---------------- 备份：导入解析与合并 ---------------- */

  function isPlainObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }

  function normProgressRec(rec) {
    if (!isPlainObj(rec)) return null;
    var lv = Number(rec.level);
    if (!isFinite(lv)) return null;
    lv = Math.max(0, Math.min(4, Math.floor(lv)));
    return {
      level: lv,
      right: Number(rec.right) || 0,
      wrong: Number(rec.wrong) || 0,
      last: typeof rec.last === 'string' ? rec.last : ''
    };
  }

  function normAnswerRec(r) {
    if (!isPlainObj(r)) return null;
    if (typeof r.cid !== 'string' || !r.cid) return null;
    if (typeof r.qtype !== 'string' || !r.qtype) return null;
    return r;
  }

  function normFlagRec(r) {
    if (!isPlainObj(r)) return null;
    if (typeof r.key !== 'string' || typeof r.qtype !== 'string') return null;
    return {
      ts: typeof r.ts === 'string' ? r.ts : '',
      key: r.key,
      qtype: r.qtype,
      stem: typeof r.stem === 'string' ? r.stem : '',
      options: Array.isArray(r.options) ? r.options : [],
      note: typeof r.note === 'string' ? r.note : '',
      session: typeof r.session === 'string' ? r.session : '',
      head: typeof r.head === 'string' ? r.head : '',
      sense: typeof r.sense === 'string' ? r.sense : ''
    };
  }

  function flagTuple(f) {
    return String(f.ts || '') + '|' + String(f.key || '') + '|' + String(f.note || '');
  }

  function looksLikeProgressMap(o) {
    if (!isPlainObj(o)) return false;
    var keys = Object.keys(o);
    if (!keys.length) return false;
    for (var i = 0; i < keys.length; i++) {
      var v = o[keys[i]];
      if (!isPlainObj(v)) return false;
      if (!(typeof v.level === 'number' || typeof v.level === 'string')) return false;
      if (!('right' in v || 'wrong' in v || 'last' in v)) return false;
    }
    return true;
  }

  function parseImportText(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    var trimmed = text.trim();
    if (!trimmed) return null;
    var out = {
      progress: {}, answers: [], flags: [],
      hasProgress: false, hasAnswers: false, hasFlags: false, ignored: 0
    };

    function addProgressMap(map, forcePresent) {
      if (forcePresent) out.hasProgress = true;
      Object.keys(map || {}).forEach(function (k) {
        var rec = normProgressRec(map[k]);
        if (rec) { out.progress[k] = rec; out.hasProgress = true; }
        else out.ignored++;
      });
    }
    function addAnswers(list, forcePresent) {
      if (forcePresent) out.hasAnswers = true;
      (list || []).forEach(function (r) {
        var a = normAnswerRec(r);
        if (a) { out.answers.push(a); out.hasAnswers = true; }
        else out.ignored++;
      });
    }
    function addFlags(list, forcePresent) {
      if (forcePresent) out.hasFlags = true;
      (list || []).forEach(function (r) {
        var f = normFlagRec(r);
        if (f) { out.flags.push(f); out.hasFlags = true; }
        else out.ignored++;
      });
    }
    function classifyRows(rows) {
      var ansRows = [], flagRows = [];
      rows.forEach(function (o) {
        if (!isPlainObj(o)) { out.ignored++; return; }
        if (typeof o.cid === 'string' && typeof o.qtype === 'string') ansRows.push(o);
        else if (typeof o.key === 'string' && typeof o.qtype === 'string') flagRows.push(o);
        else out.ignored++;
      });
      if (ansRows.length) addAnswers(ansRows, true);
      if (flagRows.length) addFlags(flagRows, true);
    }

    var whole;
    var parsed = true;
    try { whole = JSON.parse(trimmed); } catch (e) { parsed = false; }

    if (parsed) {
      if (Array.isArray(whole)) {
        classifyRows(whole);
      } else if (isPlainObj(whole)) {
        var hasAnyPart = ('progress' in whole) || ('answers' in whole) || ('flags' in whole);
        var partLooksRight = isPlainObj(whole.progress) || Array.isArray(whole.answers) || Array.isArray(whole.flags);
        if (hasAnyPart && partLooksRight) {
          // 备份包：出现了哪个键就按哪个键处理（允许空数组/空对象表示“清空”）
          if ('progress' in whole) {
            if (isPlainObj(whole.progress)) addProgressMap(whole.progress, true);
            else out.ignored++;
          }
          if ('answers' in whole) {
            if (Array.isArray(whole.answers)) addAnswers(whole.answers, true);
            else out.ignored++;
          }
          if ('flags' in whole) {
            if (Array.isArray(whole.flags)) addFlags(whole.flags, true);
            else out.ignored++;
          }
        } else if (looksLikeProgressMap(whole)) {
          addProgressMap(whole, true);
        } else {
          classifyRows([whole]);
        }
      } else {
        return null;
      }
      return (out.hasProgress || out.hasAnswers || out.hasFlags) ? out : null;
    }

    // JSONL（answers.jsonl / flags.jsonl 等）
    var rows = [];
    trimmed.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      try {
        var o = JSON.parse(line);
        if (o) rows.push(o); else out.ignored++;
      } catch (e) { out.ignored++; }
    });
    classifyRows(rows);
    return (out.hasProgress || out.hasAnswers || out.hasFlags) ? out : null;
  }

  function mergeParsedInto(target, p) {
    if (p.hasProgress) {
      target.hasProgress = true;
      Object.keys(p.progress).forEach(function (k) {
        var inc = p.progress[k], cur = target.progress[k];
        if (!cur || tsVal(inc.last) > tsVal(cur.last)) target.progress[k] = inc;
      });
    }
    if (p.hasAnswers) {
      target.hasAnswers = true;
      var seen = {};
      target.answers.forEach(function (a) { seen[a.cid] = 1; });
      p.answers.forEach(function (a) {
        if (seen[a.cid]) return;
        seen[a.cid] = 1;
        target.answers.push(a);
      });
    }
    if (p.hasFlags) {
      target.hasFlags = true;
      var seenF = {};
      target.flags.forEach(function (f) { seenF[flagTuple(f)] = 1; });
      p.flags.forEach(function (f) {
        var t = flagTuple(f);
        if (seenF[t]) return;
        seenF[t] = 1;
        target.flags.push(f);
      });
    }
  }

  function readFileText(file) {
    if (file.text) return file.text();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(fr.error || new Error('读取失败')); };
      fr.readAsText(file, 'utf-8');
    });
  }

  function applyImport(target, overwrite) {
    var res = {
      answers: { added: 0, updated: 0, skipped: 0, total: 0, present: target.hasAnswers },
      progress: { added: 0, updated: 0, skipped: 0, total: 0, present: target.hasProgress },
      flags: { added: 0, updated: 0, skipped: 0, total: 0, present: target.hasFlags }
    };
    var chain = Promise.resolve();

    if (target.hasAnswers) {
      res.answers.total = target.answers.length;
      if (overwrite) {
        state.answers = target.answers.slice();
        state.answers.forEach(function (a) { seenCids[a.cid] = 1; });
        chain = chain.then(function () { return store.replaceAnswers(state.answers); });
        res.answers.added = state.answers.length;
      } else {
        var seen = {};
        state.answers.forEach(function (a) { if (a && a.cid) seen[a.cid] = 1; });
        var addA = [];
        target.answers.forEach(function (a) {
          if (seen[a.cid]) { res.answers.skipped++; return; }
          seen[a.cid] = 1;
          addA.push(a);
        });
        if (addA.length) {
          state.answers = state.answers.concat(addA);
          addA.forEach(function (a) { seenCids[a.cid] = 1; });
          chain = chain.then(function () { return store.addAnswers(addA); });
        }
        res.answers.added = addA.length;
      }
    }

    if (target.hasProgress) {
      res.progress.total = Object.keys(target.progress).length;
      if (overwrite) {
        var np = {};
        Object.keys(target.progress).forEach(function (k) { np[k] = target.progress[k]; });
        state.progress = np;
        saveProgress();
        res.progress.added = Object.keys(np).length;
      } else {
        Object.keys(target.progress).forEach(function (k) {
          var inc = target.progress[k], cur = state.progress[k];
          if (!cur) { state.progress[k] = inc; res.progress.added++; }
          else if (tsVal(inc.last) > tsVal(cur.last)) { state.progress[k] = inc; res.progress.updated++; }
          else res.progress.skipped++;
        });
        saveProgress();
      }
    }

    if (target.hasFlags) {
      res.flags.total = target.flags.length;
      if (overwrite) {
        state.flags = target.flags.slice();
        chain = chain.then(function () { return store.replaceFlags(state.flags); });
        res.flags.added = state.flags.length;
      } else {
        var seenF = {};
        state.flags.forEach(function (f) { seenF[flagTuple(f)] = 1; });
        var addF = [];
        target.flags.forEach(function (f) {
          var t = flagTuple(f);
          if (seenF[t]) { res.flags.skipped++; return; }
          seenF[t] = 1;
          addF.push(f);
        });
        if (addF.length) {
          state.flags = state.flags.concat(addF);
          chain = chain.then(function () { return store.addFlags(addF); });
        }
        res.flags.added = addF.length;
      }
    }

    return chain.then(function () { return res; });
  }

  function resultHtml(res, overwrite) {
    var lines = [];
    if (res.answers.present) {
      lines.push('<div class="kv"><span>答题 answers</span><b>' +
        (overwrite ? '已覆盖为 ' + res.answers.added + ' 条'
          : '新增 ' + res.answers.added + ' · 跳过重复 ' + res.answers.skipped) + '</b></div>');
    }
    if (res.progress.present) {
      lines.push('<div class="kv"><span>进度 progress</span><b>' +
        (overwrite ? '已覆盖为 ' + res.progress.added + ' 条'
          : '新增 ' + res.progress.added + ' · 更新 ' + res.progress.updated + ' · 跳过 ' + res.progress.skipped) + '</b></div>');
    }
    if (res.flags.present) {
      lines.push('<div class="kv"><span>反馈 flags</span><b>' +
        (overwrite ? '已覆盖为 ' + res.flags.added + ' 条'
          : '新增 ' + res.flags.added + ' · 跳过重复 ' + res.flags.skipped) + '</b></div>');
    }
    return lines.join('') + '<div class="hint" style="margin-top:8px">统计已刷新。</div>';
  }

  function startImport() {
    if (!selectedFiles.length) {
      toast('请先选择要导入的文件');
      return;
    }
    var btn = $('btn-import');
    btn.disabled = true;
    var files = selectedFiles.slice();
    Promise.all(files.map(function (f) {
      return readFileText(f).then(function (text) { return { name: f.name, text: text }; })
        .catch(function (e) { return { name: f.name, error: (e && e.message) || '读取失败' }; });
    })).then(function (contents) {
      var target = { progress: {}, answers: [], flags: [], hasProgress: false, hasAnswers: false, hasFlags: false };
      var unread = [];
      contents.forEach(function (c) {
        if (c.error) { unread.push(c.name + '（' + c.error + '）'); return; }
        var p = parseImportText(c.text);
        if (!p) { unread.push(c.name + '（未识别为记录文件）'); return; }
        mergeParsedInto(target, p);
      });
      if (!target.hasProgress && !target.hasAnswers && !target.hasFlags) {
        showModal({
          title: '没有可导入的记录',
          bodyHtml: '<div>选中的文件都未识别为熟词塔记录。</div>' +
            (unread.length ? '<div class="hint">' + esc(unread.join('；')) + '</div>' : '') +
            '<div class="hint" style="margin-top:6px">支持：shucita_backup_*.json、progress.json、answers.jsonl、flags.jsonl</div>',
          buttons: [{ label: '知道了', value: true, cls: 'btn-primary' }]
        });
        return null;
      }
      var overwrite = $('import-overwrite').checked;
      var confirmPromise;
      if (overwrite) {
        var curA = state.answers.length, curP = Object.keys(state.progress).length, curF = state.flags.length;
        confirmPromise = showModal({
          title: '确认覆盖当前设备记录？',
          bodyHtml: '<div>将用导入内容<b>替换</b>本机中对应类型的数据（仅文件里包含的类型）：</div>' +
            '<div class="kv"><span>answers</span><span>' + curA + ' → ' + (target.hasAnswers ? target.answers.length : curA) + '</span></div>' +
            '<div class="kv"><span>progress</span><span>' + curP + ' → ' + (target.hasProgress ? Object.keys(target.progress).length : curP) + '</span></div>' +
            '<div class="kv"><span>flags</span><span>' + curF + ' → ' + (target.hasFlags ? target.flags.length : curF) + '</span></div>' +
            '<div class="hint" style="margin-top:8px;color:#b91c1c">此操作不可撤销，建议先在「备份」页导出当前记录。</div>' +
            (unread.length ? '<div class="hint">忽略：' + esc(unread.join('；')) + '</div>' : ''),
          buttons: [
            { label: '取消', value: false, cls: 'btn-ghost' },
            { label: '确认覆盖', value: true, cls: 'btn-primary' }
          ]
        });
      } else {
        confirmPromise = Promise.resolve(true);
      }
      return confirmPromise.then(function (ok) {
        if (!ok) return null;
        return applyImport(target, overwrite).then(function (res) {
          return { res: res, overwrite: overwrite, unread: unread };
        });
      });
    }).then(function (outcome) {
      if (!outcome) return;
      var res = outcome.res;
      refreshHome();
      renderBackupSummary();
      loadRecords();
      var html = resultHtml(res, outcome.overwrite) +
        (outcome.unread.length ? '<div class="hint" style="margin-top:6px">未识别：' + esc(outcome.unread.join('；')) + '</div>' : '');
      $('import-result').hidden = false;
      $('import-result').innerHTML = html;
      $('import-file').value = '';
      selectedFiles = [];
      $('import-file-list').textContent = '';
      showModal({ title: '导入完成', bodyHtml: html, buttons: [{ label: '好', value: true, cls: 'btn-primary' }] });
    }).catch(function (err) {
      showModal({
        title: '导入失败',
        bodyHtml: '<div>' + esc((err && err.message) || '未知错误') + '</div>',
        buttons: [{ label: '知道了', value: true, cls: 'btn-primary' }]
      });
    }).then(function () {
      btn.disabled = false;
    });
  }

  /* ---------------- 版本与 Service Worker ---------------- */

  function renderVersion() {
    fetch('version.json', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (v) {
      var el = $('app-version');
      if (el) el.textContent = '版本 ' + (v.version || '?') + ' · 词库打包 ' + (v.built_at || '') + ' · 离线可用';
    }).catch(function () {});
  }

  function showUpdateBanner() {
    var el = $('update-banner');
    if (el) el.hidden = false;
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; }
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      window.location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        swReg = reg;
        if (reg.waiting) showUpdateBanner();
        reg.addEventListener('updatefound', function () {
          var nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', function () {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
          });
        });
        reg.update().catch(function () {});
        setInterval(function () { reg.update().catch(function () {}); }, 30 * 60 * 1000);
      }).catch(function () {});
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && swReg) swReg.update().catch(function () {});
    });
    var btn = $('btn-update');
    if (btn) {
      btn.addEventListener('click', function () {
        var w = swReg && (swReg.waiting || swReg.installing);
        if (w) {
          try { w.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { location.reload(); }
        } else {
          location.reload();
        }
      });
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindEvents() {
    var navs = document.querySelectorAll('.nav-btn');
    for (var i = 0; i < navs.length; i++) {
      navs[i].addEventListener('click', function () {
        showView(this.dataset.view);
      });
    }

    $('btn-start').addEventListener('click', startGame);
    $('btn-resume').addEventListener('click', resumeGame);
    $('btn-quit').addEventListener('click', quitToHome);
    $('btn-again').addEventListener('click', function () {
      $('finish-panel').hidden = true;
      startGame();
    });
    $('btn-finish-home').addEventListener('click', function () {
      $('finish-panel').hidden = true;
      $('q-card').hidden = false;
      showView('home');
    });

    $('q-options').addEventListener('click', function (e) {
      var btn = e.target.closest('.opt');
      if (!btn || btn.disabled) return;
      choose(Number(btn.dataset.idx));
    });
    $('q-explanation').addEventListener('click', function (e) {
      if (e.target.closest('#btn-next')) nextQuestion();
    });

    $('rec-mode-wrong').addEventListener('click', function () {
      recState.mode = 'wrong';
      $('rec-mode-wrong').classList.add('active');
      $('rec-mode-recent').classList.remove('active');
      loadRecords();
    });
    $('rec-mode-recent').addEventListener('click', function () {
      recState.mode = 'recent';
      $('rec-mode-recent').classList.add('active');
      $('rec-mode-wrong').classList.remove('active');
      loadRecords();
    });
    $('rec-chips').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) return;
      recState.qtype = chip.dataset.qtype || '';
      var all = $('rec-chips').querySelectorAll('.chip');
      for (var j = 0; j < all.length; j++) {
        all[j].classList.toggle('active', all[j] === chip);
      }
      loadRecords();
    });

    // 备份
    $('btn-export-all').addEventListener('click', exportAll);
    $('btn-copy-backup').addEventListener('click', copyBackup);
    $('btn-export-answers').addEventListener('click', exportAnswersJsonl);
    $('btn-export-progress').addEventListener('click', exportProgressJson);
    $('btn-export-flags').addEventListener('click', exportFlagsJsonl);
    $('import-file').addEventListener('change', function () {
      var files = Array.prototype.slice.call(this.files || []);
      selectedFiles = files;
      var el = $('import-file-list');
      if (!files.length) { el.textContent = ''; return; }
      el.textContent = '已选：' + files.map(function (f) { return f.name; }).join('、');
    });
    $('btn-import').addEventListener('click', startImport);
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    state.progress = loadProgress();
    state.pending = loadPending();
    bindEvents();
    registerSW();
    renderVersion();
    renderBackupSummary();

    initStorage().then(function () {
      var saved = loadGame();
      if (saved) {
        game = saved;
        game.done = game.done || 0;
        game.right = game.right || 0;
        game.streak = game.streak || 0;
        repairSavedGame(game);
        if (!game.result) shownAt = Date.now();
      }
      return loadBanks();
    }).then(function (banks) {
      state.banks = banks;
      if (game && saved_idx_valid(game)) {
        $('finish-panel').hidden = true;
        $('q-card').hidden = false;
        showView('quiz');
        renderQuestion();
      } else {
        game = null;
        showView('home');
      }
      refreshHome();
      if (state.pending.length) tryFlushPending();
    }).catch(function (err) {
      console.error('[熟词塔] 初始化失败', err);
      showView('home');
      $('bank-line').textContent = '初始化失败：' + ((err && err.message) || '未知错误');
    });

    setInterval(function () {
      if (state.pending.length) tryFlushPending();
    }, 5000);
    window.addEventListener('online', function () {
      if (state.pending.length) tryFlushPending();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.pending.length) tryFlushPending();
    });
  }

  function saved_idx_valid(g) {
    return !!(g && g.questions && g.idx >= 0 && g.idx < g.questions.length);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
