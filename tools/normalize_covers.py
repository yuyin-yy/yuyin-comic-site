# -*- coding: utf-8 -*-
"""封面扩展名规范化：把「内容其实是 WebP、后缀却写成 .jpg/.png」的文件改回 .webp。

为什么需要：
  localize_covers.py 按源站 URL 的后缀命名（.jpg/.png），
  随后 recompress_new_covers.py 会就地转成 WebP——文件内容变了，后缀没变。
  浏览器按 Content-Type（image/jpeg）解析 WebP 字节，部分环境会显示失败。

做法：
  读文件头：RIFF....WEBP → 改名为 <srcId>.webp，并同步改写 data/guazi_comics.json
  其余（真 JPEG/PNG）保持不动。

用法：
  python tools/normalize_covers.py --dry-run
  python tools/normalize_covers.py
"""
import argparse
import io
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_JSON = os.path.join(ROOT, 'data', 'guazi_comics.json')
COVER_DIR = os.path.join(ROOT, 'public', 'imgs', 'covers2')


def is_webp(path):
    try:
        with open(path, 'rb') as fh:
            head = fh.read(12)
        return head[:4] == b'RIFF' and head[8:12] == b'WEBP'
    except Exception:  # noqa: BLE001
        return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    items = json.load(io.open(DATA_JSON, encoding='utf-8'))
    changes = []
    for x in items:
        cov = str(x.get('cover') or '')
        if not cov.startswith('imgs/covers2/'):
            continue
        stem, ext = os.path.splitext(os.path.basename(cov))
        if ext.lower() == '.webp':
            continue
        src = os.path.join(COVER_DIR, stem + ext)
        if not os.path.exists(src) or not is_webp(src):
            continue
        dst_name = stem + '.webp'
        dst = os.path.join(COVER_DIR, dst_name)
        changes.append((x.get('srcId'), cov, dst_name, src, dst))
        x['cover'] = 'imgs/covers2/' + dst_name

    print('需要改名 %d 张' % len(changes))
    for c in changes[:5]:
        print('  srcId=%s  %s -> %s' % (c[0], os.path.basename(c[1]), c[2]))
    if args.dry_run or not changes:
        return

    for _, _, _, src, dst in changes:
        if os.path.exists(dst):
            os.remove(src)          # 目标已存在（重跑过），删掉旧后缀那份
        else:
            os.replace(src, dst)

    tmp = DATA_JSON + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(items, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, DATA_JSON)
    print('已改文件名并回写 %s' % os.path.relpath(DATA_JSON, ROOT))


if __name__ == '__main__':
    main()
