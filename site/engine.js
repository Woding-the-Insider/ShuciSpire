/* 熟词塔 · 纯前端出题引擎（由 server.py 迁移，零依赖、无网络）
 * 暴露 window.ShucitaEngine
 */
(function (global) {
  'use strict';

  var QUOTA = { T1: 4, T2: 1, T3: 0, T4: 3, T5: 3, T6: 3, T7: 3, T8: 3 };
  var ALL_QTYPES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
  var TOTAL_Q = 20;
  var T7_FIELD = '冠词与可数性';
  var T8_FIELD = '介词与时态';

  /* ---------------- 基础工具 ---------------- */

  function headNorm(h) { return String(h == null ? '' : h).trim().toLowerCase().replace(/\s+/g, ' '); }
  function zhNorm(z) { return String(z == null ? '' : z).trim(); }
  function normEn(s) { return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' '); }
  function entryKey(e) { return e.head + '|' + e.sense; }
  function ceKey(item) { return 'ce|' + item.zh; }
  function synKey(item) { return 'syn|' + item.id; }
  function artKey(item) { return 'art|' + item.id; }
  function ifKey(item) { return 'if|' + item.id; }

  function normSense(s) {
    s = String(s == null ? '' : s).replace(/（[^）]*）|\([^)]*\)/g, '');
    s = s.replace(/[\s；;，,、。.．:：/／·\-—…“”"'!?！？]/g, '');
    return s.trim().toLowerCase();
  }

  function splitParts(s) {
    s = String(s == null ? '' : s).replace(/（[^）]*）|\([^)]*\)/g, '');
    return s.split(/[；;，,、/／]/).map(function (p) { return p.trim().toLowerCase(); })
      .filter(function (p) { return p; });
  }

  function tooSimilar(a, b) {
    var na = normSense(a), nb = normSense(b);
    if (!na && !nb) return true;
    if (!na || !nb) return false;
    if (na === nb) return true;
    if (na.length >= 2 && nb.length >= 2 && (na.indexOf(nb) >= 0 || nb.indexOf(na) >= 0)) return true;
    var A = {}, B = {}, inter = 0, ca = 0, cb = 0, k;
    for (k = 0; k < na.length; k++) { if (!A[na[k]]) { A[na[k]] = 1; ca++; } }
    for (k = 0; k < nb.length; k++) { if (!B[nb[k]]) { B[nb[k]] = 1; cb++; } }
    for (k in A) { if (B[k]) inter++; }
    if (2 * inter / (ca + cb) >= 0.6) return true;
    var pa = splitParts(a), pb = splitParts(b);
    for (var i = 0; i < pa.length; i++) {
      for (var j = 0; j < pb.length; j++) {
        if (pa[i].length >= 2 && pa[i] === pb[j]) return true;
      }
    }
    return false;
  }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function weightedPick(cands) {
    var total = 0, i;
    for (i = 0; i < cands.length; i++) total += cands[i][0];
    if (!(total > 0)) return cands[Math.floor(Math.random() * cands.length)][1];
    var r = Math.random() * total;
    for (i = 0; i < cands.length; i++) {
      r -= cands[i][0];
      if (r <= 0) return cands[i][1];
    }
    return cands[cands.length - 1][1];
  }

  function isStrList(v) {
    return Array.isArray(v) && v.every(function (x) { return typeof x === 'string'; });
  }

  /* ---------------- 词库校验 ---------------- */

  var REQ_STR_FIELDS = ['id', 'head', 'kind', 'pos', 'sense', 'sentence', 'highlight',
    'src', 'field', 'cue', 'ans_type'];

  function validateEntry(e) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return [false, '不是对象'];
    for (var i = 0; i < REQ_STR_FIELDS.length; i++) {
      var k = REQ_STR_FIELDS[i];
      if (!(k in e) || typeof e[k] !== 'string') return [false, '缺字段或类型错：' + k];
    }
    if (e.kind !== 'word' && e.kind !== 'phrase' && e.kind !== 'pair') return [false, 'kind 非法'];
    if (e.ans_type !== 'rare' && e.ans_type !== 'common') return [false, 'ans_type 非法'];
    if (!isStrList(e.alt) || !isStrList(e.tags)) return [false, '缺字段或类型错：alt/tags'];
    if (!e.head.trim() || !e.sense.trim()) return [false, 'head/sense 为空'];
    if (e.kind !== 'pair' && !e.sentence.trim()) return [false, '非 pair 条目缺 sentence'];
    if (e.kind === 'pair' && e.alt.length < 1) return [false, 'pair 条目缺 alt'];
    return [true, ''];
  }

  function prepareWordsBank(doc, errMsg) {
    if (errMsg) return { ok: false, error: errMsg, meta: {}, entries: [] };
    var rawEntries, rawMeta;
    if (Array.isArray(doc)) { rawEntries = doc; rawMeta = {}; }
    else if (doc && typeof doc === 'object' && Array.isArray(doc.entries)) {
      rawEntries = doc.entries;
      rawMeta = (doc.meta && typeof doc.meta === 'object') ? doc.meta : {};
    } else {
      return { ok: false, error: '词库格式异常：顶层应为 {meta, entries:[...]}', meta: {}, entries: [] };
    }
    var entries = [], skipped = [];
    for (var i = 0; i < rawEntries.length; i++) {
      var e = rawEntries[i];
      var r = validateEntry(e);
      if (!r[0]) {
        skipped.push({ index: i, id: (e && typeof e === 'object') ? e.id : null, reason: r[1] });
        continue;
      }
      entries.push(e);
    }
    var meta = {};
    for (var k in rawMeta) if (Object.prototype.hasOwnProperty.call(rawMeta, k)) meta[k] = rawMeta[k];
    meta.count = entries.length;
    meta.raw_count = rawEntries.length;
    meta.skipped = skipped.length;
    meta.skipped_examples = skipped.slice(0, 10);
    return { ok: true, error: '', meta: meta, entries: entries };
  }

  function validateCeItem(e) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return [false, '不是对象'];
    var keys = ['id', 'zh', 'example', 'source'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof e[keys[i]] !== 'string' || !e[keys[i]].trim()) return [false, '缺字段或为空：' + keys[i]];
    }
    var arrs = ['en', 'wrong'];
    for (var j = 0; j < arrs.length; j++) {
      var v = e[arrs[j]];
      if (!Array.isArray(v) || !v.length || !v.every(function (x) { return typeof x === 'string' && x.trim(); })) {
        return [false, arrs[j] + ' 应为非空字符串数组'];
      }
    }
    var ens = e.en.map(function (x) { return x.trim(); });
    var seen = {};
    for (var a = 0; a < ens.length; a++) {
      var n = normEn(ens[a]);
      if (seen[n]) return [false, 'en 有重复写法'];
      seen[n] = 1;
    }
    if (e.wrong.length < 2) return [false, 'wrong 少于 2 个'];
    return [true, ''];
  }

  function ceUsableWrong(item) {
    var acceptable = {};
    item.en.forEach(function (x) { acceptable[normEn(x)] = 1; });
    var out = [], seen = {};
    item.wrong.forEach(function (w) {
      w = String(w == null ? '' : w).trim();
      var n = normEn(w);
      if (!n || acceptable[n] || seen[n]) return;
      seen[n] = 1;
      out.push(w);
    });
    return out;
  }
  function ceItemPlayable(item) { return ceUsableWrong(item).length >= 2; }
  function ceItemHasFour(item) { return ceUsableWrong(item).length >= 3; }

  function prepareCeBank(doc, errMsg) {
    if (errMsg) return { ok: false, error: errMsg, meta: {}, items: [] };
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) {
      return { ok: false, error: '小词题库格式异常：顶层应为 {version, items:[...]}', meta: {}, items: [] };
    }
    var raw = doc.items, items = [], skipped = [];
    for (var i = 0; i < raw.length; i++) {
      var e = raw[i];
      var r = validateCeItem(e);
      if (!r[0]) { skipped.push({ index: i, id: (e && e.id) || null, reason: r[1] }); continue; }
      var item = {};
      for (var k in e) if (Object.prototype.hasOwnProperty.call(e, k)) item[k] = e[k];
      ['id', 'zh', 'example', 'source'].forEach(function (key) { item[key] = e[key].trim(); });
      item.en = e.en.map(function (x) { return x.trim(); });
      item.wrong = e.wrong.map(function (x) { return x.trim(); });
      items.push(item);
    }
    var meta = {
      version: doc.version,
      count: items.length,
      raw_count: raw.length,
      skipped: skipped.length,
      skipped_examples: skipped.slice(0, 10),
      playable: items.filter(ceItemPlayable).length,
      playable4: items.filter(ceItemHasFour).length
    };
    return { ok: true, error: '', meta: meta, items: items };
  }

  function validateSynItem(e) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return [false, '不是对象'];
    var keys = ['id', 'group', 'stem', 'answer', 'cue', 'source'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof e[keys[i]] !== 'string' || !e[keys[i]].trim()) return [false, '缺字段或为空：' + keys[i]];
    }
    var opts = e.options;
    if (!Array.isArray(opts) || opts.length !== 4 || !opts.every(function (x) { return typeof x === 'string' && x.trim(); })) {
      return [false, 'options 应为 4 个非空字符串'];
    }
    var seen = {};
    for (var j = 0; j < opts.length; j++) {
      var n = normEn(opts[j]);
      if (seen[n]) return [false, 'options 有重复'];
      seen[n] = 1;
    }
    if (opts.indexOf(e.answer) < 0) return [false, 'answer 不在 options 中'];
    if (e.stem.indexOf('＿') < 0) return [false, 'stem 缺全角填空符 ＿'];
    return [true, ''];
  }

  function prepareSynBank(doc, errMsg) {
    if (errMsg) return { ok: false, error: errMsg, meta: {}, items: [] };
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) {
      return { ok: false, error: '近义辨析题库格式异常：顶层应为 {version, items:[...]}', meta: {}, items: [] };
    }
    var raw = doc.items, items = [], skipped = [];
    for (var i = 0; i < raw.length; i++) {
      var e = raw[i];
      var r = validateSynItem(e);
      if (!r[0]) { skipped.push({ index: i, id: (e && e.id) || null, reason: r[1] }); continue; }
      items.push(e);
    }
    var meta = {
      version: doc.version,
      count: items.length,
      raw_count: raw.length,
      skipped: skipped.length,
      skipped_examples: skipped.slice(0, 10)
    };
    return { ok: true, error: '', meta: meta, items: items };
  }

  /* T7 冠词与可数性 / T8 介词与时态：与 T6 同形（单空英文句 + 3–4 选项），对可选字段容错 */
  function normalizeAuxItem(e) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return [null, '不是对象'];
    if (typeof e.id !== 'string' || !e.id.trim()) return [null, '缺字段或为空：id'];
    var stem = typeof e.stem === 'string' ? e.stem.trim() : '';
    if (!stem) return [null, '缺字段或为空：stem'];
    if (stem.indexOf('＿') < 0) {
      if (/_{2,}/.test(stem)) stem = stem.replace(/_{2,}/g, '＿');
      else return [null, 'stem 缺填空符 ＿'];
    }
    var answer = typeof e.answer === 'string' ? e.answer.trim() : '';
    if (!answer) return [null, '缺字段或为空：answer'];
    if (!Array.isArray(e.options) || e.options.length < 3 || e.options.length > 4 ||
        !e.options.every(function (x) { return typeof x === 'string' && x.trim(); })) {
      return [null, 'options 应为 3–4 个非空字符串'];
    }
    var opts = e.options.map(function (x) { return x.trim(); });
    var seen = {};
    for (var i = 0; i < opts.length; i++) {
      var n = normEn(opts[i]);
      if (seen[n]) return [null, 'options 有重复'];
      seen[n] = 1;
    }
    if (opts.indexOf(answer) < 0) return [null, 'answer 不在 options 中'];
    return [{
      id: e.id.trim(),
      stem: stem,
      options: opts,
      answer: answer,
      group: (typeof e.group === 'string' && e.group.trim()) ? e.group.trim() : answer,
      cue: typeof e.cue === 'string' ? e.cue.trim() : '',
      source: typeof e.source === 'string' ? e.source.trim() : '',
      subtype: typeof e.subtype === 'string' ? e.subtype.trim().toLowerCase() : ''
    }, ''];
  }

  function prepareAuxBank(doc, errMsg, bankLabel) {
    if (errMsg) return { ok: false, error: errMsg, meta: {}, items: [] };
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) {
      return { ok: false, error: bankLabel + '题库格式异常：顶层应为 {version, items:[...]}', meta: {}, items: [] };
    }
    var raw = doc.items, items = [], skipped = [];
    for (var i = 0; i < raw.length; i++) {
      var e = raw[i];
      var r = normalizeAuxItem(e);
      if (!r[0]) { skipped.push({ index: i, id: (e && e.id) || null, reason: r[1] }); continue; }
      items.push(r[0]);
    }
    var meta = {
      version: doc.version,
      count: items.length,
      raw_count: raw.length,
      skipped: skipped.length,
      skipped_examples: skipped.slice(0, 10)
    };
    return { ok: true, error: '', meta: meta, items: items };
  }

  function prepareBanks(raws) {
    raws = raws || {};
    var errors = raws.errors || {};
    var banks = {
      words: prepareWordsBank(raws.words, errors.words),
      ce: prepareCeBank(raws.ce, errors.ce),
      syn: prepareSynBank(raws.syn, errors.syn),
      art: prepareAuxBank(raws.art, errors.art, '冠词与可数性'),
      if: prepareAuxBank(raws.if, errors.if, '介词与时态')
    };
    return banks;
  }

  /* ---------------- 冷却 / 档位 ---------------- */

  function lastGameCooling(answers) {
    var out = { heads: {}, zh: {}, syn: {}, art: {}, ifs: {} };
    if (!answers || !answers.length) return out;
    var last = answers[answers.length - 1].session;
    if (!last) return out;
    for (var i = answers.length - 1; i >= 0; i--) {
      var r = answers[i];
      if (r.session !== last) break;
      var qt = r.qtype;
      if (qt === 'T5') {
        if (r.correct === true && typeof r.sense === 'string' && r.sense.trim()) out.zh[zhNorm(r.sense)] = 1;
      } else if (qt === 'T6') {
        if (r.correct === true) {
          var k6 = String(r.key || '');
          if (k6.indexOf('syn|') === 0 && k6.length > 4) out.syn[k6.slice(4)] = 1;
        }
      } else if (qt === 'T7') {
        if (r.correct === true) {
          var k7 = String(r.key || '');
          if (k7.indexOf('art|') === 0 && k7.length > 4) out.art[k7.slice(4)] = 1;
        }
      } else if (qt === 'T8') {
        if (r.correct === true) {
          var k8 = String(r.key || '');
          if (k8.indexOf('if|') === 0 && k8.length > 3) out.ifs[k8.slice(3)] = 1;
        }
      } else {
        if (typeof r.head === 'string' && r.head.trim()) out.heads[headNorm(r.head)] = 1;
      }
    }
    return out;
  }

  function entryPriority(e, progress) {
    var rec = progress[entryKey(e)];
    var real = Array.isArray(e.tags) && e.tags.indexOf('真实丢分') >= 0;
    var lv;
    if (rec === undefined || rec === null) lv = real ? 0 : null;
    else {
      lv = rec.level;
      if (typeof lv !== 'number' || lv % 1 !== 0) lv = 0;
    }
    if (lv === 0) return 3;
    if (lv === 1) return 2;
    if (lv === null) return 1;
    return 0;
  }

  function entryWeight(e, progress) {
    var rec = progress[entryKey(e)];
    var lv = (rec === undefined || rec === null) ? 0 : rec.level;
    if (typeof lv !== 'number') lv = 0;
    var real = Array.isArray(e.tags) && e.tags.indexOf('真实丢分') >= 0;
    var w = real ? 1.5 : 1.0;
    if (lv >= 2) w *= ({ 2: 0.8, 3: 0.5, 4: 0.3 }[lv] || 0.3);
    return w;
  }

  function keyPriority(key, progress) {
    var rec = progress[key];
    if (rec === undefined || rec === null) return 1;
    var lv = rec.level;
    if (typeof lv !== 'number' || lv % 1 !== 0) lv = 0;
    if (lv === 0) return 3;
    if (lv === 1) return 2;
    return 0;
  }

  function keyWeight(key, progress) {
    var rec = progress[key];
    var lv = (rec === undefined || rec === null) ? 0 : rec.level;
    if (typeof lv !== 'number' || lv % 1 !== 0) lv = 0;
    return lv >= 2 ? ({ 2: 0.8, 3: 0.5, 4: 0.3 }[lv] || 0.3) : 1.0;
  }

  /* ---------------- 选项构建 ---------------- */

  // 池子兜底拉来的干扰项：词性与题干词不同的，补「（v.）」这类词性标（与 alt 里「评价；评级（v.）」同一写法）
  function poolSense(x, e) {
    var s = String(x.sense == null ? '' : x.sense).trim();
    var pos = String(x.pos == null ? '' : x.pos).trim();
    if (!s || !pos || pos === e.pos) return s;
    if (/（(?:n|v|a|adv|prep|conj|phr)\.?）$/.test(s)) return s;
    return s + '（' + pos + '）';
  }

  function buildT1Options(e, entries) {
    var correct = e.sense;
    var opts = [correct];
    var myHead = headNorm(e.head);

    function add(x) {
      if (typeof x !== 'string') return false;
      x = x.trim();
      if (!x) return false;
      for (var i = 0; i < opts.length; i++) if (tooSimilar(x, opts[i])) return false;
      opts.push(x);
      return true;
    }

    var alt = e.alt || [];
    for (var i = 0; i < alt.length && opts.length < 4; i++) add(alt[i]);

    if (opts.length < 4) {
      var pool = entries.filter(function (x) {
        return x.kind !== 'pair' && headNorm(x.head) !== myHead && x.field === e.field;
      });
      shuffle(pool);
      for (var j = 0; j < pool.length && opts.length < 4; j++) add(poolSense(pool[j], e));
    }
    if (opts.length < 4) {
      var pool2 = entries.filter(function (x) {
        return x.kind !== 'pair' && headNorm(x.head) !== myHead;
      });
      shuffle(pool2);
      for (var k = 0; k < pool2.length && opts.length < 4; k++) add(poolSense(pool2[k], e));
    }
    if (opts.length < 4) return null;
    shuffle(opts);
    return opts;
  }

  function buildT4Options(e) {
    var opts = [e.head];
    var alt = e.alt || [];
    for (var i = 0; i < alt.length && opts.length < 4; i++) {
      var a = String(alt[i]).trim();
      if (a && opts.every(function (o) { return a.toLowerCase() !== o.toLowerCase(); })) opts.push(a);
    }
    if (opts.length < 4) return null;
    shuffle(opts);
    return opts;
  }

  function buildT5Options(item) {
    var wrong = ceUsableWrong(item);
    if (wrong.length < 2) return null;
    var correct = item.en[Math.floor(Math.random() * item.en.length)];
    var pool = wrong.slice();
    shuffle(pool);
    var opts = [correct].concat(pool.slice(0, Math.min(3, pool.length)));
    shuffle(opts);
    return { options: opts, answer: correct };
  }

  function makeQuestion(qtype, e, entries) {
    var opts, stem, answer, highlight, sentence, q = null;

    if (qtype === 'T1') {
      opts = buildT1Options(e, entries);
      if (!opts) return null;
      stem = e.sentence; answer = e.sense; highlight = e.highlight; sentence = e.sentence;
    } else if (qtype === 'T2') {
      var myHead = headNorm(e.head);
      var group = entries.filter(function (x) { return x.kind !== 'pair' && headNorm(x.head) === myHead; });
      var others = [], seenS = {}, seenSent = {};
      seenS[e.sense] = 1; seenSent[e.sentence] = 1;
      for (var i = 0; i < group.length; i++) {
        var x = group[i];
        if (x === e) continue;
        if (seenS[x.sense] || seenSent[x.sentence]) continue;
        seenS[x.sense] = 1; seenSent[x.sentence] = 1;
        others.push(x.sentence);
      }
      if (others.length < 3) return null;
      shuffle(others);
      opts = [e.sentence].concat(others.slice(0, 3));
      shuffle(opts);
      stem = e.sense; answer = e.sentence; highlight = ''; sentence = e.sentence;
    } else if (qtype === 'T4') {
      opts = buildT4Options(e);
      if (!opts) return null;
      stem = e.sense; answer = e.head; highlight = ''; sentence = e.sentence;
    } else if (qtype === 'T5') {
      var built = buildT5Options(e);
      if (!built) return null;
      opts = built.options; answer = built.answer;
      stem = e.zh; highlight = ''; sentence = e.example;
    } else if (qtype === 'T6') {
      opts = e.options.slice();
      shuffle(opts);
      answer = e.answer; stem = e.stem; highlight = ''; sentence = '';
    } else if (qtype === 'T7' || qtype === 'T8') {
      opts = e.options.slice();
      shuffle(opts);
      answer = e.answer; stem = e.stem; highlight = ''; sentence = '';
    } else {
      return null;
    }

    var isT5 = qtype === 'T5';
    var isT6 = qtype === 'T6';
    var isAux = qtype === 'T7' || qtype === 'T8';
    var t5Also = [], t4Gloss = null;

    if (isT5) {
      t5Also = e.en.filter(function (x) { return normEn(x) !== normEn(answer); });
    } else if (qtype === 'T4') {
      t4Gloss = {};
      opts.forEach(function (o) {
        if (headNorm(o) === headNorm(e.head)) { t4Gloss[o] = e.sense; return; }
        var found = entries.filter(function (z) { return headNorm(z.head) === headNorm(o); });
        if (found.length) t4Gloss[o] = found[0].sense;
      });
    }

    if (isT6) {
      q = {
        qid: 0, qtype: 'T6', key: synKey(e), id: e.id,
        head: answer, pos: '', kind: 'syn', field: '近义辨析',
        sense: e.group, stem: stem, highlight: '', options: opts, answer: answer,
        sentence: sentence, cue: e.cue,
        alt: Array.isArray(e.alt) ? e.alt.slice() : [],
        tags: ['近义辨析'], ans_type: '', src: e.source
      };
      q.group = e.group;
      q.source = e.source;
      return q;
    }

    if (isAux) {
      var isT7 = qtype === 'T7';
      var field = isT7 ? T7_FIELD : T8_FIELD;
      q = {
        qid: 0, qtype: qtype,
        key: isT7 ? artKey(e) : ifKey(e), id: e.id,
        head: answer, pos: '', kind: isT7 ? 'art' : 'if', field: field,
        sense: e.group || answer, stem: stem, highlight: '', options: opts, answer: answer,
        sentence: sentence, cue: e.cue || '',
        alt: [], tags: [field], ans_type: '', src: e.source || ''
      };
      q.group = e.group || answer;
      q.source = e.source || '';
      if (e.subtype) q.subtype = e.subtype;
      return q;
    }

    q = {
      qid: 0, qtype: qtype,
      key: isT5 ? ceKey(e) : entryKey(e),
      id: e.id,
      head: isT5 ? answer : e.head,
      pos: isT5 ? '' : e.pos,
      kind: isT5 ? 'ce' : e.kind,
      field: isT5 ? '中译英小词' : e.field,
      sense: isT5 ? e.zh : e.sense,
      stem: stem, highlight: highlight,
      options: opts, answer: answer, sentence: sentence,
      cue: isT5 ? '' : e.cue,
      alt: isT5 ? t5Also : ((e.alt || []).slice()),
      tags: isT5 ? ['中译英小词'] : ((e.tags || []).slice()),
      ans_type: isT5 ? '' : e.ans_type,
      src: isT5 ? e.source : e.src
    };
    if (isT5) {
      q.zh = e.zh;
      q.also = t5Also;
      q.example = e.example;
      q.source = e.source;
    } else if (qtype === 'T4') {
      q.gloss = t4Gloss || {};
    }
    return q;
  }

  /* ---------------- 开局 ---------------- */

  function generateGame(banks, progress, answers) {
    if (!banks || !banks.words || !banks.words.ok || !banks.words.entries.length) {
      return { error: '词库不可用' };
    }
    var entries = banks.words.entries;
    var nonpair = entries.filter(function (e) { return e.kind !== 'pair'; });
    var pairs = entries.filter(function (e) { return e.kind === 'pair'; });

    var ceItems = banks.ce && banks.ce.ok ? banks.ce.items : [];
    var synItems = banks.syn && banks.syn.ok ? banks.syn.items : [];
    var artItems = banks.art && banks.art.ok ? banks.art.items : [];
    var ifItems = banks.if && banks.if.ok ? banks.if.items : [];

    var t5Pool = ceItems.filter(ceItemPlayable);
    var t5Full = t5Pool.filter(ceItemHasFour);
    var t5Short = t5Pool.filter(function (e) { return !ceItemHasFour(e); });

    var usedHeads = {}, usedZh = {}, usedSyn = {}, usedArt = {}, usedIf = {};
    var selected = [];
    var cool = lastGameCooling(answers);
    var hasCoolHeads = Object.keys(cool.heads).length > 0;

    function pick(pool, n, label, uniform) {
      for (var t = 0; t < n; t++) {
        var avail = pool.filter(function (e) { return !usedHeads[headNorm(e.head)]; });
        if (hasCoolHeads) {
          var fresh = avail.filter(function (e) { return !cool.heads[headNorm(e.head)]; });
          if (fresh.length) avail = fresh;
        }
        if (!avail.length) break;
        var choice;
        if (uniform) {
          choice = avail[Math.floor(Math.random() * avail.length)];
        } else {
          var scored = avail.map(function (e) {
            return { p: entryPriority(e, progress), w: entryWeight(e, progress), e: e };
          });
          var top = Math.max.apply(null, scored.map(function (s) { return s.p; }));
          var cands = scored.filter(function (s) { return s.p === top; })
            .map(function (s) { return [s.w, s.e]; });
          choice = weightedPick(cands);
        }
        usedHeads[headNorm(choice.head)] = 1;
        selected.push([label, choice]);
      }
    }

    function pickKeyed(pool, n, label, keyFn, usedSet, coolSet, subtypePlan) {
      // 通用：用于 T5/T6/T7/T8 一类按独立 key 去重与冷却的题
      var hasCool = coolSet && Object.keys(coolSet).length > 0;
      for (var t = 0; t < n; t++) {
        var avail = pool.filter(function (e) {
          return !usedSet[keyFn(e)];
        });
        if (subtypePlan) {
          var wantSub = subtypePlan[t];
          if (wantSub) {
            var pref = avail.filter(function (e) { return e.subtype === wantSub; });
            if (pref.length) avail = pref;
          }
        }
        if (hasCool) {
          var fresh = avail.filter(function (e) { return !coolSet[keyFn(e)]; });
          if (fresh.length) avail = fresh;
        }
        if (!avail.length) break;
        var scored = avail.map(function (e) {
          var key = keyFn(e);
          return { p: keyPriority(key, progress), w: keyWeight(key, progress), e: e, key: key };
        });
        var top = Math.max.apply(null, scored.map(function (s) { return s.p; }));
        var cands = scored.filter(function (s) { return s.p === top; })
          .map(function (s) { return [s.w, s.e]; });
        var choice = weightedPick(cands);
        usedSet[keyFn(choice)] = 1;
        selected.push([label, choice]);
      }
    }

    function pickT5(n) {
      var hasCool = Object.keys(cool.zh).length > 0;
      for (var t = 0; t < n; t++) {
        // 优先能出满 4 选项的条目，其次 3 选项后备；同局按 zh 去重
        var availFull = t5Full.filter(function (e) { return !usedZh[zhNorm(e.zh)]; });
        var availShort = t5Short.filter(function (e) { return !usedZh[zhNorm(e.zh)]; });
        var avail = availFull.length ? availFull : availShort;
        if (hasCool) {
          var fresh = avail.filter(function (e) { return !cool.zh[zhNorm(e.zh)]; });
          if (fresh.length) avail = fresh;
        }
        if (!avail.length) break;
        var scored = avail.map(function (e) {
          var key = ceKey(e);
          return { p: keyPriority(key, progress), w: keyWeight(key, progress), e: e };
        });
        var top = Math.max.apply(null, scored.map(function (s) { return s.p; }));
        var cands = scored.filter(function (s) { return s.p === top; })
          .map(function (s) { return [s.w, s.e]; });
        var choice = weightedPick(cands);
        usedZh[zhNorm(choice.zh)] = 1;
        selected.push(['T5', choice]);
      }
    }

    // T2 池：同一 head 有 >=4 个互不相同 sense（且句子互异）的非 pair 条目
    var byHead = {};
    nonpair.forEach(function (e) {
      var k = headNorm(e.head);
      (byHead[k] || (byHead[k] = [])).push(e);
    });
    var t2Pool = [];
    Object.keys(byHead).forEach(function (k) {
      var grp = byHead[k];
      var senses = {}, sents = {};
      grp.forEach(function (x) { senses[x.sense] = 1; sents[x.sentence] = 1; });
      if (Object.keys(senses).length >= 4 && Object.keys(sents).length >= 4) {
        t2Pool = t2Pool.concat(grp);
      }
    });
    var commonPool = nonpair.filter(function (e) { return e.ans_type === 'common'; });

    // 开局锁定：T1 至少 1 条 common；T4 先锁 2 条 pair；T5 先锁 2 条；T6 先锁 1 条；T7/T8 按配额
    pick(commonPool, 1, 'T1');
    pick(pairs, 2, 'T4', true);
    pickT5(2);
    pickKeyed(synItems, 1, 'T6', synKey, usedSyn, cool.syn);
    pickKeyed(artItems, QUOTA.T7, 'T7', artKey, usedArt, cool.art);

    // T8：若有 subtype 字段，优先 2 条 prep + 1 条 tense（不足由另一子类补）
    var ifHasSub = ifItems.some(function (e) { return e.subtype === 'prep' || e.subtype === 'tense'; });
    pickKeyed(ifItems, QUOTA.T8, 'T8', ifKey, usedIf, cool.ifs,
      ifHasSub ? ['prep', 'prep', 'tense'] : null);

    pick(t2Pool, QUOTA.T2, 'T2');
    pick(pairs, QUOTA.T4 - 2, 'T4');
    pick(nonpair, QUOTA.T1 - 1, 'T1');
    pickT5(QUOTA.T5 - 2);
    pickKeyed(synItems, QUOTA.T6 - 1, 'T6', synKey, usedSyn, cool.syn);

    // 任一配额不足（缺库/空库/池空）→ 从 T1 补，不造假题
    var short = TOTAL_Q - selected.length;
    if (short > 0) pick(nonpair, short, 'T1');

    var questions = [];
    selected.forEach(function (pair) {
      var qtype = pair[0], e = pair[1];
      var q = makeQuestion(qtype, e, entries);
      if (!q && qtype === 'T2') q = makeQuestion('T1', e, entries);
      if (q) questions.push(q);
    });

    // 若个别题目构建失败导致不足 20 题，继续用 T1 补足（仍受同局 head 去重约束）
    var guard = 0;
    while (questions.length < TOTAL_Q && guard < 5) {
      guard++;
      var before = selected.length;
      pick(nonpair, TOTAL_Q - questions.length, 'T1');
      if (selected.length === before) break;
      selected.slice(before).forEach(function (pair) {
        var q = makeQuestion('T1', pair[1], entries);
        if (q) questions.push(q);
      });
    }

    shuffle(questions);
    questions.forEach(function (q, i) { q.qid = i; });

    var counts = {};
    ALL_QTYPES.forEach(function (k) {
      counts[k] = questions.filter(function (q) { return q.qtype === k; }).length;
    });

    return {
      session: null, // 由调用方生成
      questions: questions,
      meta: {
        total: questions.length,
        counts: counts,
        locked_common_in_t1: questions.filter(function (q) { return q.qtype === 'T1' && q.ans_type === 'common'; }).length,
        locked_pair_in_t4: questions.filter(function (q) { return q.qtype === 'T4' && q.kind === 'pair'; }).length,
        used_heads: Object.keys(usedHeads).length,
        bank_version: banks.words.meta.version,
        skipped: banks.words.meta.skipped || 0,
        banks: {
          ce: { ok: banks.ce.ok, count: banks.ce.meta.count || 0 },
          syn: { ok: banks.syn.ok, count: banks.syn.meta.count || 0 },
          art: { ok: banks.art.ok, count: banks.art.meta.count || 0 },
          if: { ok: banks.if.ok, count: banks.if.meta.count || 0 }
        }
      }
    };
  }

  function makeRecord(q, opts) {
    var record = {
      ts: opts.ts,
      session: String(opts.session),
      cid: opts.cid,
      qid: q.qid,
      qtype: q.qtype,
      key: q.key,
      head: String(q.head == null ? '' : q.head),
      pos: q.pos == null ? '' : q.pos,
      kind: q.kind == null ? '' : q.kind,
      field: q.field == null ? '' : q.field,
      sense: String(q.sense == null ? '' : q.sense),
      stem: String(q.stem == null ? '' : q.stem),
      options: q.options,
      answer: String(q.answer == null ? '' : q.answer),
      chosen: String(opts.chosen),
      correct: !!opts.correct,
      ms: opts.ms,
      tags: Array.isArray(q.tags) ? q.tags : [],
      ans_type: q.ans_type == null ? '' : q.ans_type,
      src: q.src == null ? '' : q.src,
      level_after: opts.levelAfter
    };
    return record;
  }

  function computeStats(banks, progress, answers, flags) {
    var byType = {};
    ALL_QTYPES.forEach(function (t) { byType[t] = { total: 0, correct: 0, accuracy: 0.0 }; });
    var total = 0, correct = 0;
    answers.forEach(function (r) {
      total++;
      var ok = !!r.correct;
      if (ok) correct++;
      var qt = r.qtype;
      if (byType[qt]) {
        byType[qt].total++;
        if (ok) byType[qt].correct++;
      }
    });
    ALL_QTYPES.forEach(function (t) {
      var v = byType[t];
      v.accuracy = v.total ? Math.round(v.correct / v.total * 1000) / 10 : 0.0;
    });

    var levelDist = { '0': 0, '1': 0, '2': 0, '3': 0, '4': 0 };
    var mastered = 0, tracked = 0;
    Object.keys(progress || {}).forEach(function (k) {
      var rec = progress[k];
      if (!rec || typeof rec !== 'object') return;
      tracked++;
      var lv = rec.level;
      if (typeof lv === 'number' && lv >= 0 && lv <= 4 && lv % 1 === 0) {
        levelDist[String(lv)]++;
        if (lv >= 3) mastered++;
      }
    });

    function bankInfo(b, extra) {
      var info = {
        ok: !!(b && b.ok),
        version: b && b.meta ? b.meta.version : null,
        count: b && b.meta ? (b.meta.count || 0) : 0,
        skipped: b && b.meta ? (b.meta.skipped || 0) : 0
      };
      if (extra) extra(info, b);
      if (b && !b.ok) info.error = b.error || '不可用';
      return info;
    }

    return {
      total: total,
      correct: correct,
      accuracy: total ? Math.round(correct / total * 1000) / 10 : 0.0,
      by_type: byType,
      mastered: mastered,
      tracked_keys: tracked,
      level_dist: levelDist,
      flag_count: flags ? flags.length : 0,
      bank: bankInfo(banks.words),
      ce_bank: bankInfo(banks.ce, function (info, b) {
        info.playable = (b.meta && b.meta.playable) || 0;
        info.playable4 = (b.meta && b.meta.playable4) || 0;
      }),
      syn_bank: bankInfo(banks.syn),
      art_bank: bankInfo(banks.art),
      if_bank: bankInfo(banks.if)
    };
  }

  function getRecords(answers, mode, qtype, limit) {
    var items = answers.filter(function (r) {
      if (mode === 'wrong' && r.correct) return false;
      if (qtype && ALL_QTYPES.indexOf(qtype) >= 0 && r.qtype !== qtype) return false;
      return true;
    });
    items = items.slice(-(limit || 100));
    return items.slice().reverse();
  }

  global.ShucitaEngine = {
    QUOTA: QUOTA,
    ALL_QTYPES: ALL_QTYPES,
    TOTAL_Q: TOTAL_Q,
    prepareBanks: prepareBanks,
    generateGame: generateGame,
    makeRecord: makeRecord,
    computeStats: computeStats,
    getRecords: getRecords,
    lastGameCooling: lastGameCooling,
    helpers: {
      headNorm: headNorm, zhNorm: zhNorm, normEn: normEn,
      entryKey: entryKey, ceKey: ceKey, synKey: synKey, artKey: artKey, ifKey: ifKey
    }
  };
})(typeof window !== 'undefined' ? window : this);
