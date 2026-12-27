#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""熟词塔 · GitHub Pages 构建脚本（只用标准库，零第三方依赖）。

作用：
1. 以只读方式读取 5 个词库源文件，转成纯 ASCII 文件名写入 site/data/：
     words_v1.json      -> bank_words.json
     中英小词题库.json   -> bank_ce.json
     近义辨析题库.json   -> bank_syn.json
     冠词可数题库.json   -> bank_art.json（缺失/损坏时写空库 {"version":"1","items":[]}）
     接口与时态题库.json -> bank_if.json （缺失/损坏时写空库 {"version":"1","items":[]}）
   源文件绝不修改、绝不写回。
2. 基于时间戳 + 内容哈希生成版本号，写入 site/version.json，
   并同步改写 site/sw.js 的 BUILD_VERSION / CACHE_NAME，保证词库或前端更新后手机刷新即可拿到新版。

用法：
   python build_pages.py
   python build_pages.py --src-root "D:/WorkBuddy/英语春考"
"""
import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
SITE_DIR = SCRIPT_DIR / "site"
DATA_DIR = SITE_DIR / "data"
DEFAULT_SRC_ROOT = Path(r"D:/WorkBuddy/英语春考")

# (源相对路径, 输出文件名, 类别, 是否必需)
SOURCES = [
    (Path("词库/熟词僻义/words_v1.json"), "bank_words.json", "words", True),
    (Path("语言点/中英小词题库.json"), "bank_ce.json", "ce", True),
    (Path("语言点/近义辨析题库.json"), "bank_syn.json", "syn", True),
    (Path("语言点/冠词可数题库.json"), "bank_art.json", "art", False),
    (Path("语言点/接口与时态题库.json"), "bank_if.json", "if", False),
]

REQUIRED_STATIC = [
    "index.html",
    "style.css",
    "engine.js",
    "app.js",
    "manifest.json",
    "sw.js",
    "icons/icon.svg",
    "icons/icon-192.png",
    "icons/icon-512.png",
    "icons/icon-maskable-512.png",
    "icons/apple-touch-icon.png",
]

STATIC_FOR_HASH = ["index.html", "style.css", "engine.js", "app.js", "manifest.json"]

TZ = timezone(timedelta(hours=8))


def now_iso():
    return datetime.now(TZ).isoformat(timespec="seconds")


def read_source(path):
    """只读读取 JSON（容忍 UTF-8 BOM）。"""
    raw = path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    return json.loads(raw.decode("utf-8"))


def dump_json(doc):
    """输出紧凑 UTF-8（无 BOM）JSON 字节。"""
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def count_items(doc, kind):
    if kind == "words":
        if isinstance(doc, list):
            return len(doc)
        if isinstance(doc, dict) and isinstance(doc.get("entries"), list):
            return len(doc["entries"])
        return 0
    if isinstance(doc, dict) and isinstance(doc.get("items"), list):
        return len(doc["items"])
    return 0


def build(src_root):
    if not SITE_DIR.is_dir():
        print("✗ 找不到站点目录：%s" % SITE_DIR)
        return 1
    missing_static = [f for f in REQUIRED_STATIC if not (SITE_DIR / f).is_file()]
    if missing_static:
        print("✗ 缺少站点静态文件：" + ", ".join(missing_static))
        return 1

    DATA_DIR.mkdir(parents=True, exist_ok=True)

    written = []  # [(out_name, bytes)]
    bank_counts = {}
    warnings = []
    errors = []

    for rel_path, out_name, kind, required in SOURCES:
        src = src_root / rel_path
        label = rel_path.name
        out_path = DATA_DIR / out_name

        doc = None
        if not src.is_file():
            if required:
                errors.append("必需词库缺失：%s" % src)
                continue
            print("⚠ 未找到 %s（%s），写入空题库 %s：该题型本局将由 T1 补足。" % (label, src, out_name))
            warnings.append("%s 缺失 -> %s 为空库" % (label, out_name))
            doc = {"version": "1", "items": []}
        else:
            try:
                doc = read_source(src)
            except Exception as ex:
                if required:
                    errors.append("词库读取失败：%s（%s: %s）" % (src, type(ex).__name__, ex))
                    continue
                print("⚠ 词库读取失败 %s（%s: %s），写入空题库 %s：该题型本局将由 T1 补足。"
                      % (label, type(ex).__name__, ex, out_name))
                warnings.append("%s 读取失败 -> %s 为空库" % (label, out_name))
                doc = {"version": "1", "items": []}
            else:
                n = count_items(doc, kind)
                if n == 0:
                    msg = "%s 条目为空（%s）" % (label, out_name)
                    print("⚠ %s：本局对应题型将由 T1 补足。" % msg)
                    warnings.append(msg)

        out_bytes = dump_json(doc)
        out_path.write_bytes(out_bytes)
        written.append((out_name, out_bytes))
        bank_counts[kind] = count_items(doc, kind)

    if errors:
        for e in errors:
            print("✗ " + e)
        return 1

    # 数据哈希 + 静态资源哈希
    data_hash_full = hashlib.sha256()
    for name, b in written:
        data_hash_full.update(name.encode("utf-8"))
        data_hash_full.update(b)
    data_hash = data_hash_full.hexdigest()

    static_hash_full = hashlib.sha256()
    for f in STATIC_FOR_HASH:
        static_hash_full.update(f.encode("utf-8"))
        static_hash_full.update((SITE_DIR / f).read_bytes())
    static_hash = static_hash_full.hexdigest()

    stamp = datetime.now(TZ).strftime("%Y%m%d-%H%M")
    version = "v%s-%s" % (stamp, data_hash[:8])

    version_doc = {
        "version": version,
        "built_at": now_iso(),
        "data_hash": data_hash[:16],
        "static_hash": static_hash[:16],
        "banks": bank_counts,
    }
    (SITE_DIR / "version.json").write_text(
        json.dumps(version_doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )

    # 改写 sw.js 版本号
    sw_path = SITE_DIR / "sw.js"
    sw_text = sw_path.read_text(encoding="utf-8")
    new_sw, n = re.subn(
        r"const BUILD_VERSION = '[^']*';",
        "const BUILD_VERSION = '%s';" % version,
        sw_text,
        count=1,
    )
    if n != 1:
        print("✗ 无法在 site/sw.js 中找到 BUILD_VERSION 占位行")
        return 1
    sw_path.write_text(new_sw, encoding="utf-8", newline="\n")

    print("✓ 构建完成：%s" % version)
    for rel_path, out_name, kind, required in SOURCES:
        print("  %-14s -> site/data/%-16s %4d 条" % (rel_path.name, out_name, bank_counts.get(kind, 0)))
    if warnings:
        print("  提示：%s" % "；".join(warnings))
    print("  版本文件：site/version.json")
    print("  Service Worker CACHE_NAME -> shucita-%s" % version)
    print("  静态目录：%s" % SITE_DIR)
    return 0


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="构建熟词塔 GitHub Pages 静态资源")
    parser.add_argument(
        "--src-root",
        default=os.environ.get("SHUCITA_SRC", str(DEFAULT_SRC_ROOT)),
        help="词库源根目录（默认 %s）" % DEFAULT_SRC_ROOT,
    )
    args = parser.parse_args()
    sys.exit(build(Path(args.src_root)))


if __name__ == "__main__":
    main()
