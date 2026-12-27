#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把手机导出的 shucita_backup_YYYY-MM-DD.json 合并回电脑旧版数据目录。

用法：
  python import_backup.py path/to/shucita_backup_2026-12-27.json
  python import_backup.py backup.json --data "D:/WorkBuddy/英语春考/工具/熟词塔网页版/data"
  python import_backup.py backup.json --dry-run     # 只统计不写盘

合并规则（与网页「智能合并」一致）：
  - answers：按 cid 去重，保留旧有顺序，新 cid 追加
  - progress：按 last 时间戳取较新（相同时保留旧值）
  - flags：按 (ts, key, note) 去重追加
写盘前先复制原文件为 <文件名>.bak，再用临时文件原子替换。
"""
import argparse
import json
import os
import shutil
import sys
from datetime import datetime
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_DATA_DIR = SCRIPT_DIR.parent / "熟词塔网页版" / "data"


def ts_val(s):
    if not isinstance(s, str) or not s:
        return 0.0
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.timestamp()
    except Exception:
        return 0.0


def read_jsonl(path):
    if not path.is_file():
        return []
    rows = []
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if isinstance(obj, dict):
                rows.append(obj)
    return rows


def read_progress(path):
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def atomic_write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.%d" % os.getpid())
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def backup_and_write(path, text, dry_run):
    if dry_run:
        return
    if path.is_file():
        shutil.copy2(path, path.with_name(path.name + ".bak"))
    atomic_write(path, text)


def flag_tuple(f):
    return (str(f.get("ts") or ""), str(f.get("key") or ""), str(f.get("note") or ""))


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    ap = argparse.ArgumentParser(description="导入熟词塔备份到电脑旧版 data/")
    ap.add_argument("backup", help="手机导出的 shucita_backup_YYYY-MM-DD.json")
    ap.add_argument("--data", default=str(DEFAULT_DATA_DIR), help="旧版 data 目录（默认 %s）" % DEFAULT_DATA_DIR)
    ap.add_argument("--dry-run", action="store_true", help="只统计合并结果，不写盘")
    args = ap.parse_args()

    backup_path = Path(args.backup)
    data_dir = Path(args.data)
    if not backup_path.is_file():
        print("✗ 找不到备份文件：%s" % backup_path)
        return 1
    try:
        doc = json.loads(backup_path.read_text(encoding="utf-8-sig"))
    except Exception as ex:
        print("✗ 备份 JSON 读取失败：%s: %s" % (type(ex).__name__, ex))
        return 1
    if not isinstance(doc, dict):
        print("✗ 备份格式异常：顶层应为 JSON 对象")
        return 1

    inc_progress = doc.get("progress") if isinstance(doc.get("progress"), dict) else {}
    inc_answers = doc.get("answers") if isinstance(doc.get("answers"), list) else []
    inc_flags = doc.get("flags") if isinstance(doc.get("flags"), list) else []

    ans_path = data_dir / "answers.jsonl"
    prog_path = data_dir / "progress.json"
    flags_path = data_dir / "flags.jsonl"

    # ---- answers ----
    old_answers = read_jsonl(ans_path)
    seen_cid = set()
    wrote = False
    for r in old_answers:
        cid = r.get("cid")
        if isinstance(cid, str) and cid:
            seen_cid.add(cid)
    add_answers = []
    dup_answers = 0
    for r in inc_answers:
        if not isinstance(r, dict):
            continue
        cid = r.get("cid")
        if not isinstance(cid, str) or not cid:
            continue
        if cid in seen_cid:
            dup_answers += 1
            continue
        seen_cid.add(cid)
        add_answers.append(r)
    if add_answers:
        lines = [json.dumps(r, ensure_ascii=False) + "\n" for r in old_answers + add_answers]
        backup_and_write(ans_path, "".join(lines), args.dry_run)
        wrote = True

    # ---- progress ----
    old_progress = read_progress(prog_path)
    new_progress = dict(old_progress)
    p_added = p_updated = p_skipped = 0
    for k, rec in inc_progress.items():
        if not isinstance(rec, dict):
            continue
        cur = old_progress.get(k)
        if not isinstance(cur, dict):
            new_progress[k] = rec
            p_added += 1
        elif ts_val(rec.get("last")) > ts_val(cur.get("last")):
            new_progress[k] = rec
            p_updated += 1
        else:
            p_skipped += 1
    if p_added or p_updated:
        text = json.dumps(new_progress, ensure_ascii=False, indent=1, sort_keys=True) + "\n"
        backup_and_write(prog_path, text, args.dry_run)
        wrote = True

    # ---- flags ----
    old_flags = read_jsonl(flags_path)
    seen_flag = {flag_tuple(f) for f in old_flags}
    add_flags = []
    dup_flags = 0
    for f in inc_flags:
        if not isinstance(f, dict):
            continue
        t = flag_tuple(f)
        if t in seen_flag:
            dup_flags += 1
            continue
        seen_flag.add(t)
        add_flags.append(f)
    if add_flags:
        lines = [json.dumps(f, ensure_ascii=False) + "\n" for f in old_flags + add_flags]
        backup_and_write(flags_path, "".join(lines), args.dry_run)
        wrote = True

    print("%s导入完成（数据目录：%s）" % ("[dry-run] " if args.dry_run else "", data_dir))
    print("  answers ：旧 %d 条 → 新增 %d 条 · 跳过重复 %d 条 · 合计 %d 条"
          % (len(old_answers), len(add_answers), dup_answers, len(old_answers) + len(add_answers)))
    print("  progress：新增 %d 条 · 更新(取较新) %d 条 · 跳过 %d 条 · 合计 %d 条"
          % (p_added, p_updated, p_skipped, len(new_progress)))
    print("  flags   ：旧 %d 条 → 新增 %d 条 · 跳过重复 %d 条 · 合计 %d 条"
          % (len(old_flags), len(add_flags), dup_flags, len(old_flags) + len(add_flags)))
    if not args.dry_run:
        if wrote:
            print("  原文件已备份为 *.bak（写盘前自动覆盖上一份 .bak）")
        else:
            print("  无新增内容，未改动任何文件")
    return 0


if __name__ == "__main__":
    sys.exit(main())
