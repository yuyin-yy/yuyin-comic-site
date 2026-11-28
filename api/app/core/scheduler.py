"""定时任务：APScheduler 3.x（可选依赖，未安装时自动降级）。

默认只挂一个低风险作业：
  daily-health —— 每天 03:00 检查数据库连通性，并把结果写入任务登记表。
（对应你服务器上 /root/backup/db-backup.sh 的“备份是否正常”巡检思路。）
"""
import logging

from . import registry as reg
from .config import settings
from .db import db_ok

log = logging.getLogger("api.scheduler")
_scheduler = None


def _daily_health() -> None:
    task = reg.registry.create("每日数据库健康检查", "scheduled")
    reg.registry.mark_running(task.id)
    ok = db_ok()
    reg.registry.mark_done(task.id, ok, output=f"db={'up' if ok else 'down'}")


def _daily_comics_check() -> None:
    """每天检查一次漫画数据量，防止导入失败后无人发现。"""
    from ..services import comics  # 延迟导入，避免启动阶段的循环依赖

    task = reg.registry.create("每日漫画数据检查", "scheduled")
    reg.registry.mark_running(task.id)
    try:
        total = comics.count()
        reg.registry.mark_done(task.id, total > 0, output=f"comics={total}")
    except Exception as exc:  # noqa: BLE001
        reg.registry.mark_done(task.id, False, error=str(exc))


def start() -> None:
    """应用启动时调用；失败只记录日志，不影响 API 服务。"""
    global _scheduler
    if not settings.enable_scheduler:
        log.info("ENABLE_SCHEDULER=false，定时任务不启用")
        return
    try:
        from apscheduler.schedulers.background import BackgroundScheduler
    except ImportError:
        log.warning("未安装 APScheduler，定时任务不可用（pip install APScheduler）")
        return

    _scheduler = BackgroundScheduler(timezone="Asia/Shanghai")
    _scheduler.add_job(
        _daily_health,
        trigger="cron",
        hour=3,
        minute=0,
        id="daily-health",
        name="每日数据库健康检查",
        replace_existing=True,
    )
    _scheduler.add_job(
        _daily_comics_check,
        trigger="cron",
        hour=3,
        minute=10,
        id="daily-comics",
        name="每日漫画数据检查",
        replace_existing=True,
    )
    _scheduler.start()
    log.info("定时任务已启动：daily-health（03:00）、daily-comics（03:10）")


def shutdown() -> None:
    global _scheduler
    if _scheduler:
        _scheduler.shutdown(wait=False)
        _scheduler = None


def jobs() -> list:
    if not _scheduler:
        return []
    return [
        {"id": job.id, "name": job.name, "next_run": str(job.next_run_time)}
        for job in _scheduler.get_jobs()
    ]


def run_now(job_id: str) -> bool:
    """手动触发一次（不等定时点），用于本地验证。"""
    if not _scheduler:
        return False
    job = _scheduler.get_job(job_id)
    if not job:
        return False
    job.func()
    return True
