"""④ 文件上传：上传 / 列表 / 删除。

落盘在 api/storage/uploads，访问路径 /files/...（见 main.py 的 StaticFiles 挂载）。
"""
from typing import List

from fastapi import APIRouter, Depends, File, UploadFile

from ..core.security import admin_guard
from ..schemas.ops import UploadOut
from ..services import uploads

router = APIRouter(prefix="/api/files", tags=["④ 文件上传"], dependencies=[Depends(admin_guard)])


@router.post(
    "/upload",
    response_model=UploadOut,
    summary="上传图片",
    description="支持 webp / jpg / jpeg / png / gif，大小上限见 MAX_UPLOAD_MB；文件名随机化，避免覆盖与中文名问题。",
)
async def upload(file: UploadFile = File(..., description="要上传的图片文件")) -> dict:
    return await uploads.save_upload(file)


@router.get("/", summary="已上传文件列表", description="按日期倒序，最多返回 200 条。")
def list_files() -> dict:
    return {"success": True, "items": uploads.list_files()}


@router.delete("/{day}/{name}", summary="删除某个上传文件")
def delete_file(day: str, name: str) -> dict:
    uploads.delete_file(day, name)
    return {"success": True, "message": "已删除"}
