"""① 认证接口：注册 / 登录 / 当前用户，对应 Node 版的 /api/register、/api/login、/api/me。

与 Node 版的差异只在实现方式：校验交给 Pydantic，错误交给统一处理器。
"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from ..core.rate_limit import rate_limit
from ..core.security import create_token, current_user, verify_password
from ..schemas.auth import LoginIn, RegisterIn, TokenOut
from ..services import users

router = APIRouter(tags=["① 站点接口"])


@router.post(
    "/api/register",
    summary="注册",
    description="用户名 2-20 位中文/字母/数字/下划线，密码 6-64 位；密码以 bcrypt 存储。",
    dependencies=[Depends(rate_limit("register", 10, 60))],
)
def register(body: RegisterIn) -> dict:
    try:
        if users.get_by_username(body.username):
            raise HTTPException(status_code=409, detail="该用户名已被注册")
        user_id = users.create(body.username, body.password)
    except IntegrityError:
        # 并发下唯一索引兜底
        raise HTTPException(status_code=409, detail="该用户名已被注册")
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    return {"success": True, "message": "注册成功", "user": {"id": user_id, "username": body.username}}


@router.post(
    "/api/login",
    response_model=TokenOut,
    summary="登录",
    description="成功返回 JWT（有效期见 JWT_EXPIRE_DAYS），前端存起来后放到 Authorization: Bearer 头里。",
    dependencies=[Depends(rate_limit("login", 10, 60))],
)
def login(body: LoginIn) -> TokenOut:
    try:
        row = users.get_by_username(body.username)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    # 统一文案，避免被用来枚举账号
    if not row or not verify_password(body.password, row["password"]):
        raise HTTPException(status_code=401, detail="用户名或密码错误")

    token = create_token(row["id"], row["username"])
    return TokenOut(token=token, user={"id": row["id"], "username": row["username"]})


@router.get(
    "/api/me",
    summary="当前登录用户",
    description="需要 Authorization: Bearer <token>；token 无效返回 401。",
)
def me(user: dict = Depends(current_user)) -> dict:
    return {"success": True, "user": {"id": user["id"], "username": user["username"]}}


@router.get("/api/protected", summary="受保护资源示例（兼容旧前端）")
def protected(user: dict = Depends(current_user)) -> dict:
    return {"success": True, "message": "您已成功访问受保护的资源", "user": user["username"]}
