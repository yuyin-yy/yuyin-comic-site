"""应用入口：装配中间件、路由、错误处理与定时任务。

本地运行（在 api/ 目录下）：
    uvicorn app.main:app --reload --port 8000
然后打开 http://127.0.0.1:8000/docs
"""
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from .core import errors, scheduler
from .core.config import settings
from .routers import admin, auth, comics, favs, files, health, ops, profile

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("api")

DESCRIPTION = """
**余音的小破站** 的数据接口（与 Node 前台同机部署，共用同一个 MySQL）。

| 落点 | 位置 | 说明 |
|---|---|---|
| ① 站点接口 | `/api/captcha` `/api/register` `/api/login` `/api/me` `/api/profile` `/api/favs` `/api/admin/overview` | 与 Node 版接口语义一致（前台登录仍走 Node） |
| ② 数据管线 | `/api/ops/scripts` | 把 `tools/` 的 Python 脚本包装成任务（默认 dry-run） |
| ③ 任务与定时 | `/api/ops/tasks` `/api/ops/scheduler/jobs` | 后台任务状态、定时作业 |
| ④ 文件上传 | `/api/files/upload` | 白名单 + 大小限制 + 随机文件名 |
| ⑤ 漫画数据 | `/api/comics` `/api/comics/{id}` `/api/comics/bootstrap` `/api/meta` | 站点的内容来源 |

**部署与访问**

- 服务监听 `127.0.0.1:8001`，只对本机开放；
- 公网入口是 Node 的 `46974` 端口，只反代 `/api/comics*`、`/api/meta` 与本页 `/docs`；
- 因此本页能看到 `/api/ops`、`/api/files`，但在公网点 Execute 会返回 **404**（安全设计）。
"""


@asynccontextmanager
async def lifespan(app: FastAPI):
    """启动：确保上传目录存在、启动定时器；退出：关闭定时器。"""
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    scheduler.start()
    yield
    scheduler.shutdown()


app = FastAPI(
    title="余音的小破站 · 数据 API",
    version=settings.app_version,
    description=DESCRIPTION,
    openapi_tags=[
        {"name": "① 站点接口", "description": "健康检查、注册、登录、鉴权、追漫清单"},
        {"name": "② 数据管线", "description": "tools/ 脚本的任务化封装（默认 dry-run，安全）"},
        {"name": "③ 任务与定时", "description": "任务状态查询、APScheduler 作业管理"},
        {"name": "④ 文件上传", "description": "图片上传、列表、删除"},
    ],
    # 关掉框架自带的 /docs 与 /redoc（它们依赖外网 CDN），改为下方自建页面
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
)

# 允许本地前端调试跨域；生产请改为具体域名
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 引导包约 500KB（590 部 + 8084 章），gzip 后约 150KB
app.add_middleware(GZipMiddleware, minimum_size=1024)


@app.middleware("http")
async def security_headers(request, call_next):
    """与 Node 版一致的四条安全响应头。"""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
    return response


# 统一错误格式（必须先于路由注册）
errors.install(app)

# ① 站点接口
app.include_router(health.router)
app.include_router(auth.router)
app.include_router(profile.router)
app.include_router(admin.router)
app.include_router(comics.router)
app.include_router(favs.router)

# ②③ 数据管线与任务
app.include_router(ops.pipeline)
app.include_router(ops.jobs_router)

# ④ 文件上传
app.include_router(files.router)

# 上传文件的静态访问：/files/<日期>/<文件名>
settings.upload_dir.mkdir(parents=True, exist_ok=True)
app.mount("/files", StaticFiles(directory=str(settings.upload_dir)), name="files")

# 文档静态资源（Swagger UI 本地化，不依赖 CDN）
app.mount("/static", StaticFiles(directory=str(Path(__file__).resolve().parent / "static")), name="static")

# 自建 /docs：样式与脚本都指向本地文件，断网/国内网络也能打开
SWAGGER_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>%(title)s · API 文档</title>
  <link rel="shortcut icon" href="/static/swagger/favicon-32x32.png">
  <link rel="stylesheet" href="/static/swagger/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="/static/swagger/swagger-ui-bundle.js"></script>
<script>
  window.ui = SwaggerUIBundle({
    url: "/openapi.json",
    dom_id: "#swagger-ui",
    deepLinking: true,
    persistAuthorization: true,
    displayRequestDuration: true,
    presets: [SwaggerUIBundle.presets.apis],
    layout: "BaseLayout"
  });
</script>
</body>
</html>
"""


@app.get("/docs", include_in_schema=False, response_class=HTMLResponse)
def custom_docs() -> str:
    return SWAGGER_HTML.replace("%(title)s", app.title)

# 可选：STATIC_DIR 填了 public 绝对路径时，让 FastAPI 直接托管整站（含 index.html）
_site_dir = Path(settings.static_dir) if settings.static_dir else None
if _site_dir and _site_dir.is_dir():
    app.mount("/", StaticFiles(directory=str(_site_dir), html=True), name="site")
    log.info("已挂载静态站点：%s", _site_dir)
else:
    @app.get("/", include_in_schema=False)
    def index() -> dict:
        return {
            "success": True,
            "message": "FastAPI 学习 API 已启动",
            "docs": "/docs",
            "health": "/api/health",
        }
