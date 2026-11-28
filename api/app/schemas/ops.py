"""运维类接口（脚本 / 任务 / 定时 / 上传）的响应模型。"""
from typing import Optional

from pydantic import BaseModel, Field


class ScriptInfo(BaseModel):
    name: str
    desc: str
    dangerous: bool = Field(description="是否会修改项目文件（需要 ALLOW_WRITE_SCRIPTS=true 才真执行）")
    will_run: bool = Field(description="本次调用是否会真执行；false 表示 dry-run")


class TaskOut(BaseModel):
    id: str
    name: str
    kind: str = Field(description="script / scheduled / manual")
    status: str = Field(description="pending / running / success / failed")
    created_at: str
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    output: str = ""
    error: str = ""


class JobOut(BaseModel):
    id: str
    name: str
    next_run: str


class UploadOut(BaseModel):
    success: bool = True
    filename: str
    size: int
    day: str
    url: str = Field(description="可直接访问的相对地址，例如 /files/20261128/xxx.webp")
