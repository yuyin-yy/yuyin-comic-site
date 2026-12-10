"""① 认证接口：验证码 / 查重 / 注册 / 登录 / 当前用户。

与 Node 版（routes/auth.js）语义一致，可以互相替换：
  - 注册必填邮箱，用户名与邮箱分别判定、分别提示；
  - 登录支持「用户名 或 邮箱」，且必须带图形验证码；
  - /api/me 回库读完整资料，字段与 Node 一致。

差异：
  - 校验交给 Pydantic（不合法返回 422，Node 是 400，前端都读 message）；
  - 验证码存在本进程内存里，与 Node 的验证码互不相通。
"""
import re

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from ..core import captcha, moderation
from ..core.rate_limit import rate_limit
from ..core.security import create_token, current_user, verify_password
from ..schemas.auth import EMAIL_PATTERN, USERNAME_PATTERN, LoginIn, RegisterIn, TokenOut
from ..services import users

router = APIRouter(tags=["① 站点接口"])

_USERNAME_RE = re.compile(USERNAME_PATTERN)
_EMAIL_RE = re.compile(EMAIL_PATTERN)


@router.get(
    "/api/captcha",
    summary="取一张图形验证码",
    description="返回 id 与 SVG 的 data URI；5 分钟内有效，答过或过期即作废。登录时必须带回。",
    dependencies=[Depends(rate_limit("captcha", 60, 60))],
)
def get_captcha() -> dict:
    cid, code = captcha.make()
    return {
        "success": True,
        "id": cid,
        "image": captcha.svg_data_uri(code),
        "ttl": captcha.CAPTCHA_TTL,
    }


@router.get(
    "/api/check-username",
    summary="用户名是否可用",
    description="注册页失焦时调用。公开接口，限流 60 次/分，防止被当成批量枚举工具。",
    dependencies=[Depends(rate_limit("check-username", 60, 60))],
)
def check_username(username: str = "") -> dict:
    username = username.strip()
    if not _USERNAME_RE.match(username):
        return {
            "success": True,
            "available": False,
            "reason": "invalid",
            "message": "用户名需为 2-20 位中文、字母、数字或下划线",
        }
    try:
        taken = users.username_taken(username)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
    return {
        "success": True,
        "available": not taken,
        "reason": "taken" if taken else "ok",
        "message": "该用户名已被使用" if taken else "",
    }


@router.get(
    "/api/check-email",
    summary="邮箱是否已注册",
    dependencies=[Depends(rate_limit("check-email", 60, 60))],
)
def check_email(email: str = "") -> dict:
    email = email.strip().lower()
    if not _EMAIL_RE.match(email):
        return {
            "success": True,
            "available": False,
            "reason": "invalid",
            "message": "邮箱格式不正确",
        }
    try:
        taken = users.email_taken(email)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
    return {
        "success": True,
        "available": not taken,
        "reason": "taken" if taken else "ok",
        "message": "该邮箱已被注册" if taken else "",
    }


@router.post(
    "/api/register",
    summary="注册",
    description="用户名 2-20 位、邮箱必填、密码 6-64 位；密码以 bcrypt 存储。",
    dependencies=[Depends(rate_limit("register", 10, 60))],
)
def register(body: RegisterIn) -> dict:
    username = body.username.strip()
    email = body.email.strip().lower()

    # 格式过了再过词表：保留名与明显违规词不允许注册（与 Node 一致）
    name_check = moderation.check_username(username)
    if not name_check["ok"]:
        raise HTTPException(status_code=400, detail=name_check["message"])

    try:
        # 两个冲突分开报，否则用户不知道该改哪一个
        if users.username_taken(username):
            raise HTTPException(status_code=409, detail="该用户名已被注册")
        if users.email_taken(email):
            raise HTTPException(status_code=409, detail="该邮箱已被注册")
        user_id = users.create(username, email, body.password)
    except IntegrityError as exc:
        # 并发下唯一索引兜底
        text = str(getattr(exc, "orig", exc))
        if "email" in text:
            raise HTTPException(status_code=409, detail="该邮箱已被注册")
        raise HTTPException(status_code=409, detail="该用户名已被注册")
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    return {
        "success": True,
        "message": "注册成功",
        "user": {"id": user_id, "username": username},
    }


@router.post(
    "/api/login",
    response_model=TokenOut,
    summary="登录（用户名或邮箱 + 验证码）",
    description=(
        "先 GET /api/captcha 取题，再把 id 与图上字符一起提交。"
        "成功返回 JWT，前端放到 Authorization: Bearer 头里。"
    ),
    dependencies=[Depends(rate_limit("login", 10, 60))],
)
def login(body: LoginIn) -> TokenOut:
    # 先过验证码：拦掉脚本撞库，也避免把「账户是否存在」直接喂给机器
    if not captcha.verify(body.captcha_id, body.captcha_code):
        raise HTTPException(status_code=400, detail="验证码错误或已过期，请点击图片换一张")

    account = body.username.strip()
    try:
        row = users.get_by_account(account)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    # 与 Node 一致：区分「账户不存在 / 密码错误」，已有验证码与限流兜底
    if not row:
        raise HTTPException(status_code=401, detail="账户不存在")
    if not verify_password(body.password, row["password"]):
        raise HTTPException(status_code=401, detail="密码错误")

    users.touch_login(row["id"])
    row.pop("password", None)
    token = create_token(row["id"], row["username"])
    return TokenOut(token=token, user=row)


@router.get(
    "/api/me",
    summary="当前登录用户",
    description="回库读完整资料（昵称/邮箱/简介/生日/管理员标记），不是从 token 解出来的。",
)
def me(user: dict = Depends(current_user)) -> dict:
    try:
        profile = users.load_profile(int(user["id"]))
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
    if not profile:
        raise HTTPException(status_code=401, detail="账户不存在")
    return {"success": True, "user": profile}


@router.get("/api/protected", summary="受保护资源示例（兼容旧前端）")
def protected(user: dict = Depends(current_user)) -> dict:
    return {"success": True, "message": "您已成功访问受保护的资源", "user": user["username"]}
