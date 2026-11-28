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


def sync(user_id: int, add: Sequence[str], remove: Sequence[str]) -> List[str]:
    """先增后删；INSERT IGNORE 保证幂等，随后返回全量清单。"""
    add_ids, rm_ids = clean_ids(add), clean_ids(remove)

    with tx() as c:
        if add_ids:
            c.execute(
                text("INSERT IGNORE INTO favorites (user_id, comic_id) VALUES (:uid, :cid)"),
                [{"uid": user_id, "cid": cid} for cid in add_ids],
            )
        if rm_ids:
            c.execute(
                text("DELETE FROM favorites WHERE user_id = :uid AND comic_id IN :ids").bindparams(
                    bindparam("ids", expanding=True)
                ),
                {"uid": user_id, "ids": rm_ids},
            )

    return list_favs(user_id)
