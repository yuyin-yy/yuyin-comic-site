"""漫画数据服务：JSON 导入 + 查询（列表/详情/统计/一次性引导包）。

为什么漫画数据不跟用户走：
  590 部作品对所有访客完全一样，按用户存会浪费空间、且数据更新时无法统一维护。
  正确关系是：comics 全局表 + favorites 记录“谁收藏了哪部”。
"""
import json
import re
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

from sqlalchemy import text

from ..core.config import PROJECT_ROOT
from ..core.db import conn, tx

JSON_PATH = PROJECT_ROOT / "data" / "guazi_comics.json"
ID_MAP_PATH = PROJECT_ROOT / "data" / "id_map.json"

SORT_COLUMNS = {
    "heat": "heat",
    "rating": "rating",
    "updated": "updated",
    "total": "total",
    "id": "id",
}


def _to_row(src: dict) -> dict:
    """把一条源数据映射成数据库行（字段名与表一致）。"""
    chs = src.get("chs") or []
    return {
        # id 来自 data/id_map.json 分配好的稳定编号；None 表示交给数据库自增
        "id": int(src["id"]) if src.get("id") else None,
        "src_id": int(src.get("srcId") or 0),
        "title": (src.get("title") or "").strip()[:200],
        "author": (src.get("author") or "")[:120],
        "cover": (src.get("cover") or "")[:255],
        "tags": json.dumps(src.get("tags") or [], ensure_ascii=False),
        "region": (src.get("region") or "")[:32],
        "audience": (src.get("audience") or "")[:32],
        "rating": float(src.get("rating") or 0),
        "status": (src.get("status") or "")[:16],
        "chapter": (src.get("chapter") or "")[:200],
        "total": int(src.get("total") or 0),
        "heat": int(src.get("heat") or 0),
        "updated": src.get("updated") or None,
        "desc": src.get("desc") or "",
        "read_url": (src.get("readUrl") or "")[:255],
        "detail_url": (src.get("detailUrl") or "")[:255],
        "has_chs": 1 if chs else 0,
        "pending": 0 if (src.get("desc") and chs) else 1,
        "chapters": json.dumps(chs, ensure_ascii=False),
    }


def import_from_json(path: Optional[Path] = None) -> dict:
    """把 data/guazi_comics.json 导入/更新到 comics 表。

    幂等：按 src_id 判断新增或更新，应用内 id 保持不变，
    因此 favorites 里已收藏的 comic_id 不会因为重新导入而失效。
    """
    file_path = path or JSON_PATH
    raw = json.loads(file_path.read_text(encoding="utf-8"))
    rows = [_to_row(x) for x in raw if x.get("srcId")]

    # data/id_map.json 是 build_data.py 写下的「srcId -> 应用内 id」稳定映射。
    # 新作品必须用它分配的 id 落库，否则静态 data.js 与数据库的 id 会错开，
    # 前端的收藏、详情链接就会指到别的作品。
    id_map: Dict[int, int] = {}
    if ID_MAP_PATH.exists():
        try:
            id_map = {int(k): int(v) for k, v in
                      json.loads(ID_MAP_PATH.read_text(encoding="utf-8")).items()}
        except Exception:  # noqa: BLE001
            id_map = {}

    with tx() as c:
        existing = {sid: cid for sid, cid in c.execute(text("SELECT src_id, id FROM comics"))}
        used_ids = set(existing.values())
        new_rows = []
        for r in rows:
            if r["src_id"] in existing:
                continue
            want = id_map.get(r["src_id"])
            r["id"] = want if (want and want not in used_ids) else None
            if r["id"]:
                used_ids.add(r["id"])
            new_rows.append(r)
        upd_rows = [r for r in rows if r["src_id"] in existing]

        if new_rows:
            c.execute(
                text(
                    "INSERT INTO comics (id, src_id, title, author, cover, tags, region, audience,"
                    " rating, status, chapter, total, heat, updated, `desc`, read_url, detail_url,"
                    " has_chs, pending, chapters) VALUES (:id, :src_id, :title, :author, :cover,"
                    " :tags, :region, :audience, :rating, :status, :chapter, :total, :heat,"
                    " :updated, :desc, :read_url, :detail_url, :has_chs, :pending, :chapters)"
                ),
                new_rows,
            )
        if upd_rows:
            c.execute(
                text(
                    "UPDATE comics SET title=:title, author=:author, cover=:cover, tags=:tags,"
                    " region=:region, audience=:audience, rating=:rating, status=:status,"
                    " chapter=:chapter, total=:total, heat=:heat, updated=:updated, `desc`=:desc,"
                    " read_url=:read_url, detail_url=:detail_url, has_chs=:has_chs,"
                    " pending=:pending, chapters=:chapters WHERE src_id=:src_id"
                ),
                upd_rows,
            )

    total = count()
    # 有实际变更才 bump 修订号；纯重复导入不打扰缓存
    if new_rows or upd_rows:
        bump_revision()
    # 明细：方便在日志里回看「这次到底导入了哪些 / 改到了哪一话」。
    # 注意 updated 是「库里已存在的 src_id」全集（导入是只增改），
    # 真正「章节有变化」的清单在 update_recent.py 的日志里，这里只列标题便于对账。
    inserted_list = [
        {"title": r["title"], "chapter": r["chapter"], "src_id": r["src_id"]}
        for r in new_rows
    ]
    updated_list = [
        {"title": r["title"], "chapter": r["chapter"], "src_id": r["src_id"]}
        for r in upd_rows
    ]
    return {
        "total": total,
        "inserted": len(new_rows),
        "updated": len(upd_rows),
        "source": file_path.name,
        "inserted_list": inserted_list,
        "updated_list": updated_list,
    }


def count() -> int:
    with conn() as c:
        return int(c.execute(text("SELECT COUNT(*) FROM comics")).scalar() or 0)


def _item(row, with_detail: bool = False) -> dict:
    item = {
        "id": row["id"],
        "title": row["title"],
        "author": row["author"],
        "cover": row["cover"],
        "tags": json.loads(row["tags"] or "[]"),
        "region": row["region"],
        "audience": row["audience"],
        "rating": float(row["rating"] or 0),
        "status": row["status"],
        "chapter": row["chapter"],
        "total": row["total"],
        "heat": row["heat"],
        "updated": row["updated"].strftime("%Y-%m-%d") if row["updated"] else "",
        "readUrl": row["read_url"],
        "detailUrl": row["detail_url"],
        "hasChs": row["has_chs"],
        "pending": row["pending"],
    }
    # 前端卡片要显示「更新至第 N 话」，算法与 tools/build_data.py 保持一致
    m = re.search(r"第?\s*(\d+)", row["chapter"] or "")
    item["chapterNo"] = int(m.group(1)) if m else 0
    if with_detail:
        item["desc"] = row["desc"] or ""
        item["chs"] = json.loads(row["chapters"] or "[]")
    return item


def data_version() -> str:
    """一个轻量的“数据版本号”，用于 ETag / 304。

    组成：meta.data_rev（数据修订号，导入/后台修改都会 +1）+ 作品总数 + 最大 id。
    任何新增、删除、字段改动都会 bump data_rev，从而让缓存精确失效。
    读取成本几乎为零（一次聚合 + 一次主键查询）。
    """
    try:
        with conn() as c:
            row = c.execute(text(
                "SELECT COUNT(*) AS n, COALESCE(MAX(id),0) AS mx FROM comics"
            )).mappings().one()
            rev = c.execute(text(
                "SELECT v FROM meta WHERE k = 'data_rev'"
            )).mappings().first()
        return "v{}-{}-{}".format((rev or {}).get("v", "0"), row["n"], row["mx"])
    except Exception:  # noqa: BLE001
        return "v0-0-"


def bump_revision() -> None:
    """数据发生变更时调用：meta.data_rev += 1，让所有缓存（ETag / 304）失效。"""
    try:
        with conn() as c:
            c.execute(text(
                "UPDATE meta SET v = CAST(v AS UNSIGNED) + 1 WHERE k = 'data_rev'"
            ))
    except Exception as e:  # noqa: BLE001
        # 改失败不影响主流程，最多是缓存没及时失效
        print("[comics] bump_revision 失败：" + str(e))


def bootstrap() -> dict:
    """一次性返回“列表 + 详情”，供前端像原来读 data.js 一样同步使用。

    数据量：约 768 部 + 章节 ≈ 500KB，gzip 后约 150KB；
    本地与小型站点足够，规模化后再拆成列表/详情两次请求。
    """
    with conn() as c:
        # archived=1 是后台归档的作品：前台不展示，但数据保留可恢复
        rows = c.execute(text("SELECT * FROM comics WHERE archived = 0 ORDER BY id")).mappings().all()

    items, details = [], {}
    for row in rows:
        items.append(_item(row))
        details[str(row["id"])] = {
            "desc": row["desc"] or "",
            "chs": json.loads(row["chapters"] or "[]"),
        }
    return {
        "count": len(items),
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "version": data_version(),
        "list": items,
        "details": details,
    }


def query(
    page: int = 1,
    page_size: int = 24,
    tag: str = "",
    region: str = "",
    audience: str = "",
    status: str = "",
    q: str = "",
    sort: str = "heat",
    order: str = "desc",
) -> dict:
    """分页查询：过滤条件全部参数化，排序字段走白名单，避免注入。"""
    where: List[str] = ["archived = 0"]   # 归档作品不对外
    params: Dict[str, object] = {}

    if tag:
        where.append("JSON_CONTAINS(tags, :tag)")
        params["tag"] = json.dumps(tag, ensure_ascii=False)
    if region:
        where.append("region = :region")
        params["region"] = region
    if audience:
        where.append("audience = :audience")
        params["audience"] = audience
    if status:
        where.append("status = :status")
        params["status"] = status
    if q:
        where.append("title LIKE :q")
        params["q"] = f"%{q}%"

    column = SORT_COLUMNS.get(sort, "heat")
    direction = "ASC" if str(order).lower() == "asc" else "DESC"
    where_sql = " AND ".join(where)

    page = max(1, int(page))
    page_size = min(100, max(1, int(page_size)))
    offset = (page - 1) * page_size

    with conn() as c:
        total = int(c.execute(text(f"SELECT COUNT(*) FROM comics WHERE {where_sql}"), params).scalar() or 0)
        rows = c.execute(
            text(
                f"SELECT * FROM comics WHERE {where_sql} ORDER BY {column} {direction}, id ASC"
                " LIMIT :limit OFFSET :offset"
            ),
            {**params, "limit": page_size, "offset": offset},
        ).mappings().all()

    total_pages = (total + page_size - 1) // page_size
    return {
        "page": page,
        "page_size": page_size,
        "total": total,
        "total_pages": total_pages,
        "list": [_item(r) for r in rows],
    }


def get_one(comic_id: int) -> Optional[dict]:
    with conn() as c:
        # 归档作品等同「已下架」：直接当作不存在，返回 404
        row = c.execute(
            text("SELECT * FROM comics WHERE id = :id AND archived = 0 LIMIT 1"), {"id": comic_id}
        ).mappings().first()
    return _item(row, with_detail=True) if row else None


def meta() -> dict:
    with conn() as c:
        rows = c.execute(text("SELECT status, region, tags, updated FROM comics WHERE archived = 0")).mappings().all()

    by_status: Dict[str, int] = {}
    by_region: Dict[str, int] = {}
    tag_counts: Dict[str, int] = {}
    last = ""

    for row in rows:
        by_status[row["status"]] = by_status.get(row["status"], 0) + 1
        by_region[row["region"]] = by_region.get(row["region"], 0) + 1
        for tag in json.loads(row["tags"] or "[]"):
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
        if row["updated"]:
            value = row["updated"].strftime("%Y-%m-%d")
            if value > last:
                last = value

    top_tags = sorted(
        ({"tag": k, "count": v} for k, v in tag_counts.items() if k != "漫画"),
        key=lambda x: x["count"],
        reverse=True,
    )[:20]

    return {
        "total": len(rows),
        "by_status": by_status,
        "by_region": by_region,
        "top_tags": top_tags,
        "last_updated": last,
    }
