#!/usr/bin/env bash
# ================================================================
# 服务器每日增量更新（cron 调用，默认 04:30）
# ----------------------------------------------------------------
# 做四件事：
#   1. 抓「最近更新」页，最多 100 部（新增 / 章节号变大才抓详情）
#   2. 新作品封面本地化 + 压缩（不依赖源站图床）
#   3. 重建 public/js/data.js（静态兜底 / 首屏）
#   4. 导入 MySQL（接口读的就是这张表）
#
# 日志：/var/www/comic/logs/update-YYYY-MM-DD.log
# 手动跑：bash /var/www/comic/tools/server_daily_update.sh
# ================================================================
set -uo pipefail

# 服务器系统时区是 UTC，日志按北京时间命名更好对账
export TZ=Asia/Shanghai

ROOT=/var/www/comic
SCRAPE_PY=$ROOT/.venv-scrape/bin/python
API_PY=$ROOT/api/.venv/bin/python
LOG=$ROOT/logs/update-$(date +%F).log
LOCK=$ROOT/.tmp/update.lock

mkdir -p "$ROOT/logs" "$ROOT/.tmp"

# 日志保留天数（默认 7）：每天一个 update-YYYY-MM-DD.log，约 10~20KB。
# 只清 update-*.log，PM2 的 out.log / api-out.log / err.log 由 PM2 自己轮转，别碰。
LOG_KEEP_DAYS="${LOG_KEEP_DAYS:-7}"

# 同一时间只允许一个实例（flock 随进程退出自动释放）
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "[$(date '+%F %T')] 已有更新任务在跑，本次跳过" >> "$LOG"
  exit 0
fi

cd "$ROOT" || exit 1

{
  echo "===== $(date '+%F %T') 开始每日更新 ====="

  # 先清旧日志，避免 logs/ 无限增长
  OLD_LOGS=$(find "$ROOT/logs" -maxdepth 1 -name 'update-*.log' -mtime +"$LOG_KEEP_DAYS" -print -delete 2>/dev/null)
  if [ -n "$OLD_LOGS" ]; then
    echo "已清理 $LOG_KEEP_DAYS 天前的日志："
    echo "$OLD_LOGS" | sed 's/^/  - /'
  fi

  if [ ! -x "$SCRAPE_PY" ]; then
    echo "!! 缺少抓取环境 $SCRAPE_PY，请先安装（见 更新日志-2026-11-28.md）"
    exit 1
  fi

  echo "--- 1/8 抓取（上限 100 部）---"
  "$SCRAPE_PY" tools/update_recent.py --limit 100

  echo "--- 2/8 封面本地化 ---"
  "$SCRAPE_PY" tools/localize_covers.py --limit 200
  "$SCRAPE_PY" tools/recompress_new_covers.py
  # 压缩后内容变 WebP、后缀可能还是 .jpg/.png，统一改名并回写 JSON
  "$SCRAPE_PY" tools/normalize_covers.py

  echo "--- 3/8 清理黑名单作品 ---"
  # 上一步封面 404 的作品已被拉黑（data/blacklist.json）。
  # 这里把它们从 JSON 与数据库一并删除：只删 JSON 的话接口仍会返回，
  # 前台照样看得到没封面的条目。
  "$API_PY" tools/purge_blocked.py || echo "  ! 黑名单清理失败（不影响其他步骤）"

  echo "--- 4/8 刷新人气榜热度 ---"
  # 上面只抓了「最近更新」列表，热度字段会一直停在抓取那一刻，
  # 导致人气榜头部永远是那几部老作品。这里按人气榜顺序补刷一遍。
  # 失败不影响主流程：热度旧一点可以接受，数据没入库才是问题。
  "$SCRAPE_PY" tools/refresh_heat.py 2 || echo "  ! 热度刷新失败，沿用旧值"

  echo "--- 5/8 导出归档名单并重建静态数据 ---"
  # 后台「归档」只改数据库，JSON 里仍有这些作品。
  # 重建 data.js 前先把 src_id 名单导出，build_data.py 会按它剔掉，
  # 否则归档的作品会被静态数据又加回前台（API 已过滤，但首屏会闪一下）。
  ( cd api && "$API_PY" -c '
from app.services.comics import conn
from sqlalchemy import text
with conn() as c:
    rows = c.execute(text("SELECT src_id FROM comics WHERE archived = 1")).all()
    for r in rows:
        print(r[0])
' ) > "$ROOT/data/archived_src_ids.txt" 2>/dev/null || echo "  ! 导出归档名单失败（数据库不可用？），本次不剔除"
  echo "  归档名单 $(wc -l < "$ROOT/data/archived_src_ids.txt" 2>/dev/null || echo 0) 条"
  "$SCRAPE_PY" tools/build_data.py

  echo "--- 6/8 导入数据库 ---"
  ( cd api && "$API_PY" -c '
import json
from app.services.comics import import_from_json
r = import_from_json()
print("数据库现有 %d 部 · 本次新增 %d 部 · 更新 %d 部" % (r["total"], r["inserted"], r["updated"]))
if r["inserted_list"]:
    print("【新增明细】")
    for x in r["inserted_list"]:
        print("  + %s [srcId=%s] %s" % (x["title"], x["src_id"], x["chapter"]))
# updated 是全量已存在集合，只报数量不逐条打印（否则每夜几百行噪音）
print("明细 JSON：%s" % json.dumps(r, ensure_ascii=False)[:400])
' )

  echo "--- 7/8 榜单排名变化 ---"
  # 必须在导入数据库之后跑：榜单读的是库里的最新值。
  # 输出 Top10 与昨日快照的差异（名次升降 / 新进 / 跌出），快照存 data/rank_snapshot.json。
  # 失败不阻塞：这只是留档，不影响线上数据。
  ( cd api && "$API_PY" ../tools/rank_daily.py ) || echo "  ! 榜单对比失败（不影响数据）"

  echo "--- 8/8 归档 7 天前的更新日志 ---"
  # 只保留最近 7 天的 update-*.log，更早的并入 logs/update-history.log。
  # 先写归档再删原文件；失败不影响已入库的数据。
  node tools/archive_logs.js || echo "  ! 日志归档失败（不影响数据）"

  echo "===== $(date '+%F %T') 结束 ====="
} >> "$LOG" 2>&1
