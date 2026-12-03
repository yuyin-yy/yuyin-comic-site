"""鉴权：bcrypt 密码哈希 + PyJWT 令牌，与 Node 版完全兼容。

兼容性要点：
  - Node 的 bcryptjs 生成的 `$2a$10$...` 哈希，Python bcrypt 可直接校验；
  - 只要 JWT_SECRET 与算法（HS256）相同，两边签发的 token 可互相验证。
"""
from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import jwt
from fastapi import Depends, Header, HTTPException
from sqlalchemy import text

from .config import settings
from .db import conn

ALGO = "HS256"


def hash_password(raw: str) -> str:
    """生成 bcrypt 哈希（cost=10，与 Node 版一致）。"""
    return bcrypt.hashpw(raw.encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")


def verify_password(raw: str, hashed: str) -> bool:
    """校验密码。注意 bcrypt 只取前 72 字节，超长密码需在模型层限制长度。"""
    try:
        return bcrypt.checkpw(raw.encode("utf-8"), hashed.encode("utf-8"))
    except (ValueError, TypeError):
        return False


def create_token(user_id: int, username: str) -> str:
    """签发 JWT，载荷结构与 Node 版一致：{id, username, exp}。"""
    payload = {
        "id": user_id,
        "username": username,
        "exp": datetime.now(timezone.utc) + timedelta(days=settings.jwt_expire_days),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=ALGO)


def decode_token(token: str) -> dict:
    """校验并解析 token；失败时抛 jwt 异常，由调用方转换。"""
    return jwt.decode(token, settings.jwt_secret, algorithms=[ALGO])


def optional_user(authorization: str = Header(default="")) -> Optional[dict]:
    """可选登录：没有 token 或 token 无效都返回 None，不抛错。"""
    if not authorization.startswith("Bearer "):
        return None
    try:
        return decode_token(authorization[7:])
    except jwt.PyJWTError:
        return None


def current_user(payload: dict = Depends(optional_user)) -> dict:
    """必须登录：对应 Node 版 auth 中间件。"""
    if not payload:
        raise HTTPException(status_code=401, detail="缺少登录凭证或登录已失效")
    return payload


def admin_guard(payload: dict = Depends(optional_user)) -> Optional[dict]:
    """管理类接口的守卫：REQUIRE_ADMIN=true 时强制登录，本地学习默认放行。"""
    if settings.require_admin and not payload:
        raise HTTPException(status_code=401, detail="需要登录后才能操作")
    return payload


def require_admin(payload: dict = Depends(current_user)) -> dict:
    """真正的管理员判定：回库查 users.is_admin，与 Node 的 adminOnly 一致。

    为什么不把 is_admin 写进 token：撤权之后旧 token 仍能通过验签，
    最长要到过期才失效 —— 那是一个真实的安全缺口，宁可每次多查一次库。
    """
    try:
        with conn() as c:
            row = c.execute(
                text("SELECT is_admin FROM users WHERE id = :id LIMIT 1"),
                {"id": int(payload["id"])},
            ).first()
    except Exception:  # noqa: BLE001
        row = None
    if row and int(row[0]) == 1:
        return payload
    raise HTTPException(status_code=403, detail="没有管理权限")
