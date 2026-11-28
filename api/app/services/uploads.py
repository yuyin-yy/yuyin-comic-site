"""文件上传（对应落点④）：白名单后缀 + 大小限制 + 随机文件名。

落盘位置：api/storage/uploads/<YYYYMMDD>/<uuid>.<ext>
对外访问：/files/<YYYYMMDD>/<uuid>.<ext>（由 main.py 挂载 StaticFiles）
"""
import uuid
from datetime import datetime
from pathlib import Path
from typing import List

from fastapi import HTTPException, UploadFile

from ..core.config import settings

ALLOWED_EXTS = {"webp", "jpg", "jpeg", "png", "gif"}


async def save_upload(file: UploadFile) -> dict:
    filename = file.filename or ""
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in ALLOWED_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的文件类型：{ext or '(无后缀)'}，仅允许 {', '.join(sorted(ALLOWED_EXTS))}",
        )

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="文件为空")

    limit = settings.max_upload_mb * 1024 * 1024
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=f"文件超过 {settings.max_upload_mb}MB 限制")

    day = datetime.now().strftime("%Y%m%d")
    folder = settings.upload_dir / day
    folder.mkdir(parents=True, exist_ok=True)

    name = f"{uuid.uuid4().hex}.{ext}"
    (folder / name).write_bytes(data)

    return {
        "success": True,
        "filename": name,
        "size": len(data),
        "day": day,
        "url": f"/files/{day}/{name}",
    }


def list_files() -> List[dict]:
    root = settings.upload_dir
    if not root.exists():
        return []

    items = []
    for day_dir in sorted((p for p in root.iterdir() if p.is_dir()), reverse=True):
        for f in sorted((p for p in day_dir.iterdir() if p.is_file()), key=lambda p: p.stat().st_mtime, reverse=True):
            items.append(
                {
                    "day": day_dir.name,
                    "filename": f.name,
                    "size": f.stat().st_size,
                    "url": f"/files/{day_dir.name}/{f.name}",
                }
            )
            if len(items) >= 200:
                return items
    return items


def delete_file(day: str, name: str) -> None:
    """删除上传文件；严格校验路径，防止 ../ 目录穿越。"""
    if not day.isdigit() or not name or "/" in name or "\\" in name or name.startswith("."):
        raise HTTPException(status_code=400, detail="非法的文件路径")

    target = (settings.upload_dir / day / name).resolve()
    try:
        target.relative_to(settings.upload_dir.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="非法的文件路径")

    if not target.is_file():
        raise HTTPException(status_code=404, detail="文件不存在")
    Path(target).unlink()
