"""② 数据管线：把 tools/ 下的脚本包装成接口。
③ 任务与定时：查询后台任务状态、列出/手动触发定时作业。

两个 router 分开，是为了在 /docs 里形成两个清晰的标签。
"""
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query

from ..core import registry as reg
from ..core import scheduler
from ..core.security import admin_guard
from ..schemas.ops import JobOut, ScriptInfo, TaskOut
from ..services import comics as comics_service
from ..services import scripts

# ② 数据管线
pipeline = APIRouter(prefix="/api/ops", tags=["② 数据管线"], dependencies=[Depends(admin_guard)])

# ③ 任务与定时
jobs_router = APIRouter(prefix="/api/ops", tags=["③ 任务与定时"], dependencies=[Depends(admin_guard)])


@pipeline.get(
    "/scripts",
    response_model=List[ScriptInfo],
    summary="列出可执行的脚本",
    description="白名单在 services/scripts.py 里维护；dangerous=true 的脚本默认只做 dry-run。",
)
def list_scripts() -> List[dict]:
    return scripts.describe()


@pipeline.post(
    "/scripts/{name}/run",
    summary="执行脚本（后台任务，立即返回 task_id）",
    description="真正的执行在守护线程中进行，用 GET /api/ops/tasks/{task_id} 轮询结果。",
)
def run_script(name: str) -> dict:
    if not scripts.exists(name):
        raise HTTPException(status_code=404, detail=f"脚本 {name} 不存在")
    task = reg.registry.run_async(f"执行脚本 {name}", "script", lambda: scripts.run(name))
    return {"success": True, "task": task.to_dict()}


@pipeline.post(
    "/comics/import",
    summary="导入漫画数据（后台任务）",
    description="读取 data/guazi_comics.json 并幂等写入 comics 表；完成后刷新前端页面即可看到新数据。",
)
def import_comics() -> dict:
    def job() -> str:
        result = comics_service.import_from_json()
        return f"导入完成：库内共 {result['total']} 部，新增 {result['inserted']}，更新 {result['updated']}"

    task = reg.registry.run_async("导入漫画数据", "script", job)
    return {"success": True, "task": task.to_dict()}


@jobs_router.get(
    "/tasks",
    response_model=List[TaskOut],
    summary="最近的后台任务",
    description="内存保留最近 100 条；进程重启后清空。",
)
def list_tasks(limit: int = Query(default=50, ge=1, le=100)) -> List[dict]:
    return [t.to_dict() for t in reg.registry.list(limit)]


@jobs_router.get("/tasks/{task_id}", response_model=TaskOut, summary="查询单个任务状态")
def get_task(task_id: str) -> dict:
    task = reg.registry.get(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在或已过期")
    return task.to_dict()


@jobs_router.get(
    "/scheduler/jobs",
    response_model=List[JobOut],
    summary="定时作业列表",
    description="由 APScheduler 提供；ENABLE_SCHEDULER=false 时返回空数组。",
)
def list_jobs() -> List[dict]:
    return scheduler.jobs()


@jobs_router.post("/scheduler/jobs/{job_id}/run", summary="手动触发一次定时作业")
def run_job(job_id: str) -> dict:
    if not scheduler.run_now(job_id):
        raise HTTPException(status_code=404, detail="作业不存在或调度器未启用")
    return {"success": True, "message": f"已触发 {job_id}，结果可在任务列表查看"}
