#!/usr/bin/env python3
"""修正 comics 表里残留的 HTML 实体。

源站的部分标题夹着 HTML 实体（`&#41;` `&#37` `&amp;` 之类），
存进库后前端会原样显示成乱码，例如：

    &#440C1088;&#41 Fate Sketch XX

build_data.py 已在生成 data.js 时做 html.unescape，
但数据库里的旧数据需要单独修一次，否则后台与 /api/comics 仍返回乱码。

用法（服务器上，用 api 的虚拟环境）：
    cd /var/www/comic/api && .venv/bin/python ../tools/fix_html_entities.py

只改 title 与 chapter，其他字段不动；无变化时不写库。
"""
import html
import os
import sys

API_ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'api')
sys.path.insert(0, API_ROOT)

from sqlalchemy import text            # noqa: E402
from app.services.comics import tx     # noqa: E402


def main() -> None:
    with tx() as c:
        rows = c.execute(text('SELECT id, title, chapter FROM comics')).mappings().all()
        changed = 0
        for r in rows:
            old_title = r['title'] or ''
            old_chapter = r['chapter'] or ''
            title = html.unescape(old_title)
            chapter = html.unescape(old_chapter)
            if title == old_title and chapter == old_chapter:
                continue
            c.execute(
                text('UPDATE comics SET title = :t, chapter = :ch WHERE id = :id'),
                {'t': title, 'ch': chapter, 'id': r['id']},
            )
            print('  #%d  %s' % (r['id'], title))
            changed += 1
        print('检查 %d 条，修正 %d 条' % (len(rows), changed))


if __name__ == '__main__':
    main()
