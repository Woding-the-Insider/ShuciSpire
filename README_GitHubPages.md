# 熟词塔 · GitHub Pages 部署与更新说明

零后端、零 Tailscale、零外部 CDN 的纯静态版本：数据只存手机浏览器本地，联网打开即最新版，断网也能继续爬塔。

## 目录

```
工具/熟词塔_GitHubPages/
├── build_pages.py        构建脚本（仅标准库）：只读复制 5 个词库 → site/data/ + 版本号 + sw 缓存名
├── import_backup.py      把手机导出的 backup 合并回电脑旧版 工具/熟词塔网页版/data/
├── .gitignore            排除个人答题记录 / 备份，杜绝误提交
├── .github/workflows/pages.yml   GitHub Actions 自动发布 site/
└── site/                 发布目录（纯静态）
    ├── index.html / style.css / app.js / engine.js
    ├── manifest.json / sw.js / version.json / .nojekyll
    ├── icons/            icon.svg + png（192/512/maskable/apple）
    └── data/             bank_words / bank_ce / bank_syn / bank_art / bank_if（构建产物）
```

## 改了词库后如何更新

改完源词库（`words_v1.json` / `中英小词题库.json` / `近义辨析题库.json` / 冠词可数 / 接口与时态）后：

```bash
# 1. 重新打包（只读源词库，生成 site/data/*.json + 新版本号 + 新 sw 缓存名）
python "D:/WorkBuddy/英语春考/工具/熟词塔_GitHubPages/build_pages.py"
# 2. 提交并推送，GitHub Actions 会自动重新发布 site/
git add -A && git commit -m "update banks" && git push
```

手机上有网打开即后台拉到新词库；检测到新版本时顶部会出现「刷新登塔」提示，点一下即切到新版缓存（旧缓存自动清除）。

- 只读读取源词库并压成 ASCII 文件名的紧凑 JSON，**绝不改动源文件**：
  - `词库/熟词僻义/words_v1.json` → `site/data/bank_words.json`
  - `语言点/中英小词题库.json` → `site/data/bank_ce.json`
  - `语言点/近义辨析题库.json` → `site/data/bank_syn.json`
  - `语言点/冠词可数题库.json` → `site/data/bank_art.json`（缺失/损坏时写空库并提示）
  - `语言点/接口与时态题库.json` → `site/data/bank_if.json`（缺失/损坏时写空库并提示）
- 生成 `site/version.json`（时间戳 + 内容哈希），并把 `site/sw.js` 的 `BUILD_VERSION` / `CACHE_NAME` 改成新版本。
- Service Worker 策略：HTML/CSS/JS/图标 **cache-first**（版本变更 activate 时清旧缓存）；`data/bank_*.json` **stale-while-revalidate**（先给缓存、后台更新）；`version.json` 只走网络。

## 部署到 GitHub Pages（一次性）

1. 新建 GitHub 仓库，把本目录（`熟词塔_GitHubPages/`）推到 `main`（只需 `site/` + `.github/workflows/pages.yml` + `.gitignore` 等，`.gitignore` 已排除个人记录）。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**。
3. 推送后 `Deploy GitHub Pages` 工作流自动把 `site/` 发布为站点，地址 `https://<用户名>.github.io/<仓库名>/`。
4. 手机浏览器打开该地址 →「添加到主屏幕」，之后可全屏离线使用。

> 所有路径（HTML/JS/SW/词库 fetch）均为相对路径，仓库名任意、放在子路径下不会 404。构建在**本地**完成，推上去的 `site/` 已包含词库与版本号；CI 只负责发布，不需要词库源文件。

## 本地预览

```bash
cd "D:/WorkBuddy/英语春考/工具/熟词塔_GitHubPages/site"
python -m http.server 8000
```

浏览器开 `http://localhost:8000`（Service Worker 需要 localhost 或 https）。

## 新题型配额（每局 20 题）

| 题型 | 题数 | 说明 |
|---|---|---|
| T1 句中选义 | 4 | 开局至少锁 1 条 `ans_type=common` 对照条；优先真实丢分与低档 |
| T2 义项选句 | 1 | 运行时计算 ≥4 个不同义项的非 pair 词池，不足降级 T1 |
| T3 中文选词 | 0 | 停出新题，仅保留历史统计与记录筛选 |
| T4 短动词搭配 | 3 | 先锁 2 条 `kind=pair` |
| T5 中译英小词 | 3 | 先锁 2 条 `ce` 条；`en` 随机轮换正确项，其余进解析「也可」 |
| T6 近义与易混词 | 3 | `key="syn|"+id` |
| T7 冠词可数 | 3 | `key="art|"+id`，复用 T6 单空英文句，3–4 选项 |
| T8 接口与时态 | 3 | `key="if|"+id`，有 `subtype` 时优先 2 条 `prep` + 1 条 `tense`，不足互补，仍不足由 T1 补 |

- 缺库/空库：首页黄色提示横幅，本局缺失题数由 T1 自动补足，不报错不卡死。
- 档位：0–4 档，答对 +1（上限 4），答错归 0；档 0 > 档 1 > 未出现 > 档 2+；真实丢分权重 ×1.5，档 2/3/4 降权 0.8/0.5/0.3。
- 冷却：T1–T4 按 head（上局出过即冷却）；T5 按 zh、T6–T8 按 id，**上局答对的才冷却，答错的下局按档 0 优先重出**；池空自动放行。
- 同局去重：T1–T4 同 head 不重复；T5 按 zh；T6/T7/T8 按 id。

### T7 / T8 题库格式（两文件暂缺，先容错）

顶层 `{ "version": "1", "items": [...] }`，条目与 T6 同形（对可选字段容错）：

```json
{
  "id": "art-001",
  "stem": "She is ＿ honest girl who never tells lies.",
  "options": ["an", "a", "the", "／"],
  "answer": "an",
  "group": "冠词 a/an/the",
  "cue": "honest 的 h 不发音，以元音音素开头 ⇒ an",
  "source": "自建",
  "subtype": "prep"
}
```

- 必填：`id`、`stem`（含全角 `＿` 或 `____`，自动规范成全角）、`options`（3–4 个不重复项）、`answer`（须在 options 内）。
- 可选：`group`（解析标题，缺省用 answer）、`cue`、`source`、`subtype`（T8 用 `prep` / `tense`）。
- 文件不存在或 `items` 为空 → 首页黄色横幅提示，对应题数由 T1 补足。

## 记录与备份（全部在本机浏览器）

- 存储：`progress` 在 localStorage，`answers / flags` 在 IndexedDB（不可用时自动降级 localStorage 并防超额）。
- 首页底部导航「备份」：
  - **导出全部** → `shucita_backup_YYYY-MM-DD.json`（`{version:1, exported_at, progress, answers, flags}`），另提供「复制备份 JSON」兜底。
  - 折叠区可单独导出原格式 `answers.jsonl` / `progress.json` / `flags.jsonl`。
  - **导入**（可多选）：支持 `shucita_backup_*.json`，也支持电脑旧版的 `progress.json` / `answers.jsonl` / `flags.jsonl`。
    默认**智能合并**（answers 按 cid 去重、progress 按 last 取较新、flags 按 (ts,key,note) 去重）；勾选「覆盖当前设备记录」需二次确认。导入后弹窗显示新增/合并条数并刷新统计。
- `answers` 每条字段与原版 `answers.jsonl` 的 21 项完全一致，可直接导回旧版。

### 把手机记录合并回电脑旧版

```bash
python "D:/WorkBuddy/英语春考/工具/熟词塔_GitHubPages/import_backup.py" "下载目录/shucita_backup_2026-12-27.json"
```

默认写入 `D:/WorkBuddy/英语春考/工具/熟词塔网页版/data/`，写盘前自动备份 `.bak` 并原子替换；加 `--dry-run` 可先看合并统计，`--data` 可指定别的目录。

## 安全边界

- `site/` 不存放任何个人记录；运行数据只在各自设备的浏览器里。
- `.gitignore` 已排除 `answers.jsonl`、`progress.json`、`flags.jsonl`、`shucita_backup_*.json`、`*.bak` 及误放的 `site/backup/`、`site/personal/`。
- 原版 `工具/熟词塔网页版/` 的 `server.py` 与 `data/` 不做任何改动。
