# -*- coding: utf-8 -*-
"""把「远程封面」下载到本地，保证站点不依赖源站图床。

背景：
  update_recent.py 新增作品时，封面字段填的是源站地址（http...）。
  如果直接上线，这些封面会由访客浏览器向源站请求，
  一旦源站开防盗链或限流，页面上就是一片占位图。

注意：
  源站图床对浏览器的指纹（curl_cffi/impersonate）反而会返回 403，
  普通 HTTP 客户端带一个常规 UA 就能拿到，所以这里不用 Scrapling。

用法（项目根目录）：
  python tools/localize_covers.py --limit 100 --dry-run   # 只统计有几张要下
  python tools/localize_covers.py --limit 100             # 下载并回写 JSON

之后建议：
  /d/Python39/python.exe tools/recompress_new_covers.py   # 只压新下的图（可选）
  python tools/build_data.py                              # 重建前端数据
"""
import argparse
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

# 同目录导入：脚本以 python tools/xxx.py 运行时 sys.path[0] 就是 tools/
from blacklist import block

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_JSON = os.path.join(ROOT, 'data', 'guazi_comics.json')
COVER_DIR = os.path.join(ROOT, 'public', 'imgs', 'covers2')
LIST_TXT = os.path.join(ROOT, '.tmp', 'new-covers.txt')
EXT_OK = ('.jpg', '.jpeg', '.png', '.webp')
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')


def log(msg):
    sys.stdout.write('[%s] %s\n' % (time.strftime('%H:%M:%S'), msg))
    sys.stdout.flush()


def guess_ext(url, ctype=''):
    ctype = (ctype or '').lower()
    if 'webp' in ctype:
        return '.webp'
    if 'png' in ctype:
        return '.png'
    if 'jpeg' in ctype or 'jpg' in ctype:
        return '.jpg'
    ext = os.path.splitext((url or '').split('?')[0])[1].lower()
    return ext if ext in EXT_OK else '.jpg'


def is_image(data):
    if not data or len(data) < 1200:
        return False
    return data[:3] == b'\xff\xd8\xff' or data[:8] == b'\x89PNG\r\n\x1a\n' or data[:4] == b'RIFF'


def download(url, timeout=25):
    req = urllib.request.Request(url, headers={
        'User-Agent': UA,
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Referer': 'https://www.guazimanhua.com/',
    })
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers.get('Content-Type', '')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=200, help='本次最多下载多少张')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    items = json.load(io.open(DATA_JSON, encoding='utf-8'))
    todo = [x for x in items if str(x.get('cover') or '').startswith('http')]
    log('待本地化封面 %d 张（JSON 共 %d 条）' % (len(todo), len(items)))
    if args.dry_run or not todo:
        return

    os.makedirs(COVER_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(LIST_TXT), exist_ok=True)
    todo = todo[:args.limit]
    saved = []
    ok, fail = 0, 0

    def work(x):
        sid = x.get('srcId')
        try:
            body, ctype = download(x['cover'])
            if not is_image(body):
                log('  ! %s 返回的不是图片（%d 字节）' % (sid, len(body)))
                return None
            name = '%s%s' % (sid, guess_ext(x['cover'], ctype))
            path = os.path.join(COVER_DIR, name)
            with io.open(path, 'wb') as fh:
                fh.write(body)
            x['cover'] = 'imgs/covers2/%s' % name
            return name
        except urllib.error.HTTPError as exc:
            # 404/410 = 源站确实没有这张图，属于永久缺失：
            # 拉黑，后续不再抓取这部作品（省掉每天 3 秒的无效请求）。
            # 其他状态码（403/5xx）与超时都是临时问题，不拉黑，下次还会重试。
            if exc.code in (404, 410):
                if block(sid, x.get('title'), '封面 HTTP %d' % exc.code):
                    log('  ! %s 封面 %d，已加入黑名单（后续不再抓取）' % (sid, exc.code))
            else:
                log('  ! %s 下载失败 %s（不拉黑，下次重试）' % (sid, exc))
            return None
        except Exception as exc:  # noqa: BLE001
            log('  ! %s 下载失败 %s' % (sid, exc))
            return None

    # 4 路并发；源站图床是 CDN，这点并发不会触发风控
    with ThreadPoolExecutor(max_workers=4) as pool:
        for n, name in enumerate(pool.map(work, todo), 1):
            if name:
                ok += 1
                saved.append(name)
            else:
                fail += 1
            if n % 20 == 0:
                log('  进度 %d / %d（成功 %d）' % (n, len(todo), ok))

    if ok:
        tmp = DATA_JSON + '.tmp'
        with io.open(tmp, 'w', encoding='utf-8') as fh:
            json.dump(items, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, DATA_JSON)
        with io.open(LIST_TXT, 'w', encoding='utf-8') as fh:
            fh.write('\n'.join(saved))
    log('完成：成功 %d 张，失败 %d 张' % (ok, fail))
    if ok:
        log('下一步：可选 tools/recompress_new_covers.py 压缩，然后 python tools/build_data.py')


if __name__ == '__main__':
    main()
