"""用户相关数据访问。SQL 全部参数化，禁止用 f-string 拼接值。

与 Node 对齐的几点：
  - id 走 id_seq 单调递增，取「最大值 +1」删号后会复用被删的号；
  - 生日用 DATE_FORMAT 取字符串，避免 DATE 被驱动转成 datetime 后少一天；
  - 资料字段固定为 id/username/email/nickname/avatar/bio/birthday/admin。
"""
from typing import Dict, Optional

from sqlalchemy import text

from ..core.db import conn, tx
from ..core.security import hash_password

_PROFILE_SQL = (
    'SELECT id, username, email, nickname, avatar, bio,'
    " DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday, is_admin"
    ' FROM users'
)

# 允许通过 update_profile 修改的列；白名单之外的键直接报错，
# 因为 SET 子句是拼字符串的，必须挡住外部传入的列名。
_WRITABLE = {"username", "bio", "birthday"}


def _to_profile(row) -> dict:
    m = row._mapping
    return {
        "id": int(m["id"]),
        "username": m["username"],
        "email": m["email"] or "",
        # 昵称字段已废弃，仍留回落逻辑，老数据不会显示空白
        "nickname": m["nickname"] or m["username"],
        "avatar": m["avatar"] or "",
        "bio": m["bio"] or "",
        "birthday": m["birthday"] or "",
        "admin": bool(m["is_admin"]),
    }


def load_profile(user_id: int) -> Optional[dict]:
    with conn() as c:
        row = c.execute(
            text(_PROFILE_SQL + " WHERE id = :id LIMIT 1"), {"id": user_id}
        ).first()
    return _to_profile(row) if row else None


def get_by_account(account: str) -> Optional[dict]:
    """登录用：用户名或邮箱都唯一，用同一条 SQL 匹配。返回含密码哈希的字典。"""
    with conn() as c:
        row = c.execute(
            text(
                _PROFILE_SQL.replace(" FROM users", ", password FROM users")
                + " WHERE username = :a OR email = :e LIMIT 1"
            ),
            {"a": account, "e": account.lower()},
        ).first()
    if not row:
        return None
    data = _to_profile(row)
    data["password"] = row._mapping["password"]
    return data


def get_password(user_id: int) -> Optional[str]:
    with conn() as c:
        row = c.execute(
            text("SELECT password FROM users WHERE id = :id LIMIT 1"), {"id": user_id}
        ).first()
    return row[0] if row else None


def username_taken(username: str, exclude_id: int = 0) -> bool:
    with conn() as c:
        row = c.execute(
            text("SELECT id FROM users WHERE username = :u AND id <> :id LIMIT 1"),
            {"u": username, "id": exclude_id},
        ).first()
    return row is not None


def email_taken(email: str) -> bool:
    with conn() as c:
        row = c.execute(
            text("SELECT id FROM users WHERE email = :e LIMIT 1"), {"e": email}
        ).first()
    return row is not None


def _next_user_id(c) -> int:
    """在事务里自增 id_seq 并取值。UPDATE ... +1 是行级原子操作。"""
    c.execute(text("UPDATE id_seq SET val = val + 1 WHERE name = 'user'"))
    row = c.execute(text("SELECT val FROM id_seq WHERE name = 'user'")).first()
    if not row:
        raise RuntimeError("id_seq 缺少 user 序列，请先执行 deploy/users.sql")
    return int(row[0])


def create(username: str, email: str, raw_password: str, is_admin: int = 0) -> int:
    """创建用户，返回新 id。用户名/邮箱冲突会抛 IntegrityError，由路由转 409。"""
    hashed = hash_password(raw_password)
    with tx() as c:
        uid = _next_user_id(c)
        c.execute(
            text(
                "INSERT INTO users (id, username, email, nickname, password, is_admin)"
                " VALUES (:id, :u, :e, :n, :p, :a)"
            ),
            {
                "id": uid,
                "u": username,
                "e": email or None,
                "n": username,      # 昵称默认取用户名（字段已废弃，仅兼容老逻辑）
                "p": hashed,
                "a": is_admin,
            },
        )
    return uid


def update_profile(user_id: int, fields: Dict[str, Optional[str]]) -> None:
    """按白名单更新资料。birthday 传 None 表示清除（写 NULL）。"""
    if not fields:
        return
    unknown = set(fields) - _WRITABLE
    if unknown:
        raise ValueError("不允许修改字段：" + ",".join(sorted(unknown)))

    sets, params = [], {"id": user_id}
    for key, value in fields.items():
        sets.append(f"{key} = :{key}")
        params[key] = value
    with tx() as c:
        c.execute(
            text("UPDATE users SET " + ", ".join(sets) + " WHERE id = :id"), params
        )


def update_password(user_id: int, raw_password: str) -> None:
    hashed = hash_password(raw_password)
    with tx() as c:
        c.execute(
            text("UPDATE users SET password = :p WHERE id = :id"),
            {"p": hashed, "id": user_id},
        )


def touch_login(user_id: int) -> None:
    """记录最后登录时间；失败不影响登录本身。"""
    try:
        with tx() as c:
            c.execute(text("UPDATE users SET last_login = NOW() WHERE id = :id"), {"id": user_id})
    except Exception:  # noqa: BLE001
        pass
