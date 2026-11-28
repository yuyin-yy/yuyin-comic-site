#!/usr/bin/env bash
# ================================================================
# 发布 FastAPI（api/）到服务器：传代码 + 装依赖 + 重启 pm2
# ----------------------------------------------------------------
# 用法（项目根目录）：
#   DEPLOY_HOST=103.236.89.123 DEPLOY_PORT=43019 bash deploy/deploy-api.sh
#
# 前置条件：服务器上已执行过首次安装（venv 已建、api/.env 已写）。
# 首次安装步骤见 更新日志-2026-11-28.md 第五节。
#
# 注意：本脚本只传 api/ 与 data/，不会碰 /var/www/comic/public，
#       也不会覆盖服务器上的 api/.env（里面有数据库口令）。
# ================================================================
set -euo pipefail

HOST="${1:-${DEPLOY_HOST:-}}"
REMOTE_USER="${DEPLOY_USER:-root}"
REMOTE_PORT="${DEPLOY_PORT:-22}"
REMOTE_DIR="${DEPLOY_PATH:-/var/www/comic}"

if [ -z "$HOST" ]; then
  echo "用法：DEPLOY_HOST=服务器IP DEPLOY_PORT=22 bash deploy/deploy-api.sh"
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> 1/3 上传 api/ 与 data/ 到 ${REMOTE_USER}@${HOST}:${REMOTE_DIR}"
tar czf - \
  --exclude='.venv' \
  --exclude='__pycache__' \
  --exclude='api/.env' \
  --exclude='api/storage/uploads/*' \
  api data/guazi_comics.json data/id_map.json \
  | ssh -p "$REMOTE_PORT" "${REMOTE_USER}@${HOST}" \
      "mkdir -p '${REMOTE_DIR}' && tar xzf - -C '${REMOTE_DIR}'"

echo "==> 2/3 检查远端虚拟环境"
ssh -p "$REMOTE_PORT" "${REMOTE_USER}@${HOST}" "
  cd '${REMOTE_DIR}/api'
  if [ ! -x .venv/bin/python ]; then
    echo '  ! 没有 .venv，先按文档做首次安装（python3 -m venv .venv && pip install -r requirements.txt）'
    exit 1
  fi
  if [ ! -f .env ]; then
    echo '  ! 没有 .env，先按文档生成（DB_URL / JWT_SECRET）'
    exit 1
  fi
  ./.venv/bin/pip install -q -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
"

echo "==> 3/3 重启 API"
ssh -p "$REMOTE_PORT" "${REMOTE_USER}@${HOST}" "
  cd '${REMOTE_DIR}'
  if pm2 describe comic-api >/dev/null 2>&1; then
    pm2 restart comic-api --update-env
  else
    pm2 start deploy/ecosystem-api.config.js
    pm2 save
  fi
  sleep 3
  pm2 list | sed -n '1,8p'
  echo '--- 健康检查 ---'
  curl -s http://127.0.0.1:8001/api/health || true
  echo
"
