"""限流：内存固定窗口，语义与 Node 版一致（每 IP 每窗口 N 次）。

用法：
    @router.post("/api/login", dependencies=[Depends(rate_limit("login", 10, 60))])

局限：仅单进程有效；若将来多 worker 或多实例部署，应换成 Redis 或 slowapi。
"""
import threading
import time
from typing import Callable, Dict, Tuple

from fastapi import HTTPException, Request

_lock = threading.Lock()
_hits: Dict[str, Tuple[int, float]] = {}


def rate_limit(bucket: str, times: int, seconds: int = 60) -> Callable:
    """返回一个可挂到 Depends 上的限流依赖。"""

    def dependency(request: Request) -> None:
        ip = request.client.host if request.client else "unknown"
        key = f"{bucket}|{ip}"
        now = time.time()

        with _lock:
            count, reset = _hits.get(key, (0, 0.0))
            if reset <= now:
                count, reset = 0, now + seconds
            count += 1
            _hits[key] = (count, reset)

            # 简单的过期清理，避免长期运行后字典无限增长
            if len(_hits) > 5000:
                for k, (_, r) in list(_hits.items()):
                    if r <= now:
                        _hits.pop(k, None)

        if count > times:
            raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")

    return dependency
