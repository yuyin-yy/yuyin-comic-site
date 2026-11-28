"""① 健康检查：部署后自检用，返回服务与数据库状态。"""
import time

from fastapi import APIRouter

from ..core.config import settings
from ..core.db import db_ok

router = APIRouter(tags=["① 站点接口"])

_STARTED_AT = time.time()


@router.get(
    "/api/health",
    summary="健康检查",
    description="返回服务存活、数据库连通性与进程运行时长；与 Node 版 /api/health 字段一致。",
)
def health() -> dict:
    return {
        "success": True,
        "db": "up" if db_ok() else "down",
        "uptime": int(time.time() - _STARTED_AT),
        "version": settings.app_version,
    }
