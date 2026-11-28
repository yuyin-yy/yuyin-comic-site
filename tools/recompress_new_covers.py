# -*- coding: utf-8 -*-
"""只压缩「本次新下载」的封面（避免全量重压造成二次损失）。

读取 tools/localize_covers.py 写下的 .tmp/new-covers.txt，
把其中每张图缩到 320px 宽、webp q72，就地覆盖。

依赖 Pillow（系统 Python 里有）：
    /d/Python39/python tools/recompress_new_covers.py
"""
import io
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COVER_DIR = os.path.join(ROOT, 'public', 'imgs', 'covers2')
LIST_TXT = os.path.join(ROOT, '.tmp', 'new-covers.txt')
MAX_W = 320
QUALITY = 72


def main():
    if not os.path.exists(LIST_TXT):
        sys.exit('没有 new-covers.txt，先跑 tools/localize_covers.py')
    names = [x.strip() for x in io.open(LIST_TXT, encoding='utf-8') if x.strip()]
    before = after = 0
    done = 0
    for name in names:
        path = os.path.join(COVER_DIR, name)
        if not os.path.exists(path):
            print('  - 跳过（不存在）%s' % name)
            continue
        size = os.path.getsize(path)
        before += size
        try:
            with Image.open(path) as im:
                im = im.convert('RGB')
                if im.width > MAX_W:
                    im = im.resize((MAX_W, int(im.height * MAX_W / im.width)), Image.LANCZOS)
                im.save(path, 'WEBP', quality=QUALITY, method=6)
            done += 1
        except Exception as exc:  # noqa: BLE001
            print('  ! %s -> %s' % (name, exc))
            after += size
            continue
        after += os.path.getsize(path)
    print('压缩 %d 张：%.1f MB -> %.1f MB' % (done, before / 1048576, after / 1048576))


if __name__ == '__main__':
    main()
