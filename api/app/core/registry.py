"""任务登记表：把后台任务（脚本执行、定时作业）的 id、状态、输出统一收口。

为什么需要它：
  FastAPI 的 BackgroundTasks 只管“跑”，不提供“查进度”。
  这里用一个内存字典补上“可查询”的能力，接口返回 task_id，前端/文档里轮询状态。

局限：进程重启后历史清空；生产可换 Redis 或落库。
"""
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Callable, Dict, List, Optional


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


@dataclass
class TaskInfo:
    id: str
    name: str
    kind: str                       # script / scheduled / manual
    status: str = "pending"         # pending / running / success / failed
    created_at: str = field(default_factory=now_str)
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    output: str = ""
    error: str = ""

    def to_dict(self) -> dict:
        return {
            "id": self.id, "name": self.name, "kind": self.kind, "status": self.status,
            "created_at": self.created_at, "started_at": self.started_at,
            "finished_at": self.finished_at, "output": self.output, "error": self.error,
        }


class Registry:
    def __init__(self, keep: int = 100) -> None:
        self._items: Dict[str, TaskInfo] = {}
        self._lock = threading.Lock()
        self._keep = keep

    def create(self, name: str, kind: str) -> TaskInfo:
        task = TaskInfo(id=uuid.uuid4().hex[:12], name=name, kind=kind)
        with self._lock:
            self._items[task.id] = task
            # 超出上限时丢弃最早的记录（dict 保持插入顺序）
            if len(self._items) > self._keep:
                for key in list(self._items)[: len(self._items) - self._keep]:
                    self._items.pop(key, None)
        return task

    def mark_running(self, task_id: str) -> None:
        with self._lock:
            task = self._items.get(task_id)
            if task:
                task.status = "running"
                task.started_at = now_str()

    def mark_done(self, task_id: str, ok: bool, output: str = "", error: str = "") -> None:
        with self._lock:
            task = self._items.get(task_id)
            if task:
                task.status = "success" if ok else "failed"
                task.output = output
                task.error = error
                task.finished_at = now_str()
                if not task.started_at:
                    task.started_at = task.created_at

    def run_async(self, name: str, kind: str, fn: Callable[[], str]) -> TaskInfo:
        """在守护线程里执行 fn，立即返回任务对象（供接口回显 task_id）。"""
        task = self.create(name, kind)

        def worker() -> None:
            self.mark_running(task.id)
            try:
                output = fn() or ""
                self.mark_done(task.id, True, output=output)
            except Exception as exc:                     # noqa: BLE001 - 任务失败需完整记录
                self.mark_done(task.id, False, error=f"{type(exc).__name__}: {exc}")

        threading.Thread(target=worker, daemon=True, name=f"task-{task.id}").start()
        return task

    def get(self, task_id: str) -> Optional[TaskInfo]:
        with self._lock:
            return self._items.get(task_id)

    def list(self, limit: int = 50) -> List[TaskInfo]:
        with self._lock:
            items = list(self._items.values())
        return list(reversed(items))[:limit]


registry = Registry()
