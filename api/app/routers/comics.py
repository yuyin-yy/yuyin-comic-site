"""① 漫画内容接口：列表分页 / 详情 / 一次性引导包 / 站点统计。

前端通过 /api/comics/bootstrap 取到与 data.js 等价的完整数据，
之后导入新数据、刷新页面即可看到更新，不再需要重新发布静态文件。
"""
from fastapi import APIRouter, HTTPException, Query
from sqlalchemy.exc import SQLAlchemyError

from ..schemas.comics import BootstrapOut, ComicDetail, ComicPage, MetaOut
from ..services import comics

router = APIRouter(tags=["① 站点接口"])


@router.get(
    "/api/comics/bootstrap",
    response_model=BootstrapOut,
    summary="一次性取全量数据（前端首屏用）",
    description="返回 {list, details}，结构与 data.js + data-detail.js 等价；前端据此替换静态数据。",
)
def bootstrap() -> dict:
    try:
        return {"success": True, **comics.bootstrap()}
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")


@router.get(
    "/api/comics",
    response_model=ComicPage,
    summary="分页查询漫画",
    description="支持标签/地区/受众/状态/关键词过滤，排序字段白名单：heat、rating、updated、total、id。",
)
def list_comics(
    page: int = Query(1, ge=1),
    page_size: int = Query(24, ge=1, le=100),
    tag: str = Query("", description="题材，如 热血"),
    region: str = Query("", description="地区，如 国漫"),
    audience: str = Query("", description="受众，如 男频"),
    status: str = Query("", description="状态，如 连载中"),
    q: str = Query("", description="标题关键词"),
    sort: str = Query("heat", description="heat / rating / updated / total / id"),
    order: str = Query("desc", description="desc / asc"),
) -> dict:
    try:
        return {"success": True, **comics.query(page, page_size, tag, region, audience, status, q, sort, order)}
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")


@router.get(
    "/api/comics/{comic_id}",
    response_model=ComicDetail,
    summary="单部作品详情（含简介与章节目录）",
)
def get_comic(comic_id: int) -> dict:
    try:
        item = comics.get_one(comic_id)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
    if not item:
        raise HTTPException(status_code=404, detail="作品不存在")
    return {"success": True, **item}


@router.get(
    "/api/meta",
    response_model=MetaOut,
    summary="站点统计（总数 / 状态 / 地区 / 热门题材 / 最近更新）",
)
def site_meta() -> dict:
    try:
        return {"success": True, **comics.meta()}
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
