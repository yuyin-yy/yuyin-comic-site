"""漫画数据模型：列表项、详情、分页响应。"""
from typing import List, Optional

from pydantic import BaseModel, Field


class ComicItem(BaseModel):
    id: int
    title: str
    author: str = ""
    cover: str = ""
    tags: List[str] = Field(default_factory=list)
    region: str = ""
    audience: str = ""
    rating: float = 0
    status: str = ""
    chapter: str = ""
    # 由 chapter 文本解析出的章节号，卡片上「更新至第 N 话」要用；
    # 不加进模型会被 response_model 过滤掉（前端拿到 undefined）。
    chapterNo: int = 0
    total: int = 0
    heat: int = 0
    updated: str = ""
    readUrl: str = ""
    detailUrl: str = ""
    hasChs: int = 0
    pending: int = 0


class ComicDetail(ComicItem):
    desc: str = ""
    chs: List[List] = Field(default_factory=list, description="[[章节id, 标题, 日期], …]")


class ComicPage(BaseModel):
    success: bool = True
    page: int
    page_size: int
    total: int
    total_pages: int
    list: List[ComicItem]


class BootstrapOut(BaseModel):
    success: bool = True
    count: int
    generated_at: str
    list: List[ComicItem]
    details: dict = Field(default_factory=dict, description="id → {desc, chs}")


class MetaOut(BaseModel):
    success: bool = True
    total: int
    by_status: dict
    by_region: dict
    top_tags: List[dict]
    last_updated: str = ""


class ImportOut(BaseModel):
    success: bool = True
    task: dict
    source: str = "data/guazi_comics.json"
