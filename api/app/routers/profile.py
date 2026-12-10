"""① 个人资料：改用户名/简介/生日、改密码、邮箱换绑（占位）。

与 Node 的 routes/profile.js 对应（**头像上传除外**）：
  头像涉及 multipart 文件与静态目录，目前只在 Node 侧实现
  （POST /api/profile/avatar + /avatars/* 托管）。
  前台仍走 Node，所以不影响使用；若将来把前台切到 Python，需要补这一块。

  - 只提交要改的字段，没出现的保持原样；
  - 改用户名会重签 token（旧 token 里是旧名字）；
  - 邮箱换绑返回 403 —— 需要「证明新邮箱是你的」，没有邮件服务前不开放。
"""
import re
import secrets

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from ..core import image, moderation
from ..core.config import PROJECT_ROOT
from ..core.rate_limit import rate_limit
from ..core.security import create_token, current_user, verify_password
from ..schemas.auth import PasswordIn, ProfileIn
from ..services import users

router = APIRouter(tags=["① 站点接口"])

# 与 Node 共用同一个目录：前台切换后端时，已上传的头像不会失效。
# 静态托管由 Node 的 /avatars/* 提供（FastAPI 只负责写文件）。
AVATAR_DIR = PROJECT_ROOT / "storage" / "avatars"
AVATAR_MAX_BYTES = 2 * 1024 * 1024
_AVATAR_NAME_RE = re.compile(r"^/avatars/([A-Za-z0-9._-]{6,80})$")


@router.post(
    "/api/profile",
    summary="修改个人资料",
    description="支持 username / bio / birthday；改用户名成功时额外返回新 token。",
    dependencies=[Depends(rate_limit("profile", 30, 60))],
)
def update_profile(body: ProfileIn, user: dict = Depends(current_user)) -> dict:
    uid = int(user["id"])
    fields: dict = {}

    # model_fields_set 才是「请求里真的出现了这个键」，
    # 与 Node 的 hasOwnProperty 语义一致；不能用 `is not None` 判断。
    if "username" in body.model_fields_set and body.username is not None:
        username = body.username.strip()
        name_check = moderation.check_username(username)
        if not name_check["ok"]:
            raise HTTPException(status_code=400, detail=name_check["message"])
        try:
            if users.username_taken(username, exclude_id=uid):
                raise HTTPException(status_code=409, detail="该用户名已被使用")
        except SQLAlchemyError:
            raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
        fields["username"] = username

    if "bio" in body.model_fields_set:
        bio = (body.bio or "").strip()
        # 简介是唯一可自由填写的公开展示文本：词表与引流链接都要过一遍
        text_check = moderation.check_text(bio)
        if not text_check["ok"]:
            raise HTTPException(status_code=400, detail=text_check["message"])
        fields["bio"] = bio or None

    if "birthday" in body.model_fields_set:
        # 空字符串 → None → 写 NULL（DATE 列不接受空串）
        fields["birthday"] = body.birthday or None

    if not fields:
        raise HTTPException(status_code=400, detail="没有要修改的内容")

    try:
        users.update_profile(uid, fields)
    except IntegrityError:
        raise HTTPException(status_code=409, detail="该用户名已被使用")
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    profile = users.load_profile(uid)
    if not profile:
        raise HTTPException(status_code=401, detail="账户不存在")

    token = create_token(profile["id"], profile["username"]) if "username" in fields else None
    return {"success": True, "user": profile, "token": token}


@router.post(
    "/api/profile/avatar",
    summary="上传头像",
    description="multipart 单文件字段 avatar；只收 JPEG/PNG/WebP，≤2MB，边长 64~4096。",
    dependencies=[Depends(rate_limit("avatar", 15, 60))],
)
def upload_avatar(
    avatar: UploadFile = File(..., description="图片文件"),
    user: dict = Depends(current_user),
) -> dict:
    uid = int(user["id"])

    # 能拿到 size 就先看，省掉读 2MB 内存
    if getattr(avatar, "size", None) and avatar.size > AVATAR_MAX_BYTES:
        raise HTTPException(status_code=413, detail="图片不能超过 2MB")

    data = avatar.file.read(AVATAR_MAX_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="没有收到图片文件")
    if len(data) > AVATAR_MAX_BYTES:
        raise HTTPException(status_code=413, detail="图片不能超过 2MB")

    meta = image.inspect(data)
    if not meta["ok"]:
        raise HTTPException(status_code=400, detail=meta["message"])

    # 前缀用户 id 便于排查，随机后缀防止猜地址
    name = "u%d-%s%s" % (uid, secrets.token_hex(8), meta["ext"])
    target = AVATAR_DIR / name

    try:
        before = users.load_profile(uid)
        if not before:
            raise HTTPException(status_code=401, detail="账户不存在")

        AVATAR_DIR.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

        try:
            users.update_avatar(uid, "/avatars/" + name)
        except SQLAlchemyError:
            # 写库失败就把刚写的文件删掉，别留孤儿
            target.unlink(missing_ok=True)
            raise
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    # 旧头像只删本目录内的文件（默认头像、外部地址都不动）
    old = _AVATAR_NAME_RE.match(before.get("avatar") or "")
    if old and old.group(1) != name:
        try:
            (AVATAR_DIR / old.group(1)).unlink()
        except OSError:
            pass

    return {"success": True, "message": "头像已更新", "user": users.load_profile(uid)}


@router.post(
    "/api/profile/password",
    summary="修改密码",
    description="验当前密码后更新 bcrypt 哈希；不需要邮件验证码。",
    dependencies=[Depends(rate_limit("pwd-change", 10, 60))],
)
def change_password(body: PasswordIn, user: dict = Depends(current_user)) -> dict:
    if body.old_password == body.new_password:
        raise HTTPException(status_code=400, detail="新密码不能与当前密码相同")

    uid = int(user["id"])
    try:
        hashed = users.get_password(uid)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
    if not hashed:
        raise HTTPException(status_code=401, detail="账户不存在")
    if not verify_password(body.old_password, hashed):
        raise HTTPException(status_code=400, detail="当前密码不正确")

    try:
        users.update_password(uid, body.new_password)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    return {"success": True, "message": "密码已修改，请重新登录"}


@router.post(
    "/api/profile/email",
    summary="更换邮箱（未开放）",
    description="换绑需要验证新邮箱的所有权，没有邮件服务前一律返回 403。",
)
def change_email(_user: dict = Depends(current_user)) -> dict:
    raise HTTPException(status_code=403, detail="邮箱换绑功能尚未开放")
