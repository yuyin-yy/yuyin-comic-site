# 余音的小破站 · 漫画数据接口（FastAPI）
# ---------------------------------------------------------------
# 注意目录层级：app/core/config.py 里 PROJECT_ROOT = API_ROOT.parent，
# data/guazi_comics.json 是从「api 的上一级」找的。
# 所以容器里必须保持 /app/api/... + /app/data/... 这个结构，
# 否则导入接口会找不到 JSON。data 由 compose 以只读卷挂载。
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# 先装依赖，利用层缓存
COPY api/requirements.txt /app/api/requirements.txt
RUN pip install --no-cache-dir -r /app/api/requirements.txt

# 只拷代码，不拷 .venv / .env / storage
COPY api/app /app/api/app
COPY api/sync_ids.py /app/api/sync_ids.py

WORKDIR /app/api

EXPOSE 8001

# 只监听容器内网，对外由 Node 反代（与裸机的 127.0.0.1:8001 等价）
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
