#!/usr/bin/env python3
"""刷新热度：抓源站「人气榜」，把详情页里的真实热度写回本地 JSON。

为什么需要它：
    build_data.py 只读 data/guazi_comics.json，而每日更新只抓「最近更新」列表。
    结果是新作品能进库，但热度字段停在抓取那一刻 —— 人气榜头部永远是那几部老作品。
    这个脚本专门补这一块：按人气榜顺序扫一遍，把 heat 刷成当前值。

为什么必须进详情页：
    列表页只有评分（<span class="score">），热度在详情页的「热度」信息条里，
    形如 <span>热度</span><b>220.31万</b>。

用法（服务器上，用 .venv-scrape）：
    cd /var/www/comic
    .venv-scrape/bin/python tools/refresh_heat.py          # 默认抓前 3 页
    .venv-scrape/bin/python tools/refresh_heat.py 5        # 抓前 5 页

只改 heat 字段，不增删作品：
    库里没有的作品只记录下来（人气榜上有、但我们没抓过），留给下次全量抓取处理。
    这样脚本永远只是「刷新」，不会把半成品塞进数据里。
"""
import io
import json
import os
import random
import re
import sys
import time

try:
    from scrapling.fetchers import Fetcher
except ImportError:
    sys.exit('缺少 scrapling，请先 pip install scrapling')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data', 'guazi_comics.json')
BASE = 'https://www.guazimanhua.com'
DEFAULT_PAGES = 3      # 3 页 × 约 20 部 = 60 部，足够覆盖人气榜头部


def fetch(url, retries=2):
    """带抖动与退避的请求。风控只会返回 200 但内容是错误页，所以还要查标题。"""
    for attempt in range(retries + 1):
        time.sleep(random.uniform(1.8, 3.2))
        try:
            page = Fetcher.get(url, stealthy_headers=True)
            if page.status == 200:
                html = page.html_content
                if '<title>403' in html or '访问过于频繁' in html:
                    raise RuntimeError('命中风控页')
                return html
            if page.status in (403, 429):
                wait = 90 * (attempt + 1)
                print('    HTTP %d，等待 %d 秒后重试' % (page.status, wait))
                time.sleep(wait)
                continue
            print('    HTTP %d' % page.status)
        except Exception as err:  # noqa: BLE001
            print('    请求失败：%s' % err)
        time.sleep(5)
    return ''


def parse_heat_text(html):
    """取出「热度」信息条里的原始文本，如 '220.31万' / '1'。"""
    m = re.search(r'<span>热度</span><b>([^<]+)</b>', html)
    return m.group(1).strip() if m else ''


def to_int(txt):
    """'160.89万' -> 1608900；'1.2亿' -> 120000000；'1' -> 1"""
    if not txt:
        return 0
    m = re.search(r'([\d.]+)\s*(亿|万)?', txt)
    if not m:
        return 0
    value = float(m.group(1))
    unit = m.group(2)
    if unit == '亿':
        value *= 100000000
    elif unit == '万':
        value *= 10000
    return int(value)


def main():
    pages = DEFAULT_PAGES
    if len(sys.argv) > 1:
        try:
            pages = max(1, int(sys.argv[1]))
        except ValueError:
            pass

    if not os.path.exists(SRC):
        sys.exit('缺少 %s' % SRC)

    raw = json.load(io.open(SRC, encoding='utf-8'))
    by_src = {}
    for item in raw:
        key = str(item.get('srcId') or '')
        if key:
            by_src[key] = item

    # ① 人气榜列表：按榜单顺序拿到作品 id
    ids = []
    for page in range(1, pages + 1):
        html = fetch('%s/category.php?sort=hits&page=%d' % (BASE, page))
        found = re.findall(r'comic\.php\?id=(\d+)', html)
        found = list(dict.fromkeys(found))     # 页内去重
        print('  第 %d 页：%d 部' % (page, len(found)))
        ids += found
    ids = list(dict.fromkeys(ids))             # 跨页去重，保留榜单顺序
    if not ids:
        sys.exit('人气榜没抓到任何 id，可能是页面结构变了')
    print('人气榜共 %d 部，开始逐部取热度…' % len(ids))

    # ② 逐部进详情页取热度
    changed = same = failed = 0
    missing = []
    blocked = blocked_ids()
    for idx, sid in enumerate(ids, 1):
        # 黑名单里的作品不再请求详情：它们已从 JSON 移除，取热度没有意义
        if int(sid) in blocked:
            continue
        item = by_src.get(str(sid))
        if item is None:
            missing.append(sid)
            continue

        html = fetch('%s/comic.php?id=%s' % (BASE, sid))
        if not html:
            failed += 1
            continue
        txt = parse_heat_text(html)
        if not txt:
            failed += 1
            continue

        new_heat = to_int(txt)
        old_heat = int(item.get('heat') or 0)
        if new_heat != old_heat:
            item['heat'] = new_heat
            changed += 1
            print('  [%3d/%3d] %-22s %9d → %9d'
                  % (idx, len(ids), str(item.get('title') or '')[:22], old_heat, new_heat))
        else:
            same += 1

    # ③ 写回（只在真有变化时写，避免无谓地改动文件时间戳）
    if changed:
        with io.open(SRC + '.tmp', 'w', encoding='utf-8') as fh:
            json.dump(raw, fh, ensure_ascii=False, indent=1)
        os.replace(SRC + '.tmp', SRC)

    print('—— 完成：更新 %d · 无变化 %d · 失败 %d · 榜上有但库里没有 %d'
          % (changed, same, failed, len(missing)))
    if missing:
        print('   库里没有的作品 id（留给下次全量抓取）：' + ', '.join(missing[:30]))
    if changed:
        print('   下一步：python tools/build_data.py 重建 data.js，再导入数据库')


if __name__ == '__main__':
    main()
