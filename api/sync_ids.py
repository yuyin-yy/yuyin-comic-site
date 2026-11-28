# -*- coding: utf-8 -*-
"""把 comics 表的 id 对齐到 data/id_map.json。

为什么需要这个脚本：
  早期导入是按 JSON 顺序让数据库自增 id 的，而前端 data.js 是按
  「有章节 + 热度」排序后编号的。两边顺序不同，导致约 280 条作品的
  id 对不上——前端的收藏（存 data.js 的 id）拿到接口数据后会指到别的作品。

做法：
  1. 先把整张表的 id 统一 +100000（腾出空间，避免互换时主键冲突）
  2. 再按 id_map.json 逐条落到目标 id
  3. 重置 AUTO_INCREMENT

用法（api 目录下）：
  .venv\\Scripts\\python.exe sync_ids.py --dry-run
  .venv\\Scripts\\python.exe sync_ids.py
"""
import argparse
import json
from pathlib import Path

from sqlalchemy import text

from app.core.db import engine, tx

ROOT = Path(__file__).resolve().parent
ID_MAP = ROOT.parent / "data" / "id_map.json"
SHIFT = 100000


def load_map() -> dict:
    raw = json.loads(ID_MAP.read_text(encoding="utf-8"))
    return {int(k): int(v) for k, v in raw.items()}


def snapshot() -> dict:
    with tx() as c:
        return {int(s): int(i) for s, i in c.execute(text("SELECT src_id, id FROM comics"))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    desired = load_map()
    current = snapshot()
    diff = [(s, i, desired[s]) for s, i in current.items() if s in desired and i != desired[s]]
    missing = [s for s in current if s not in desired]
    print("库内 %d 条 / 映射 %d 条 / 需要调整 %d 条 / 映射缺失 %d 条"
          % (len(current), len(desired), len(diff), len(missing)))
    for s, old, new in diff[:5]:
        print("  src_id %s: %s -> %s" % (s, old, new))

    if args.dry_run or not diff:
        return

    with tx() as c:
        c.execute(text("UPDATE comics SET id = id + %d" % SHIFT))
        params = [{"src": s, "new": desired.get(s, i + SHIFT)} for s, i in current.items()]
        c.execute(text("UPDATE comics SET id = :new WHERE src_id = :src"), params)

    # ALTER 是隐式提交的 DDL，单独走一个连接
    with engine.begin() as c:
        c.execute(text("ALTER TABLE comics AUTO_INCREMENT = %d" % (max(desired.values()) + 1)))

    after = snapshot()
    left = [s for s, i in after.items() if s in desired and i != desired[s]]
    print("调整完成，剩余不一致 %d 条" % len(left))


if __name__ == "__main__":
    main()
