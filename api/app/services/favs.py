"""追漫清单数据访问：与线上 favorites 表结构一致。"""
import re
from typing import List, Sequence

from sqlalchemy import bindparam, text

from ..core.db import conn, tx

# 单次同步上限，与 Node 版一致
ID_LIMIT = 2000
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")


def clean_ids(ids: Sequence[str]) -> List[str]:
    """白名单校验 + 去重 + 截断，避免脏数据和超长请求。"""
    seen, out = set(), []
    for raw in ids or []:
        value = str(raw).strip()
        if _ID_RE.match(value) and value not in seen:
            seen.add(value)
            out.append(value)
        if len(out) >= ID_LIMIT:
            break
    return out


def list_favs(user_id: int) -> List[str]:
    with conn() as c:
        rows = c.execute(
            text("SELECT comic_id FROM favorites WHERE user_id = :uid ORDER BY created_at DESC, comic_id DESC"),
            {"uid": user_id},
        )
        return [r[0] for r in rows]


def _existing(c, user_id: int, ids: Sequence[str]) -> set:
    """这批 id 里哪些已经在收藏表中。"""
    if not ids:
        return set()
    rows = c.execute(
        text(
            "SELECT comic_id FROM favorites WHERE user_id = :uid AND comic_id IN :ids"
        ).bindparams(bindparam("ids", expanding=True)),
        {"uid": user_id, "ids": list(ids)},
    )
    return {r[0] for r in rows}


def sync(user_id: int, add: Sequence[str], remove: Sequence[str]) -> List[str]:
    """先增后删；INSERT IGNORE 保证幂等，随后返回全量清单。

    同时写 fav_events 流水，但**只记真正发生的变化**：
    重复收藏、重复取消都不产生事件，否则统计会被调用次数刷高。
    这与 Node 版的行为一致（后台「近 7 天新增/取消」读的就是这张表）。
    """
    add_ids, rm_ids = clean_ids(add), clean_ids(remove)

    with tx() as c:
        added: List[str] = []
        if add_ids:
            existing = _existing(c, user_id, add_ids)
            added = [cid for cid in add_ids if cid not in existing]
            if added:
                c.execute(
                    text("INSERT IGNORE INTO favorites (user_id, comic_id) VALUES (:uid, :cid)"),
                    [{"uid": user_id, "cid": cid} for cid in added],
                )

        removed: List[str] = []
        if rm_ids:
            existing = _existing(c, user_id, rm_ids)
            removed = [cid for cid in rm_ids if cid in existing]
            if removed:
                c.execute(
                    text("DELETE FROM favorites WHERE user_id = :uid AND comic_id IN :ids").bindparams(
                        bindparam("ids", expanding=True)
                    ),
                    {"uid": user_id, "ids": removed},
                )

        events = [{"uid": user_id, "cid": cid, "act": "add"} for cid in added]
        events += [{"uid": user_id, "cid": cid, "act": "remove"} for cid in removed]
        if events:
            c.execute(
                text(
                    "INSERT INTO fav_events (user_id, comic_id, action)"
                    " VALUES (:uid, :cid, :act)"
                ),
                events,
            )

    return list_favs(user_id)
