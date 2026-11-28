"""数据库访问：SQLAlchemy 2.x + PyMySQL（同步）。

为什么选同步：单机低并发场景下，同步写法调试简单、不存在“在 async 里调用同步驱动
阻塞事件循环”的坑。若将来要上高并发，再整体换 asyncmy + AsyncEngine。
"""
from contextlib import contextmanager
from typing import Iterator

from sqlalchemy import Engine, create_engine, text

from .config import settings

# create_engine 是惰性的：此处不会真正连接数据库，因此库没起来也能启动服务
engine: Engine = create_engine(
    settings.db_url,
    pool_size=5,
    max_overflow=5,
    pool_pre_ping=True,     # 取连接前先探活，避免 MySQL 空闲断连后的首个请求报错
    pool_recycle=3600,      # 每小时回收连接，绕过 MySQL 默认 8 小时 wait_timeout
    future=True,
)


@contextmanager
def conn() -> Iterator:
    """只读连接上下文。"""
    with engine.connect() as c:
        yield c


@contextmanager
def tx() -> Iterator:
    """事务上下文：正常退出自动提交，异常自动回滚。"""
    with engine.begin() as c:
        yield c


def db_ok() -> bool:
    """轻量连通性检测，供 /api/health 使用；不抛异常。"""
    try:
        with engine.connect() as c:
            c.execute(text("SELECT 1"))
        return True
    except Exception:
        return False
