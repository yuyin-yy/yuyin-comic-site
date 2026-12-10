"""内容审核：用户名与简介共用一套词表。

与 Node 的 `lib/moderation.js` **读同一份** `data/name-filter.json`：
两边各写一套数组，迟早会漂移。

设计取舍（与 JS 版一致）：
  - 只做明确的违规词，不做拼音/谐音模糊匹配 —— 误杀正常用户比漏放更糟；
  - 命中时不回显具体词，避免被用来试探词表边界；
  - 词表读不到时退回内置兜底（fail-secure），宁可多拦不漏；
  - 简介不查保留名（「客服」出现在简介里很正常），但额外拦网址与引流联系方式。
"""
import json
import re
import unicodedata
from typing import Dict, List, Optional

from .config import PROJECT_ROOT

FILTER_JSON = PROJECT_ROOT / "data" / "name-filter.json"

# 兜底词表：文件缺失或损坏时仍然生效（与 JS 的 FALLBACK 保持一致）
FALLBACK = {
    "deny": [
        "约炮", "一夜情", "裸聊", "成人片", "黄片", "做爱", "av女", "嫖娼", "卖淫", "援交",
        "傻逼", "煞笔", "操你", "草泥马", "你妈死", "死全家", "脑残", "贱人",
        "代开发票", "办证", "刷单", "博彩", "赌球", "时时彩", "加微信领", "免费领彩金",
        "卖号", "枪支", "毒品", "冰毒", "迷药",
        "法轮功", "台独", "藏独", "疆独", "反共",
    ],
    "reserved": [
        "admin", "administrator", "root", "system", "sysadmin", "support",
        "official", "moderator", "mod", "owner",
        "管理员", "管理員", "官方", "客服", "站长", "站長", "系统", "系統", "版主",
    ],
    "link_patterns": [
        "http://", "https://", "www.", "加微信", "加QQ", "vx：", "vx:", "威信", "薇信",
    ],
}

_ZERO_WIDTH = re.compile(r"[\u200b-\u200f\u2028-\u202f\u2060\ufeff]")
_SEPARATORS = re.compile(r"[\s_\-·.•|\\/]+")

_cache: Optional[Dict[str, List[str]]] = None


def _normalize(text: str) -> str:
    """全角转半角、小写、去零宽与分隔符（用于违规词比对）"""
    s = unicodedata.normalize("NFKC", str(text or "")).lower()
    s = _ZERO_WIDTH.sub("", s)
    return _SEPARATORS.sub("", s)


def _light_normalize(text: str) -> str:
    """只做全角转半角与去零宽：保留符号，否则 www. 与 http:// 会被抹掉"""
    s = unicodedata.normalize("NFKC", str(text or "")).lower()
    return _ZERO_WIDTH.sub("", s)


def load_words() -> Dict[str, List[str]]:
    """读词表并缓存；文件不可用时用兜底。"""
    global _cache
    if _cache is not None:
        return _cache

    data = None
    try:
        data = json.loads(FILTER_JSON.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = None

    def pick(key: str) -> List[str]:
        value = data.get(key) if isinstance(data, dict) else None
        return value if isinstance(value, list) and value else FALLBACK[key]

    _cache = {
        # 词表本身也归一化：写词的人可能随手加了分隔符或大写
        "deny": [_normalize(x) for x in pick("deny") if _normalize(x)],
        "reserved": [_normalize(x) for x in pick("reserved") if _normalize(x)],
        "links": [_light_normalize(x) for x in pick("link_patterns") if _light_normalize(x)],
    }
    return _cache


def reload() -> None:
    """改词后热更新：下次检查重新读文件。"""
    global _cache
    _cache = None


def check_username(name: str) -> Dict[str, object]:
    """检查用户名。返回 {ok, message?}。"""
    raw = str(name or "").strip()
    if not raw:
        return {"ok": False, "message": "请输入用户名"}

    norm = _normalize(raw)
    if not norm:
        return {"ok": False, "message": "用户名不能只由符号组成"}

    w = load_words()
    if norm in w["reserved"]:
        return {"ok": False, "message": "这个名字属于站点保留名，请换一个"}

    for word in w["deny"]:
        if word and word in norm:
            return {"ok": False, "message": "用户名包含不适宜的词语，请换一个"}

    return {"ok": True}


def check_text(text: str, allow_links: bool = False) -> Dict[str, object]:
    """检查自由文本（简介）。空文本视为合法。

    不查保留名 —— 「客服」写在简介里是正常的；
    但额外拦网址与引流联系方式，简介是最容易变成广告位的地方。
    """
    raw = str(text or "").strip()
    if not raw:
        return {"ok": True}

    w = load_words()
    norm = _normalize(raw)
    for word in w["deny"]:
        if word and word in norm:
            return {"ok": False, "message": "内容包含不适宜的词语，请修改"}

    if not allow_links:
        light = _light_normalize(raw)
        for pat in w["links"]:
            if pat and pat in light:
                return {"ok": False, "message": "简介不能包含网址或引流联系方式"}

    return {"ok": True}
