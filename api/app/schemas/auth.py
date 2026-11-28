"""认证相关模型：把 Node 版手写的正则与长度判断改成声明式校验。"""
from pydantic import BaseModel, Field


class RegisterIn(BaseModel):
    username: str = Field(
        min_length=3,
        max_length=20,
        pattern=r"^[\w\u4e00-\u9fa5]{2,20}$",
        description="2-20 位中文、字母、数字或下划线",
        examples=["yuyin"],
    )
    password: str = Field(
        min_length=6,
        max_length=64,
        description="6-64 位（bcrypt 只取前 72 字节）",
        examples=["abc123456"],
    )


class LoginIn(BaseModel):
    username: str = Field(min_length=1, examples=["yuyin"])
    password: str = Field(min_length=1, examples=["abc123456"])


class UserOut(BaseModel):
    id: int
    username: str


class TokenOut(BaseModel):
    """登录成功的返回体，字段与 Node 版保持一致，前端无需改动。"""

    success: bool = True
    message: str = "登录成功"
    token: str
    user: UserOut
