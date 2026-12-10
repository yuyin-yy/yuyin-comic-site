# -*- coding: utf-8 -*-
"""
把抓取结果整理成前端数据源 public/js/data.js。

输入：data/guazi_comics.json（tools/scrape_guazi.py 产出）
输出：public/js/data.js（window.COMICS = [...]）

只做三件事：
  1. 过滤掉连原站地址都没有的条目（有地址的一律保留，不留纯死链）
  2. 按「有章节优先 + 热度」排序并重新编号，id 从 1 开始
  3. 补齐前端用得到的派生字段（chapterNo / total / hasChs / pending）
"""
import io
import html
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data', 'guazi_comics.json')
OUT = os.path.join(ROOT, 'public', 'js', 'data.js')
OUT_DETAIL = os.path.join(ROOT, 'public', 'js', 'data-detail.js')
# 极小的统计文件：资料页 / 登录页不加载 data.js（600KB+），
# 但页脚要显示「共收录 N 部」，所以单独给一份只有数字的文件。
OUT_META = os.path.join(ROOT, 'public', 'js', 'meta.js')
ID_MAP = os.path.join(ROOT, 'data', 'id_map.json')
# 后台「归档」的作品 src_id 名单，一行一个。
# 归档只写数据库，JSON 里仍保留 —— 生成静态数据时要按这个名单剔掉，
# 否则归档的作品会被 data.js 又加回前台（API 已过滤，但首屏会闪一下）。
ARCHIVED = os.path.join(ROOT, 'data', 'archived_src_ids.txt')


def load_archived():
    """读取归档名单；文件不存在就当作没有归档（新环境或还没导出过）。"""
    if not os.path.exists(ARCHIVED):
        return set()
    ids = set()
    for line in io.open(ARCHIVED, encoding='utf-8'):
        line = line.strip()
        if line.isdigit():
            ids.add(int(line))
    return ids


def chapter_no(name):
    m = re.search(r'第?(\d+)', name or '')
    return int(m.group(1)) if m else 0


def _map_from_previous_output():
    """没有 id_map.json 时，从上一版 data.js 反推「srcId -> id」。

    这样第一次启用稳定编号时，已有作品的 id 一个都不变，
    老用户收藏（favorites.comic_id）不会指到别的作品上。
    """
    try:
        raw = io.open(OUT, encoding='utf-8').read()
        marker = 'window.COMICS = '
        body = raw[raw.index(marker) + len(marker):].strip().rstrip(';')
        old = json.loads(body)
        return {str(x['srcId']): int(x['id']) for x in old if x.get('srcId')}
    except Exception:  # noqa: BLE001
        return {}


def load_id_map():
    if os.path.exists(ID_MAP):
        try:
            raw = json.load(io.open(ID_MAP, encoding='utf-8'))
            return {str(k): int(v) for k, v in raw.items()}
        except Exception:  # noqa: BLE001
            pass
    return _map_from_previous_output()


def _atomic_write(path, text):
    """先写同目录临时文件，再 os.replace。
    管理员在后台连续改动会触发重建，直接覆盖有概率让正在读的请求拿到半截文件。"""
    tmp = path + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8') as fh:
        fh.write(text)
    os.replace(tmp, path)


def save_id_map(mapping):
    ordered = {k: mapping[k] for k in sorted(mapping, key=lambda s: mapping[s])}
    _atomic_write(ID_MAP, json.dumps(ordered, ensure_ascii=False, indent=1) + '\n')


def main():
    if not os.path.exists(SRC):
        sys.exit('缺少 %s，请先运行 python tools/scrape_guazi.py --all' % SRC)
    raw = json.load(io.open(SRC, encoding='utf-8'))

    items = []
    archived = load_archived()
    dropped = 0
    for x in raw:
        # 至少要能跳到原站作品页，否则这条数据没有意义
        if not (x.get('detailUrl') or x.get('readUrl')):
            continue
        # 后台已归档的作品不进静态数据
        if archived and int(x.get('srcId') or 0) in archived:
            dropped += 1
            continue
        x['hasChs'] = 1 if x.get('chs') else 0
        # 章节没抓到的标记 pending：前端阅读入口改跳站内 404.html，
        # 不再把用户送去原站（源站对详情页限流，跳过去也是空的）
        x['pending'] = 0 if x['hasChs'] else 1
        # 源站标题里夹着 HTML 实体（&#41 &amp 之类），前端会原样显示成乱码。
        # 在这里统一解码，数据库那边由 tools/fix_html_entities.py 同步修一次。
        x['title'] = html.unescape(str(x.get('title') or ''))
        x['chapter'] = html.unescape(str(x.get('chapter') or ''))
        x['chapterNo'] = chapter_no(x.get('chapter'))
        x['total'] = int(x.get('total') or len(x['chs']))
        x['heat'] = int(x.get('heat') or 0)
        x['rating'] = round(float(x.get('rating') or 0), 1)
        items.append(x)

    # 已有章节链接的排前面，其余按热度、标题排，保证首页看到的都是能直接开读的
    items.sort(key=lambda x: (-x['hasChs'], -x['heat'], x['title']))

    # 稳定编号：id 一旦分配就跟着 srcId 走，不再随排序变化而重排。
    # 收藏表存的是这个 id，重排会让老用户的收藏指到别的作品上；
    # 新作品顺延取 max+1，映射写回 data/id_map.json 供接口导入复用。
    id_map = load_id_map()
    next_id = (max(id_map.values()) if id_map else 0) + 1
    for x in items:
        key = str(x.get('srcId') or '')
        if key and key in id_map:
            x['id'] = id_map[key]
        else:
            x['id'] = next_id
            if key:
                id_map[key] = next_id
            next_id += 1
    save_id_map(id_map)

    # 字段顺序固定，便于人工 review 与 diff。
    # 简介与章节目录（desc / chs）不在这里：它们合计占三成多，而只有详情页要用，
    # 单独生成 data-detail.js，别让首页为它们等上几秒。
    order = ['id', 'title', 'author', 'cover', 'tags', 'region', 'audience', 'rating',
             'status', 'chapter', 'chapterNo', 'total', 'heat', 'updated',
             'hasChs', 'pending', 'readUrl', 'detailUrl', 'srcId']
    clean = [{k: x.get(k) for k in order} for x in items]

    body = json.dumps(clean, ensure_ascii=False, indent=1)
    head = ('/* 漫画索引：由 tools/build_data.py 从 data/guazi_comics.json 生成，'
            '请勿手工编辑。\n'
            '   每条包含：作者 / 题材 / 地区-受众 / 评分 / 最新章节 / 热度 / 原站地址。\n'
            '   简介与章节目录在 data-detail.js（仅详情页加载）。\n'
            '   共计 %d 部作品。 */\n' % len(clean))
    js = head + 'window.COMICS = ' + body + ';\n'
    _atomic_write(OUT, js)

    # 页脚统计：不加载 data.js 的页面靠这个显示作品数
    latest = ''
    for x in items:
        upd = str(x.get('updated') or '')[:10]
        if upd > latest:
            latest = upd
    meta = {'total': len(clean), 'updated': latest}
    _atomic_write(
        OUT_META,
        '/* 站点统计：由 tools/build_data.py 生成，供不加载 data.js 的页面（资料/登录）显示页脚数字。 */\n'
        'window.YY_META = ' + json.dumps(meta, ensure_ascii=False) + ';\n'
    )

    # 详情包：按 id 索引，只装 desc 与 chs，空条目直接跳过
    detail = {}
    for x in items:
        entry = {}
        if x.get('desc'):
            entry['desc'] = x['desc']
        if x.get('chs'):
            entry['chs'] = x['chs']
        if entry:
            detail[str(x['id'])] = entry
    dbody = json.dumps(detail, ensure_ascii=False, separators=(',', ':'))
    dhead = ('/* 详情补充数据：简介 + 章节目录，由 tools/build_data.py 生成。\n'
             '   只有作品详情页会加载它，列表页不要引。 */\n')
    _atomic_write(OUT_DETAIL, dhead + 'window.COMIC_DETAIL = ' + dbody + ';\n')

    regions = {}
    for x in items:
        key = x['region'] or '未标注'
        regions[key] = regions.get(key, 0) + 1
    ready = sum(1 for x in items if x['hasChs'])
    print('作品 %d 部 · 可直接开读 %d 部 · 待补全 %d 部 · 平均 %d 话' % (
        len(items), ready, len(items) - ready,
        sum(x['total'] for x in items) / max(1, len(items))))
    print('地区分布：' + ' / '.join('%s %d' % (k, v) for k, v in
                                 sorted(regions.items(), key=lambda kv: -kv[1])))
    print('评分覆盖 %d 部，简介覆盖 %d 部' % (
        sum(1 for x in items if x['rating']), sum(1 for x in items if x['desc'])))
    print('输出 -> %s (%.0f KB) + %s (%.0f KB)' % (
        os.path.relpath(OUT, ROOT), os.path.getsize(OUT) / 1024,
        os.path.relpath(OUT_DETAIL, ROOT), os.path.getsize(OUT_DETAIL) / 1024))


if __name__ == '__main__':
    main()
