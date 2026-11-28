"""追漫清单的请求/响应模型。"""
from typing import List

from pydantic import BaseModel, Field


class SyncIn(BaseModel):
    """增量同步：只传“新增”和“移除”，服务端算最终清单。"""

    add: List[str] = Field(default_factory=list, description="要加入的作品 id 列表", examples=[["12", "35"]])
    remove: List[str] = Field(default_factory=list, description="要移除的作品 id 列表", examples=[["7"]])


class FavListOut(BaseModel):
    success: bool = True
    list: List[str] = Field(default_factory=list, description="按收藏时间倒序的作品 id")
