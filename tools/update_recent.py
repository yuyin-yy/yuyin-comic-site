# -*- coding: utf-8 -*-
"""增量更新：每天抓最近更新的作品，只补有变化的章节。

与 scrape_scrapling.py 的分工：
  · scrape_scrapling.py：按「缺详情的 id 列表」批量补全（历史欠账）
  · update_recent.py   ：按「最近更新页」增量刷新（日常巡检）

流程：
  1. 抓 https://www.guazimanhua.com/update.php?date=all&page=1..N（每页约 30 条）
  2. 与 data/guazi_comics.json 对比：新作品，或章节号变大 → 需要抓详情
  3. 详情页用 Scrapling（curl_cffi 指纹伪装）串行抓，2~4 秒抖动，
     每 30 个休眠 20~30 秒；连续 2 次被风控即收工
  4. 合并回 data/guazi_comics.json（自动备份 .bak），可选：
       --build      重建 public/js/data.js + data-detail.js（静态兜底）
       --import-db  调本地 FastAPI 导入 comics 表

用法（在项目根目录执行）：
  python tools/update_recent.py --limit 10 --dry-run     # 只看会更新哪些，不抓详情
  python tools/update_recent.py --limit 200              # 真抓，写回 JSON
  python tools/update_recent.py --limit 200 --build      # 顺带重建静态数据
  python tools/update_recent.py --limit 200 --build --import-db
"""
import argparse
import html as htmllib
import io
import json
import os
import random
import re
import subprocess
import sys
import time
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from scrapling.fetchers import FetcherSession  # noqa: E402

import scrape_guazi as gz  # noqa: E402 复用详情解析（JSON-LD + 章节网格）

ROOT = gz.ROOT
BASE = gz.BASE
DATA_JSON = os.path.join(ROOT, 'data', 'guazi_comics.json')

# 同目录导入：黑名单里的作品不再抓取
from blacklist import ids as blocked_ids
STATE_JSON = os.path.join(ROOT, '.tmp', 'update_state.json')
BACKUP_JSON = DATA_JSON + '.bak'

LIST_URL = BASE + '/update.php?date=all&page=%d'
PAGE_SIZE = 30
PROFILES = ['chrome131', 'chrome136', 'chrome124', 'safari184', 'edge101']
BLOCK_WORDS = ('访问过于频繁', '访问频繁', '安全检测', 'Just a moment', 'Access denied', '403 Forbidden')

CARD_RE = re.compile(r'<article class="timeline-item">(.*?)</article>', re.S)


def log(msg):
    sys.stdout.write('[%s] %s\n' % (time.strftime('%H:%M:%S'), msg))
    sys.stdout.flush()


def read_json(path, default):
    if not os.path.exists(path):
        return default
    with io.open(path, encoding='utf-8') as f:
        return json.load(f)


def write_json(path, data):
    tmp = path + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def today_minus(days):
    return (date.today() - timedelta(days=days)).isoformat()


def resolve_date(label, clock=''):
    """把「今天 / 昨天 / 11-26 / 2026-11-26」统一成 YYYY-MM-DD。"""
    label = (label or '').strip()
    if '今天' in label:
        return date.today().isoformat()
    if '昨天' in label:
        return today_minus(1)
    m = re.match(r'(\d{4})-(\d{2})-(\d{2})', label)
    if m:
        return label[:10]
    m = re.match(r'(\d{1,2})-(\d{1,2})', label)
    if m:
        mm, dd = int(m.group(1)), int(m.group(2))
        d = date(date.today().year, mm, dd)
        if d > date.today():  # 跨年：12-31 在 1 月看到时算去年
            d = date(date.today().year - 1, mm, dd)
        return d.isoformat()
    return ''


def chapter_no(text):
    m = re.search(r'第?\s*(\d+)', text or '')
    return int(m.group(1)) if m else 0


def norm_chapter(name):
    """与 scrape_guazi.build() 相同的规范化：'55 标题' -> '第55话 标题'。"""
    name = (name or '').strip()
    m = re.match(r'^(\d+)\s*[-_.、:：]?\s*(.*)$', name)
    if m:
        return '第%d话' % int(m.group(1)) + ((' ' + m.group(2)) if m.group(2) else '')
    return name


def parse_list(html_text):
    """解析最近更新页的一个分页，返回卡片数组。"""
    cards = []
    for block in CARD_RE.findall(html_text):
        link = re.search(r'/comic\.php\?id=(\d+)', block)
        if not link:
            continue
        title = re.search(r'<h2><a[^>]*>(.*?)</a></h2>', block, re.S)
        chap = re.search(r'<div class="chapter-row">\s*<a[^>]*>(.*?)</a>', block, re.S)
        cell = re.search(r'<div class="time-cell"><span>(.*?)</span><strong>(.*?)</strong>', block, re.S)
        cover = re.search(r'<img[^>]+src="([^"]+)"', block)
        cards.append({
            'srcId': int(link.group(1)),
            'title': htmllib.unescape(re.sub(r'<[^>]+>', '', title.group(1))).strip() if title else '',
            'chapter': htmllib.unescape(re.sub(r'<[^>]+>', '', chap.group(1))).strip() if chap else '',
            'date': resolve_date(cell.group(1) if cell else '', cell.group(2) if cell else ''),
            'coverRemote': cover.group(1) if cover else '',
        })
    return cards


def page_title(resp):
    try:
        t = resp.css('title::text')
        return (t[0] if t else '') or ''
    except Exception:  # noqa: BLE001
        return ''


def is_block(resp):
    status = getattr(resp, 'status', 0)
    if status in (403, 429, 503):
        return True
    if status != 200:
        return False
    return any(w in page_title(resp) for w in BLOCK_WORDS)


def fetch_detail(sess, sid):
    """抓详情并解析；失败返回 None。调用方负责节流。"""
    url = '%s/comic.php?id=%d' % (BASE, sid)
    resp = sess.get(url, timeout=30, retries=0, stealthy_headers=True)
    if is_block(resp):
        raise RuntimeError('blocked:%s' % getattr(resp, 'status', '?'))
    if getattr(resp, 'status', 0) == 404:
        return None
    html_text = resp.html_content if hasattr(resp, 'html_content') else str(resp.body)
    det = gz.parse_detail(html_text, sid)
    return det if det and det.get('chapters') else None


def merge_item(old, det, card):
    """把详情合并进已有记录；新作品则用详情 + 卡片信息拼一条。"""
    item = dict(old or {})
    chs = det.get('chapters') or []
    latest = chs[0] if chs else None

    item['srcId'] = det.get('srcId') or card['srcId']
    item['title'] = det.get('title') or item.get('title') or card['title']
    item['author'] = det.get('author') or item.get('author') or ''
    tags = [t for t in (det.get('genres') or []) if t]
    if tags:
        item['tags'] = tags[:4]
    item.setdefault('tags', [])

    if latest:
        item['chapter'] = norm_chapter(latest[1])
        item['readUrl'] = '%s/chapter.php?id=%d' % (BASE, latest[0])
    item['total'] = max(int(det.get('total') or 0), len(chs), int(item.get('total') or 0))
    item['updated'] = det.get('updated') or card.get('date') or item.get('updated') or ''
    item['desc'] = det.get('desc') or item.get('desc') or ''
    item['detailUrl'] = det.get('detailUrl') or item.get('detailUrl') or ('%s/comic.php?id=%d' % (BASE, card['srcId']))

    state = (det.get('state') or '').strip()
    if state in ('完结', '已完结'):
        item['status'] = '已完结'
    else:
        item.setdefault('status', '连载中')

    if 'rating' not in item:
        item['rating'] = 0
    if 'heat' not in item:
        item['heat'] = gz.parse_heat(det.get('heat_text')) if hasattr(gz, 'parse_heat') else 0
    if not item.get('region'):
        item['region'] = ''
    if not item.get('audience'):
        item['audience'] = ''
    if not item.get('cover'):
        item['cover'] = det.get('cover_remote') or card.get('coverRemote') or 'imgs/placeholder.svg'

    norm = []
    for c in chs[:16]:
        name = norm_chapter(c[1])
        norm.append([c[0], name, c[2] if len(c) > 2 else ''])
    item['chs'] = norm or item.get('chs') or []
    return item


def collect_cards(sess, want, max_pages=30):
    """抓取更新列表，直到凑够 want 条或页数上限。"""
    cards, seen = [], set()
    for page in range(1, max_pages + 1):
        url = LIST_URL % page
        resp = sess.get(url, timeout=30, retries=0, stealthy_headers=True)
        if is_block(resp):
            log('列表第 %d 页被拦（HTTP %s），停止翻页' % (page, getattr(resp, 'status', '?')))
            break
        html_text = resp.html_content if hasattr(resp, 'html_content') else str(resp.body)
        batch = parse_list(html_text)
        log('列表第 %d 页：%d 条' % (page, len(batch)))
        if not batch:
            break
        for c in batch:
            if c['srcId'] in seen:
                continue
            seen.add(c['srcId'])
            cards.append(c)
        if len(cards) >= want * 1.6 or len(cards) >= want + 120:
            break  # 多抓一些候选，留出“无变化”的余量
        time.sleep(random.uniform(1.2, 2.4))
    return cards


def import_db(api='http://127.0.0.1:8000'):
    """调用本地 FastAPI 导入：POST /api/ops/comics/import，再轮询任务结果。"""
    import urllib.request

    try:
        req = urllib.request.Request(api + '/api/ops/comics/import', data=b'{}', method='POST',
                                     headers={'Content-Type': 'application/json'})
        data = json.loads(urllib.request.urlopen(req, timeout=15).read().decode('utf-8'))
    except Exception as exc:  # noqa: BLE001
        log('!! 导入数据库失败（API 未运行？）：%s' % exc)
        return False

    task_id = (data.get('task') or {}).get('id') or ''
    log('已提交导入任务 %s，等待完成…' % task_id)
    for _ in range(40):
        time.sleep(3)
        try:
            with urllib.request.urlopen('%s/api/ops/tasks/%s' % (api, task_id), timeout=10) as r:
                task = json.loads(r.read().decode('utf-8'))
        except Exception:  # noqa: BLE001
            continue
        if task.get('status') in ('success', 'failed'):
            log('导入任务 %s：%s %s' % (task_id, task['status'], task.get('output') or task.get('error') or ''))
            return task.get('status') == 'success'
    log('导入任务超时，稍后可在 /docs 的 /api/ops/tasks 查看')
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=200, help='本次最多更新多少部（默认 200）')
    ap.add_argument('--dry-run', action='store_true', help='只列出会更新哪些，不抓详情、不写文件')
    ap.add_argument('--build', action='store_true', help='写回 JSON 后重建 data.js / data-detail.js')
    ap.add_argument('--import-db', action='store_true', help='写回后调用本地 FastAPI 导入数据库')
    ap.add_argument('--min-delay', type=float, default=2.0)
    ap.add_argument('--max-delay', type=float, default=4.0)
    args = ap.parse_args()

    items = read_json(DATA_JSON, [])
    by_src = {int(x['srcId']): x for x in items if x.get('srcId')}
    log('本地已有 %d 部；本次上限 %d 部' % (len(items), args.limit))

    updated, created, skipped, failed = [], [], 0, []
    start = time.time()

    with FetcherSession(impersonate=PROFILES[0], stealthy_headers=True, timeout=30) as sess:
        cards = collect_cards(sess, args.limit)
        log('共拿到 %d 条候选（去重后）' % len(cards))

        # 黑名单：封面永久缺失（404）的作品，列表里再出现也直接跳过
        blocked = blocked_ids()
        skip_blocked = 0
        todo = []
        for c in cards:
            if int(c['srcId']) in blocked:
                skip_blocked += 1
                continue
            old = by_src.get(c['srcId'])
            if old is None:
                todo.append(('new', c, None))
            elif chapter_no(c['chapter']) > chapter_no(old.get('chapter')):
                todo.append(('update', c, old))
        if skip_blocked:
            log('跳过黑名单 %d 部（封面缺失，不再抓取）' % skip_blocked)
        log('需要抓详情：新增 %d 部 / 章节有更新 %d 部'
            % (sum(1 for t in todo if t[0] == 'new'), sum(1 for t in todo if t[0] == 'update')))

        if args.dry_run:
            for kind, c, old in todo[:args.limit]:
                tag = '新增' if kind == 'new' else ('%s -> %s' % (old.get('chapter'), c['chapter']))
                log('  [%s] %s %s' % (tag, c['srcId'], c['title']))
            log('dry-run 结束，未修改任何文件')
            return

        ok = 0
        blocks = 0
        for n, (kind, c, old) in enumerate(todo[:args.limit], 1):
            if n > 1 and n % 30 == 1:
                pause = random.uniform(20, 30)
                log('-- 批次休眠 %.0fs（已处理 %d/%d）--' % (pause, n - 1, min(len(todo), args.limit)))
                time.sleep(pause)
            try:
                det = fetch_detail(sess, c['srcId'])
            except RuntimeError as exc:
                blocks += 1
                wait = [90, 150][min(blocks - 1, 1)] + random.uniform(0, 20)
                log('  ! %s 触发风控（%s），冷却 %.0fs' % (c['srcId'], exc, wait))
                failed.append(c['srcId'])
                time.sleep(wait)
                if blocks >= 2:
                    log('连续 %d 次被拦，本次收工（已成功 %d 部）' % (blocks, ok))
                    break
                continue
            except Exception as exc:  # noqa: BLE001
                log('  ! %s 请求异常 %s' % (c['srcId'], exc))
                failed.append(c['srcId'])
                time.sleep(random.uniform(args.min_delay, args.max_delay))
                continue

            blocks = 0
            if not det:
                log('  - %s 详情不可用（404 或页面残缺），跳过' % c['srcId'])
                failed.append(c['srcId'])
                continue

            merged = merge_item(old, det, c)
            by_src[c['srcId']] = merged
            if kind == 'new':
                items.append(merged)
                created.append(c['srcId'])
            else:
                # 原地替换
                for i, x in enumerate(items):
                    if int(x.get('srcId') or 0) == c['srcId']:
                        items[i] = merged
                        break
                updated.append(c['srcId'])
            ok += 1
            if ok % 10 == 0:
                log('  已更新 %d 部（最近：%s %s）' % (ok, c['srcId'], merged.get('chapter')))
            time.sleep(random.uniform(args.min_delay, args.max_delay))

    if not (updated or created):
        log('没有任何变化，不写文件')
    else:
        if os.path.exists(DATA_JSON):
            with io.open(DATA_JSON, 'rb') as src, io.open(BACKUP_JSON, 'wb') as dst:
                dst.write(src.read())
        write_json(DATA_JSON, items)
        log('已写回 %s（新增 %d，更新 %d，失败 %d）' % (DATA_JSON, len(created), len(updated), len(failed)))

        # 打印本次变化明细，方便在日志里回看「导入了哪些、改了什么」
        if created:
            log('【新增 %d 部】' % len(created))
            for sid in created:
                it = by_src.get(sid) or {}
                log('  + %s [srcId=%s] %s' % (it.get('title') or '（无标题）', sid, it.get('chapter') or ''))
        if updated:
            log('【更新 %d 部】' % len(updated))
            for sid in updated:
                it = by_src.get(sid) or {}
                log('  ~ %s [srcId=%s] %s' % (it.get('title') or '（无标题）', sid, it.get('chapter') or ''))
        if failed:
            log('【失败 %d 部】%s' % (len(failed), ', '.join(str(s) for s in failed)))

        if args.build:
            log('重建静态数据（data.js / data-detail.js）…')
            r = subprocess.run([sys.executable, os.path.join(ROOT, 'tools', 'build_data.py')],
                               cwd=ROOT, capture_output=True, text=True)
            log('build_data.py 退出码 %d' % r.returncode)
            if r.stdout:
                print(r.stdout[-800:])
            if r.returncode != 0 and r.stderr:
                print(r.stderr[-800:])

        if args.import_db:
            import_db()

    state = {
        'last_run': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'seconds': round(time.time() - start, 1),
        'created': created,
        'updated': updated,
        'failed': failed,
        'total_after': len(items),
    }
    os.makedirs(os.path.dirname(STATE_JSON), exist_ok=True)
    write_json(STATE_JSON, state)
    log('完成：新增 %d，更新 %d，失败 %d，用时 %.0fs' % (len(created), len(updated), len(failed), state['seconds']))


if __name__ == '__main__':
    main()
