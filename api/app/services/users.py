"""用户相关数据访问。SQL 全部参数化，禁止用 f-string 拼接。"""
from typing import Optional

from sqlalchemy import text

from ..core.db import conn, tx
from ..core.security import hash_password


def get_by_username(username: str) -> Optional[dict]:
    """返回 {id, username, password} 或 None。"""
    with conn() as c:
        row = c.execute(
            text("SELECT id, username, password FROM users WHERE username = :u LIMIT 1"),
            {"u": username},
        ).first()
    return dict(row._mapping) if row else None


def create(username: str, raw_password: str) -> int:
    """创建用户，返回自增 id。用户名重复会抛 IntegrityError，由路由层转 409。"""
    hashed = hash_password(raw_password)
    with tx() as c:
        result = c.execute(
            text("INSERT INTO users (username, password) VALUES (:u, :p)"),
            {"u": username, "p": hashed},
        )
        return int(result.lastrowid)
