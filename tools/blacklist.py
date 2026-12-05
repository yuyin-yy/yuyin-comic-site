# -*- coding: utf-8 -*-
"""抓取黑名单：封面永久缺失的作品不再抓取、不再展示。

为什么需要：
  源站图床上少数作品的封面是 404，封面本地化每轮都失败；
  每天重复抓这些详情页（每部约 3 秒，还增加被风控的概率），没有任何收益。

**只拉黑「确定的永久缺失」**：
  - HTTP 404 / 410：源站确实没有这张图 → 拉黑
  - 超时、连接失败、403、5xx：属于临时问题 → 不拉黑，下次还会重试

存储：data/blacklist.json
{
  "items": {
    "38818": {"title": "对你爱不释口", "reason": "封面 HTTP 404", "at": "2026-12-05 04:37"}
  }
}

解除：删掉对应条目（或 `python tools/purge_blocked.py --unblock 38818`），
下次更新会重新抓取。
"""
import io
import json
import os
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLACKLIST_JSON = os.path.join(ROOT, 'data', 'blacklist.json')

_lock = threading.Lock()


def _empty():
    return {'items': {}}


def load():
    """读黑名单；文件不存在或损坏都当作空表。"""
    if not os.path.exists(BLACKLIST_JSON):
        return _empty()
    try:
        data = json.load(io.open(BLACKLIST_JSON, encoding='utf-8'))
    except Exception:  # noqa: BLE001
        return _empty()
    if not isinstance(data, dict) or not isinstance(data.get('items'), dict):
        return _empty()
    return data


def save(data):
    """原子写入：先写临时文件再替换，避免中途异常留下半截 JSON。"""
    os.makedirs(os.path.dirname(BLACKLIST_JSON), exist_ok=True)
    tmp = BLACKLIST_JSON + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, BLACKLIST_JSON)


def ids():
    """黑名单里的 srcId 集合（int）。"""
    data = load()
    out = set()
    for key in data['items']:
        try:
            out.add(int(key))
        except (TypeError, ValueError):
            continue
    return out


def is_blocked(src_id):
    try:
        return str(int(src_id)) in load()['items']
    except (TypeError, ValueError):
        return False


def block(src_id, title='', reason=''):
    """加入黑名单；已存在返回 False，新增返回 True。

    并发安全：封面本地化是 4 线程下载，多个 404 可能同时进来。
    """
    try:
        key = str(int(src_id))
    except (TypeError, ValueError):
        return False

    with _lock:
        data = load()
        if key in data['items']:
            return False
        data['items'][key] = {
            'title': title or '',
            'reason': reason or '',
            'at': time.strftime('%Y-%m-%d %H:%M'),
        }
        save(data)
        return True


def unblock(src_id):
    """移出黑名单；存在返回 True。"""
    try:
        key = str(int(src_id))
    except (TypeError, ValueError):
        return False

    with _lock:
        data = load()
        if key not in data['items']:
            return False
        data['items'].pop(key, None)
        save(data)
        return True
