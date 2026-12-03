"""图形验证码：进程内存储，5 分钟过期，一次性消费。

与 Node 版的关系：
  - 两套验证码**互不相通**，各自存在自己的进程内存里；
  - 前端从哪个服务取图，就必须把答案交回同一个服务；
  - 都只挡「不带浏览器直接 POST」的最简脚本，不是安全防线。

不落库的原因：验证码是短命数据，写库既慢又要清理，单进程内存足够。
"""
import base64
import secrets
import threading
import time
from typing import Dict, Optional, Tuple

CAPTCHA_TTL = 300
_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # 去掉 I/O/0/1，减少看错
_PALETTE = ("#2b303b", "#8a4b2f", "#2f5d8a", "#5b3f8a")

_store: Dict[str, Tuple[str, float]] = {}
_lock = threading.Lock()


def _cleanup(now: float) -> None:
    expired = [k for k, (_, exp) in _store.items() if exp <= now]
    for key in expired:
        _store.pop(key, None)
    if len(_store) > 5000:      # 兜底，防被刷爆内存
        _store.clear()


def make() -> Tuple[str, str]:
    """生成一道题，返回 (id, code)。"""
    code = "".join(secrets.choice(_CHARS) for _ in range(4))
    cid = secrets.token_hex(12)
    now = time.time()
    with _lock:
        _cleanup(now)
        _store[cid] = (code, now + CAPTCHA_TTL)
    return cid, code


def svg_data_uri(code: str) -> str:
    """把验证码画成 SVG 的 data URI，前端可直接塞进 <img src>。"""
    w, h = 120, 44
    font = "Georgia,'Times New Roman',serif"
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">',
        f'<rect width="100%" height="100%" rx="10" fill="#f2efe8"/>',
    ]
    for _ in range(14):
        parts.append(
            f'<circle cx="{secrets.randbelow(w)}" cy="{secrets.randbelow(h)}" r="1"'
            ' fill="rgba(120,124,136,.3)"/>'
        )
    for _ in range(3):
        parts.append(
            f'<path d="M{secrets.randbelow(w)} {secrets.randbelow(h)}'
            f' L{secrets.randbelow(w)} {secrets.randbelow(h)}"'
            ' stroke="rgba(120,124,136,.38)" stroke-width="1"/>'
        )
    for i, ch in enumerate(code):
        x = 17 + i * 26 + (secrets.randbelow(5) - 2)
        y = 30 + (secrets.randbelow(5) - 2)
        rot = round(secrets.randbelow(23) - 11, 1)
        color = _PALETTE[i % len(_PALETTE)]
        parts.append(
            f'<text x="{x}" y="{y}" fill="{color}" font-family="{font}"'
            f' font-size="25" font-weight="700"'
            f' transform="rotate({rot} {x} {y})">{ch}</text>'
        )
    parts.append("</svg>")
    raw = "".join(parts)
    return "data:image/svg+xml;base64," + base64.b64encode(raw.encode("utf-8")).decode("ascii")


def verify(cid: str, code: str) -> bool:
    """校验并立刻作废（防止同一张图重放）；不区分「过期」与「错误」。"""
    if not cid or not code:
        return False
    now = time.time()
    with _lock:
        rec: Optional[Tuple[str, float]] = _store.pop(str(cid), None)
    if not rec:
        return False
    expected, exp = rec
    return exp > now and expected == str(code).strip().upper()
