"""图片头解析：只认字节，不信文件名与 Content-Type。

与 Node 侧的 `lib/imageMeta.js` 保持同一套判断逻辑与提示文案，
这样无论前台走哪套后端，用户看到的拒绝理由都一致。

只放行 JPEG / PNG / WebP：
  - SVG 允许内嵌 <script>，被当图片直出就是 XSS；
  - GIF 动图对头像没有意义，还会让体积与解码开销失控。
"""
import struct
from typing import Optional, Tuple

MIN_SIDE = 64
MAX_SIDE = 4096
_EXT = {"jpeg": ".jpg", "png": ".png", "webp": ".webp"}
_LABEL = {"jpeg": "JPG", "png": "PNG", "webp": "WebP"}


def sniff(buf: bytes) -> Optional[str]:
    """通过前 12 字节判断真实格式；不认识返回 None。"""
    if not buf or len(buf) < 16:
        return None
    if buf[0:3] == b"\xff\xd8\xff":
        return "jpeg"
    if buf[0:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if buf[0:4] == b"RIFF" and buf[8:12] == b"WEBP":
        return "webp"
    return None


def _png_size(buf: bytes) -> Optional[Tuple[int, int]]:
    """IHDR 紧跟 8 字节签名 + 4 字节长度 + 4 字节类型，宽高在 16..24。"""
    if len(buf) < 24:
        return None
    w, h = struct.unpack(">II", buf[16:24])
    return int(w), int(h)


def _jpeg_size(buf: bytes) -> Optional[Tuple[int, int]]:
    """逐段扫到 SOF0/SOF1/SOF2（C0-CF，排除 C4/C8/CC），高在前、宽在后。"""
    i, n = 2, len(buf)
    while i + 9 < n:
        if buf[i] != 0xFF:
            i += 1
            continue
        marker = buf[i + 1]
        if marker in (0xD8, 0xD9):
            i += 2
            continue
        if marker == 0xDA:          # 进入压缩数据，后面没有尺寸段
            break
        length = struct.unpack(">H", buf[i + 2:i + 4])[0]
        if length < 2:
            break
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            h, w = struct.unpack(">HH", buf[i + 5:i + 9])
            return int(w), int(h)
        i += 2 + length
    return None


def _webp_size(buf: bytes) -> Optional[Tuple[int, int]]:
    """WebP 有三种帧：VP8（有损）/ VP8L（无损）/ VP8X（扩展）。"""
    if len(buf) < 30:
        return None
    fourcc = buf[12:16]
    if fourcc == b"VP8 ":
        w = struct.unpack("<H", buf[26:28])[0] & 0x3FFF
        h = struct.unpack("<H", buf[28:30])[0] & 0x3FFF
        return w, h
    if fourcc == b"VP8L":
        bits = struct.unpack("<I", buf[21:25])[0]
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if fourcc == b"VP8X":
        w = int.from_bytes(buf[24:27], "little") + 1
        h = int.from_bytes(buf[27:30], "little") + 1
        return w, h
    return None


def inspect(buf: bytes, min_side: int = MIN_SIDE, max_side: int = MAX_SIDE) -> dict:
    """检查一段字节是不是合格的头像图。返回 {ok, kind, ext, width, height, message}。"""
    kind = sniff(buf)
    if not kind:
        return {"ok": False, "message": "只支持 JPG、PNG、WebP 三种图片格式"}

    parser = {"png": _png_size, "jpeg": _jpeg_size, "webp": _webp_size}[kind]
    try:
        size = parser(buf)
    except (struct.error, IndexError):
        size = None

    if not size or not size[0] or not size[1]:
        return {"ok": False, "message": "图片已损坏或无法解析，请换一张"}

    width, height = size
    if width < min_side or height < min_side:
        return {"ok": False, "message": "图片太小，请选择至少 %d×%d 的图片" % (min_side, min_side)}
    if width > max_side or height > max_side:
        return {"ok": False, "message": "图片太大，最长边请控制在 %d 像素以内" % max_side}

    return {
        "ok": True,
        "kind": kind,
        "label": _LABEL[kind],
        "ext": _EXT[kind],
        "width": width,
        "height": height,
    }
