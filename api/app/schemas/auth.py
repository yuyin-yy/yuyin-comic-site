"""认证与资料模型：把 Node 版手写的正则与长度判断改成声明式校验。

字段命名注意：
  - 请求体里的 captchaId / captchaCode / oldPassword / newPassword 是前端
    已有的 camelCase 写法，这里用 alias 接住，避免前端为切换后端而改代码。
"""
from datetime import date
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

# 与 Node lib/validate.js 保持一致
USERNAME_PATTERN = r"^[\w\u4e00-\u9fa5]{2,20}$"
EMAIL_PATTERN = r"^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$"


class RegisterIn(BaseModel):
    username: str = Field(
        min_length=2,
        max_length=20,
        pattern=USERNAME_PATTERN,
        description="2-20 位中文、字母、数字或下划线",
        examples=["yuyin"],
    )
    email: str = Field(
        pattern=EMAIL_PATTERN,
        description="必填，全局唯一；只做基础格式校验，不发验证邮件",
        examples=["you@example.com"],
    )
    password: str = Field(
        min_length=6,
        max_length=64,
        description="6-64 位（bcrypt 只取前 72 字节）",
        examples=["abc123456"],
    )


class LoginIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    username: str = Field(
        min_length=1,
        description="用户名或邮箱，两者都唯一",
        examples=["yuyin"],
    )
    password: str = Field(min_length=1, examples=["abc123456"])
    captcha_id: str = Field(alias="captchaId", min_length=1, description="GET /api/captcha 返回的 id")
    captcha_code: str = Field(alias="captchaCode", min_length=1, description="图上看到的 4 位字符")


class ProfileIn(BaseModel):
    """只提交要改的字段；未出现的字段保持原样。"""

    model_config = ConfigDict(populate_by_name=True)

    username: Optional[str] = Field(
        default=None,
        pattern=USERNAME_PATTERN,
        description="2-20 位；改了会返回新 token",
    )
    bio: Optional[str] = Field(default=None, max_length=160, description="一句话简介")
    birthday: Optional[str] = Field(
        default=None,
        description="YYYY-MM-DD；传空字符串表示清除",
        examples=["1998-05-20"],
    )

    @field_validator("birthday")
    @classmethod
    def _check_birthday(cls, value: Optional[str]) -> Optional[str]:
        if value is None or value == "":
            return value
        try:
            parsed = date.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("生日不是有效日期") from exc
        # fromisoformat 已挡掉 02-31 这类假日期；这里再管范围
        if parsed.year < 1900 or parsed > date.today():
            raise ValueError("生日需在 1900 年之后且不能晚于今天")
        return value


class PasswordIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    old_password: str = Field(alias="oldPassword", min_length=1, description="当前密码")
    new_password: str = Field(alias="newPassword", min_length=6, max_length=64, description="新密码")


class UserOut(BaseModel):
    id: int
    username: str
    email: str = ""
    nickname: str = ""
    avatar: str = ""
    bio: str = ""
    birthday: str = ""
    admin: bool = False


class TokenOut(BaseModel):
    """登录成功的返回体，字段与 Node 版保持一致，前端无需改动。"""

    success: bool = True
    message: str = "登录成功"
    token: str
    user: UserOut
