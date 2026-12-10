"""① 个人资料：改用户名/简介/生日、改密码、邮箱换绑（占位）。

与 Node 的 routes/profile.js 对应（**头像上传除外**）：
  头像涉及 multipart 文件与静态目录，目前只在 Node 侧实现
  （POST /api/profile/avatar + /avatars/* 托管）。
  前台仍走 Node，所以不影响使用；若将来把前台切到 Python，需要补这一块。

  - 只提交要改的字段，没出现的保持原样；
  - 改用户名会重签 token（旧 token 里是旧名字）；
  - 邮箱换绑返回 403 —— 需要「证明新邮箱是你的」，没有邮件服务前不开放。
"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from ..core.rate_limit import rate_limit
from ..core.security import create_token, current_user, verify_password
from ..schemas.auth import PasswordIn, ProfileIn
from ..services import users

router = APIRouter(tags=["① 站点接口"])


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
        try:
            if users.username_taken(username, exclude_id=uid):
                raise HTTPException(status_code=409, detail="该用户名已被使用")
        except SQLAlchemyError:
            raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
        fields["username"] = username

    if "bio" in body.model_fields_set:
        fields["bio"] = (body.bio or "").strip() or None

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
