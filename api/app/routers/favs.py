"""① 追漫清单：GET /api/favs、POST /api/favs/sync。

接口语义与 Node 版完全一致，前端不需要任何改动即可切换。
"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import SQLAlchemyError

from ..core.rate_limit import rate_limit
from ..core.security import current_user
from ..schemas.favs import SyncIn
from ..services import favs

router = APIRouter(tags=["① 站点接口"])


@router.get(
    "/api/favs",
    summary="拉取我的追漫清单",
    description="按收藏时间倒序返回作品 id 数组；需要登录。",
    dependencies=[Depends(rate_limit("favs", 120, 60))],
)
def get_favs(user: dict = Depends(current_user)) -> dict:
    try:
        return {"success": True, "list": favs.list_favs(int(user["id"]))}
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")


@router.post(
    "/api/favs/sync",
    summary="增量同步追漫清单",
    description="传 add / remove 两个数组，服务端幂等处理并返回全量清单；需要登录。",
    dependencies=[Depends(rate_limit("favs", 120, 60))],
)
def sync_favs(body: SyncIn, user: dict = Depends(current_user)) -> dict:
    try:
        result = favs.sync(int(user["id"]), body.add, body.remove)
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")
    return {"success": True, "list": result}
