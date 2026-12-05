# -*- coding: utf-8 -*-
"""清理黑名单作品：从本地 JSON 与数据库里一并删除。

黑名单（data/blacklist.json）由封面本地化的 404 自动写入；
本脚本把对应作品从 data/guazi_comics.json 移除，并删除数据库里的 comics 记录。

为什么连数据库一起删：
  只删 JSON 的话，接口（bootstrap 走数据库）仍会返回这些作品，
  前台照样能看到没有封面的条目 —— 等于没清理。

安全边界：
  - 删除前会统计连带影响的收藏数并打印；
  - fav_events 保留（它是历史流水，删了会让后台「近 7 天收藏」少几条）；
  - 支持 --dry 先看会删什么。

用法（在 api 的 venv 下运行，需要 sqlalchemy + pymysql）：
  python tools/purge_blocked.py --dry
  python tools/purge_blocked.py
之后仍需 build_data.py + 导入，才会更新前端静态数据（每日流程第 5、6 步会做）。
"""
import argparse
import io
import json
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from blacklist import unblock  # noqa: E402  同目录

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_JSON = os.path.join(ROOT, 'data', 'guazi_comics.json')
BLACKLIST_JSON = os.path.join(ROOT, 'data', 'blacklist.json')
API_ENV = os.path.join(ROOT, 'api', '.env')


def log(msg):
    sys.stdout.write('[purge] %s\n' % msg)
    sys.stdout.flush()


def blocked_ids():
    if not os.path.exists(BLACKLIST_JSON):
        return set()
    try:
        data = json.load(io.open(BLACKLIST_JSON, encoding='utf-8'))
    except Exception:  # noqa: BLE001
        return set()
    out = set()
    for key in (data.get('items') or {}):
        try:
            out.add(int(key))
        except (TypeError, ValueError):
            continue
    return out


def purge_json(blocked, dry):
    """从 JSON 移除黑名单条目，返回被移除的 (srcId, title) 列表。"""
    items = json.load(io.open(DATA_JSON, encoding='utf-8'))
    removed = [x for x in items if int(x.get('srcId') or 0) in blocked]
    if not removed:
        return []

    keep = [x for x in items if int(x.get('srcId') or 0) not in blocked]
    if not dry:
        shutil.copyfile(DATA_JSON, DATA_JSON + '.bak')
        with io.open(DATA_JSON, 'w', encoding='utf-8') as fh:
            json.dump(keep, fh, ensure_ascii=False, indent=1)
    return [(int(x.get('srcId') or 0), x.get('title') or '') for x in removed]


def db_url():
    if not os.path.exists(API_ENV):
        return None
    for line in io.open(API_ENV, encoding='utf-8'):
        if line.strip().startswith('DB_URL='):
            return line.split('=', 1)[1].strip()
    return None


def purge_db(blocked, dry):
    """删除数据库里的 comics 记录，并清理它们的收藏。返回 (部数, 收藏数, 标题列表)。"""
    url = db_url()
    if not url:
        log('! 读不到 api/.env 的 DB_URL，跳过数据库清理')
        return (0, 0, [])

    try:
        from sqlalchemy import bindparam, create_engine, text
    except ImportError:
        log('! 缺少 sqlalchemy，请在 api 的 venv 下运行；跳过数据库清理')
        return (0, 0, [])

    engine = create_engine(url)
    ids = sorted(blocked)
    if not ids:
        return (0, 0, [])

    with engine.begin() as c:
        rows = c.execute(
            text('SELECT id, title FROM comics WHERE src_id IN :ids')
            .bindparams(bindparam('ids', expanding=True)),
            {'ids': ids},
        ).all()
        if not rows:
            return (0, 0, [])

        comic_ids = [int(r[0]) for r in rows]
        titles = [r[1] or '' for r in rows]
        # favorites.comic_id 是 VARCHAR，按字符串匹配
        fav = c.execute(
            text('DELETE FROM favorites WHERE comic_id IN :cids')
            .bindparams(bindparam('cids', expanding=True)),
            {'cids': [str(i) for i in comic_ids]},
        ).rowcount

        if not dry:
            c.execute(
                text('DELETE FROM comics WHERE id IN :xids')
                .bindparams(bindparam('xids', expanding=True)),
                {'xids': comic_ids},
            )

    return (len(comic_ids), int(fav or 0), titles)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry', action='store_true', help='只列出会删除什么，不修改文件与数据库')
    ap.add_argument('--unblock', type=int, metavar='SRC_ID',
                    help='把某个 srcId 移出黑名单（源站补上封面后用），不执行清理')
    args = ap.parse_args()

    if args.unblock:
        ok = unblock(args.unblock)
        log(('已移出黑名单：%d' % args.unblock) if ok else ('%d 不在黑名单里' % args.unblock))
        return

    blocked = blocked_ids()
    if not blocked:
        log('黑名单为空，没有要清理的作品')
        return

    log('黑名单共 %d 部：%s' % (len(blocked), ','.join(str(x) for x in sorted(blocked))))

    removed = purge_json(blocked, args.dry)
    if removed:
        log('JSON：%s %d 部' % ('将移除' if args.dry else '已移除', len(removed)))
        for sid, title in removed:
            log('  - %s %s' % (sid, title))
    else:
        log('JSON：没有对应条目（可能已清理过）')

    count, fav, titles = purge_db(blocked, args.dry)
    if count:
        log('数据库：%s %d 部，连带清理收藏 %d 条'
            % ('将删除' if args.dry else '已删除', count, fav))
        for t in titles:
            log('  - %s' % t)
    else:
        log('数据库：没有对应记录（可能已清理过）')

    if not args.dry and (removed or count):
        log('下一步：python tools/build_data.py 重建静态数据，再导入数据库')


if __name__ == '__main__':
    main()
