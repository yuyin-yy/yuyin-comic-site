"""① 后台只读统计：概览与用户列表。

为什么只做只读：
  写操作（归档、批量删除、导入、重建 data.js、读日志）在 Node 侧已经跑通并与
  静态文件、PM2 进程耦合；Python 侧重做一遍风险大于收益。这里只补「查」，
  便于以后做分析脚本或换管理面板时直接复用同一套口径。

管理员判定用 require_admin：回库查 users.is_admin，与 Node 的 adminOnly 一致。
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from ..core.db import conn
from ..core.rate_limit import rate_limit
from ..core.security import require_admin

router = APIRouter(tags=["① 站点接口"])


@router.get(
    "/api/admin/overview",
    summary="后台概览（只读）",
    description="作品统计、最近更新 8 部、被收藏最多的 5 部。需要管理员。",
    dependencies=[Depends(rate_limit("admin-overview", 120, 60))],
)
def overview(_admin: dict = Depends(require_admin)) -> dict:
    try:
        with conn() as c:
            stat = c.execute(
                text(
                    "SELECT COUNT(*) AS total,"
                    " CAST(SUM(status = '连载中') AS UNSIGNED) AS serial,"
                    " CAST(SUM(status = '已完结') AS UNSIGNED) AS done,"
                    " DATE_FORMAT(MAX(updated), '%Y-%m-%d') AS last_updated FROM comics"
                )
            ).first()
            recent = c.execute(
                text(
                    "SELECT id, title, chapter, DATE_FORMAT(updated, '%Y-%m-%d') AS updated"
                    " FROM comics ORDER BY updated DESC, id DESC LIMIT 8"
                )
            ).all()
            top_fav = c.execute(
                text(
                    "SELECT f.comic_id AS id, COUNT(*) AS n, c.title FROM favorites f"
                    " LEFT JOIN comics c ON c.id = f.comic_id"
                    " GROUP BY f.comic_id, c.title ORDER BY n DESC LIMIT 5"
                )
            ).all()
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    return {
        "success": True,
        "stats": dict(stat._mapping) if stat else {},
        "recent": [dict(r._mapping) for r in recent],
        "top_favorites": [
            {"id": r._mapping["id"], "n": int(r._mapping["n"]), "title": r._mapping["title"]}
            for r in top_fav
        ],
    }


@router.get(
    "/api/admin/users",
    summary="用户列表（只读）",
    description="分页 + 关键词；邮箱只读展示。需要管理员。",
    dependencies=[Depends(rate_limit("admin-users", 120, 60))],
)
def list_users(
    page: int = 1,
    page_size: int = 20,
    q: str = "",
    in_field: str = Query("username", alias="in", description="username 或 id"),
    order: str = "asc",
    _admin: dict = Depends(require_admin),
) -> dict:
    page = max(1, page)
    size = min(50, max(1, page_size))
    keyword = q.strip()
    order_sql = "DESC" if order.lower() == "desc" else "ASC"

    where, params = [], {}
    if keyword:
        if in_field == "id":
            try:
                params["kw"] = int(keyword)
            except ValueError:
                params["kw"] = -1
            where.append("u.id = :kw")
        else:
            # 只支持用户名搜索，与 Node 的 in=username 语义一致
            where.append("u.username LIKE :kw")
            params["kw"] = f"%{keyword}%"

    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    offset = (page - 1) * size

    try:
        with conn() as c:
            total = c.execute(
                text("SELECT COUNT(*) AS n FROM users u" + where_sql), params
            ).first()[0]
            rows = c.execute(
                text(
                    "SELECT u.id, u.username, u.email, u.is_admin,"
                    " DATE_FORMAT(CONVERT_TZ(u.created_at, '+00:00', '+08:00'), '%Y-%m-%d %H:%i') AS created_at,"
                    " DATE_FORMAT(CONVERT_TZ(u.last_login, '+00:00', '+08:00'), '%Y-%m-%d %H:%i') AS last_login,"
                    " (SELECT COUNT(*) FROM favorites f WHERE f.user_id = u.id) AS favs"
                    " FROM users u" + where_sql + " ORDER BY u.id " + order_sql
                    + " LIMIT :limit OFFSET :offset"
                ),
                {**params, "limit": size, "offset": offset},
            ).all()
    except SQLAlchemyError:
        raise HTTPException(status_code=503, detail="数据库不可用，请稍后再试")

    return {
        "success": True,
        "page": page,
        "page_size": size,
        "total": int(total),
        "list": [
            {
                "id": int(r._mapping["id"]),
                "username": r._mapping["username"],
                "email": r._mapping["email"] or "",
                "is_admin": 1 if r._mapping["is_admin"] else 0,
                "admin": bool(r._mapping["is_admin"]),
                "created_at": r._mapping["created_at"],
                "last_login": r._mapping["last_login"],
                "favs": int(r._mapping["favs"]),
            }
            for r in rows
        ],
    }
