#!/usr/bin/env python3
"""榜单排名变化：每天对比 Top 10，把名次变动写进日志。

为什么需要单独记录：
    heat 一天只涨几百到几千（相对 200 万的基数不到 0.1%），
    在页面上几乎看不出变化。但「谁进了前十」「谁掉出去了」「第 2 名和第 3 名换了」
    是运营上真正关心的事，而且事后完全无从追溯 —— 所以每天留一份快照。

输出会直接进 logs/update-YYYY-MM-DD.log，供事后翻查。

用法（服务器上，用 api 的虚拟环境）：
    cd /var/www/comic/api && .venv/bin/python ../tools/rank_daily.py
"""
import io
import json
import os
import sys
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'api'))

from sqlalchemy import text             # noqa: E402
from app.services.comics import conn    # noqa: E402

SNAP = os.path.join(ROOT, 'data', 'rank_snapshot.json')
TOP_N = 10

# 与前端 pages/rank.js 的 BOARDS 保持一致，否则日志和页面会对不上
BOARDS = [
    ('hot',   '人气榜', 'WHERE archived = 0 ORDER BY heat DESC, id ASC'),
    ('score', '评分榜', 'WHERE archived = 0 AND rating > 0 ORDER BY rating DESC, heat DESC'),
    ('end',   '完结榜', "WHERE archived = 0 AND status = '已完结' ORDER BY heat DESC, id ASC"),
    ('fresh', '更新榜', 'WHERE archived = 0 AND updated IS NOT NULL ORDER BY updated DESC, id ASC'),
]


def pad(text_str, width):
    """按东亚字符宽度补空格：一个汉字占 2 列，否则日志里的竖列会歪。"""
    used = sum(2 if ord(ch) > 127 else 1 for ch in text_str)
    room = width - used
    return text_str + (' ' * room if room > 0 else '')


def fmt_heat(value):
    n = int(value or 0)
    if n >= 100000000:
        return '%.2f亿' % (n / 1e8)
    if n >= 10000:
        return '%.2f万' % (n / 1e4)
    return str(n)


def main():
    old = {}
    if os.path.exists(SNAP):
        try:
            old = json.load(io.open(SNAP, encoding='utf-8'))
        except Exception as err:        # noqa: BLE001  文件损坏就当首次
            print('（快照读取失败：%s；本次按首次记录处理）' % err)
            old = {}

    old_boards = old.get('boards') or {}
    first_run = not old_boards

    new_boards = {}
    lines = []

    if first_run:
        lines.append('（首次记录，仅留档；从明天起会对比名次变化）')
        lines.append('')

    with conn() as c:
        for key, label, where in BOARDS:
            rows = c.execute(text(
                'SELECT id, title, heat, rating, updated FROM comics ' + where
                + ' LIMIT %d' % TOP_N
            )).mappings().all()
            new_boards[key] = [
                {
                    'id': int(r['id']),
                    'title': str(r['title'] or ''),
                    'heat': int(r['heat'] or 0),
                    'rating': float(r['rating'] or 0),
                    'updated': str(r['updated'] or ''),
                }
                for r in rows
            ]

            prev = old_boards.get(key) or []
            prev_rank = {str(x.get('id')): i + 1 for i, x in enumerate(prev)}

            lines.append('%s Top %d：' % (label, TOP_N))
            for idx, row in enumerate(rows, 1):
                rid = str(row['id'])
                title = pad(str(row['title'] or '')[:20], 42)

                if key == 'score':
                    metric = '%5.1f 分 ' % float(row['rating'] or 0)
                elif key == 'fresh':
                    metric = '%s ' % (row['updated'] or '          ')
                else:
                    metric = '%10s ' % fmt_heat(row['heat'])

                mark = ''
                if not first_run:
                    if rid not in prev_rank:
                        mark = '★ 新进'
                    else:
                        delta = prev_rank[rid] - idx
                        if delta > 0:
                            mark = '↑%d（原 #%d）' % (delta, prev_rank[rid])
                        elif delta < 0:
                            mark = '↓%d（原 #%d）' % (-delta, prev_rank[rid])

                lines.append('  #%-2d %s%s%s' % (idx, title, metric, mark))

            current = {str(r['id']) for r in rows}
            dropped = [x for x in prev if str(x.get('id')) not in current]
            if dropped and not first_run:
                names = '、'.join(str(x.get('title') or '')[:12] for x in dropped[:5])
                lines.append('      跌出 Top %d：%s' % (TOP_N, names))

            lines.append('')

    print('\n'.join(lines).rstrip())

    tmp = SNAP + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(
            {'date': date.today().isoformat(), 'boards': new_boards},
            fh, ensure_ascii=False, indent=1,
        )
    os.replace(tmp, SNAP)   # 原子替换：中途出错不会留下损坏的快照


if __name__ == '__main__':
    main()
