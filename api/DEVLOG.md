# DEVLOG · api/（FastAPI 学习项目）

> 记录每次做了什么、为什么这么做、验证结果。追加式，不覆盖历史。

---

## 2026-11-28 · 初始化框架（五个落点全部落地）

### 背景

需求：按"五个落点"搭一个可运行的 FastAPI 骨架，模块化、带注释、有记录；**只本地运行，不改动网站**。

### 本次创建的文件与职责

| 文件 | 职责 | 备注 |
|---|---|---|
| `api/requirements.txt` | 依赖清单 | fastapi / uvicorn / pydantic-settings / SQLAlchemy / PyMySQL / bcrypt / PyJWT / python-multipart / APScheduler |
| `api/.env.example` | 配置模板 | 含 DB_URL、JWT_SECRET、上传上限、三个安全开关 |
| `api/start.bat` | Windows 一键启动 | 首次自动建 venv、装依赖、复制 .env |
| `app/main.py` | 应用入口 | 中间件、路由挂载、`/files` 静态、可选整站托管、lifespan 启停调度器 |
| `app/core/config.py` | 配置层 | 单例 `settings`，路径常量 `API_ROOT` / `PROJECT_ROOT` |
| `app/core/db.py` | 数据访问基础 | 同步 SQLAlchemy 引擎（pool_pre_ping / pool_recycle），`conn()` / `tx()` / `db_ok()` |
| `app/core/security.py` | 鉴权 | bcrypt 哈希、JWT 签发解析、`current_user` / `optional_user` / `admin_guard` |
| `app/core/errors.py` | 错误处理 | HTTPException→`{success,message}`；422 附字段；500 统一文案 |
| `app/core/rate_limit.py` | 限流 | 内存固定窗口，语义对齐 Node 版（10 次/分/IP） |
| `app/core/registry.py` | 任务登记 | 生成 task_id、守护线程执行、状态与输出可查（保留最近 100 条） |
| `app/core/scheduler.py` | 定时任务 | APScheduler；默认挂 `daily-health`（每天 03:00） |
| `app/schemas/auth.py` | 认证模型 | 用 `Field(pattern=...)` 替代手写正则 |
| `app/schemas/favs.py` | 收藏模型 | `add` / `remove` 增量同步 |
| `app/schemas/ops.py` | 运维模型 | 脚本信息、任务、定时作业、上传结果 |
| `app/services/users.py` | 用户数据 | 参数化 SQL，禁止字符串拼接 |
| `app/services/favs.py` | 收藏数据 | `INSERT IGNORE` + 批量 `DELETE ... IN :ids`（expanding bindparam） |
| `app/services/scripts.py` | 脚本白名单 | 默认 dry-run；只有 `ALLOW_WRITE_SCRIPTS=true` 才执行危险脚本 |
| `app/services/uploads.py` | 文件落盘 | 后缀白名单、大小限制、UUID 文件名、目录穿越防护 |
| `app/routers/health.py` | ① 健康检查 | 回显 db / uptime / version |
| `app/routers/auth.py` | ① 注册登录 | 统一"用户名或密码错误"；429 限流 |
| `app/routers/favs.py` | ① 收藏接口 | 语义与线上一致 |
| `app/routers/ops.py` | ②③ 管线与任务 | 两个 router，/docs 里两个标签 |
| `app/routers/files.py` | ④ 上传 | 上传/列表/删除 |

### 关键决策与理由

1. **同步 SQLAlchemy 而非异步**：单机低并发，同步调试成本低；避免"async 里调同步驱动阻塞事件循环"这一常见坑。高并发需求出现再换 `asyncmy`。
2. **自写内存限流而非引 slowapi**：依赖更少、行为与 Node 版一致，便于对照学习；已注明多 worker 场景的局限。
3. **任务用内存登记表而非 BackgroundTasks 单用**：BackgroundTasks 无法查询进度；登记表补上 `task_id → 状态/输出` 的可观测性。
4. **脚本默认 dry-run**：`build_data.py` 会重写 `public/js/data.js`，学习阶段不允许误触；用配置开关显式放开。
5. **上传落在 `api/storage/uploads`**：与 `public/` 隔离，保证练习过程不改变线上静态资源。
6. **错误格式统一**：保持 `{success, message}`，前端无需改动；422 额外带 `errors` 便于调试。
7. **路由/服务/核心三层**：`routers` 只做参数与鉴权，`services` 只做业务与 SQL，`core` 只做基础设施。

### 验证记录（2026-11-28 14:03 实测，本机 Windows + Python 3.13.14）

| 项目 | 结果 | 证据 |
|---|---|---|
| 依赖安装 | ✅ | fastapi 0.165.0 / uvicorn 0.54.0 / SQLAlchemy 2.1.9 / pydantic 2.14.4 / PyMySQL 1.2.4 / bcrypt 4.3.0 / PyJWT 2.15.1 / APScheduler 3.11.3 |
| 应用启动 | ✅ | `uvicorn app.main:app --port 8000`，无报错 |
| `GET /api/health` | ✅ 200 | `{"success":true,"db":"down","uptime":8,"version":"0.1.0"}`（本机未配库，down 为预期） |
| `GET /docs` | ✅ 200 | Swagger UI 正常渲染，四个标签齐全（截图见 `api/docs-preview.png`） |
| 未登录 `GET /api/favs` | ✅ 401 | 鉴权依赖生效 |
| `GET /api/ops/scripts` | ✅ | 返回 3 个脚本，`build-data` 的 `will_run=false`（dry-run 生效） |
| 后台任务 | ✅ | `POST /api/ops/scripts/self-check/run` → task `17a1a645db5a`，状态 running→success，输出 `python 3.13.14 / Windows-11` |
| 定时作业 | ✅ | `daily-health`，next_run `2026-11-29 03:00:00+08:00` |
| 参数校验 | ✅ 422 | 返回 `参数校验失败：username String should have at least 3 characters` + `errors` 明细 |
| 文件上传 | ✅ | 上传 63,246 字节 webp → `/files/20261128/xxx.webp` 访问 200（测试文件已清理） |

### 过程中遇到的三个问题（已解决，值得记住）

1. **pip 装不上包**：shell 里存在 `HTTP_PROXY/HTTPS_PROXY`（本地代理），pip 走代理取不到索引 →
   解决：`env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy pip install -i https://pypi.org/simple -r requirements.txt`。
2. **`/docs` 白屏**：框架默认从 jsdelivr 拉 Swagger 资源，本机直连该 CDN 不通 →
   解决：从 npmmirror 下载 `swagger-ui-dist@5.17.14`，只取 css/js/favicon 放入 `app/static/swagger/`，自建 `/docs` 路由指向本地文件。
3. **FastAPI 0.165 移除了 `swagger_js_url` 等构造参数**（报 `unexpected keyword argument`）→
   解决：`docs_url=None` + 自写 HTMLResponse 的 `/docs` 路由，版本升级不再受影响。

### 已知限制

- 任务历史与限流计数都是进程内内存，重启丢失；多 worker 不共享。
- 未做 Alembic 迁移（表结构沿用现有 SQL 脚本）。
- 管理类接口默认无鉴权（`REQUIRE_ADMIN=false`），**不得直接暴露公网**。
- 未接入真实抓取脚本（依赖 Scrapling 与网络环境），仅做白名单占位。

### 下一步

1. 增加 `/api/comics` 系列只读接口（读取 `public/js/data.js`），练手 Pydantic 响应模型
2. 把任务结果落盘（`api/storage/tasks/*.json`），重启后仍可查
3. 若要上服务器：加 Nginx 反代 + `REQUIRE_ADMIN=true` + 独立子域名，再考虑开放

---

## 2026-11-28（下午）· 内容接口化：漫画数据入库，前端改为接口驱动

### 需求

站点原本是纯静态（`data.js` + `data-detail.js`）。目标：页面内容由 API 提供，抓取到新数据入库后刷新即生效；收藏仍跟用户走。

### 设计决策

1. **漫画数据全局表，不跟用户走**：590 部对所有访客相同，按用户复制会浪费空间且无法统一更新；`favorites` 只存 `(user_id, comic_id)`。
2. **应用内 id 稳定**：`comics.src_id` 唯一，重新导入按 `src_id` 更新，`comics.id` 不变 → 已收藏的 `comic_id` 不会失效。
3. **前端零重写**：新增 `store.js` 请求 `/api/comics/bootstrap`，用 `YY.setData()` 原地替换 `YY.data`（数组引用不变），各页面模块不改逻辑；接口失败回退 `data.js`。
4. **一次性引导包**：列表 + 详情（含 8084 章）合计 721KB，gzip 后 232KB，一次请求换取“页面同步渲染”；规模化后再拆列表/详情两接口。

### 本次新增/修改

| 文件 | 内容 |
|---|---|
| `deploy/comics.sql` | `comics` 表（19 字段 + JSON 标签/章节 + 索引 + src_id 唯一） |
| `api/app/schemas/comics.py` | ComicItem / ComicDetail / ComicPage / BootstrapOut / MetaOut |
| `api/app/services/comics.py` | `import_from_json()` 幂等导入、`bootstrap()`、`query()`（过滤+白名单排序）、`get_one()`、`meta()` |
| `api/app/routers/comics.py` | `GET /api/comics`、`/api/comics/bootstrap`、`/api/comics/{id}`、`/api/meta` |
| `api/app/routers/ops.py` | `POST /api/ops/comics/import`（后台任务） |
| `api/app/services/scripts.py` | 白名单新增 `import-comics`（写库不写文件） |
| `api/app/core/scheduler.py` | 新增 `daily-comics`（每日 03:10 检查数据量） |
| `api/app/main.py` | 挂载 comics 路由 + `GZipMiddleware` |
| `public/js/store.js` | **新增**：接口优先、静态回退、`?src=static` 强制静态 |
| `public/js/core.js` | 新增 `YY.setData()`（原地替换数据与详情表） |
| `public/js/app.js` | 启动改为 `store.load().then(start, start)` |
| `public/*.html`（7 个） | 在 `app.js` 前插入 `store.js` |

### 验证记录（2026-11-28 15:0x 实测）

| 项目 | 结果 |
|---|---|
| 建表 + 授权 | ✅ `comics` 表创建，`comic` 账号获 SELECT/INSERT/UPDATE/DELETE（仅该表） |
| 导入 | ✅ `inserted=590`，库内 590；状态分布 连载中 427 / 已完结 163 |
| `GET /api/meta` | ✅ total 590、地区分布、Top 题材（恋爱 173…） |
| `GET /api/comics?tag=恋爱&page_size=3` | ✅ total 173、58 页、按热度排序正确 |
| `GET /api/comics/1` | ✅ 含简介与 341 话目录 |
| `GET /api/comics/bootstrap` | ✅ 721,479 字节 / gzip 232,357 字节 / 2.1s（经 SSH 隧道连远程库） |
| 前端切换 | ✅ 8000 页面 `data-source=api`、`YY.data.length=590`、详情 desc 可用 |
| 静态回退 | ✅ 3000（Node 无此接口）自动回退 `data.js`，页面正常 |
| 数据实时性 | ✅ 直接 UPDATE 某部章节名 → 接口立即返回新值 → 已还原 |
| 页面渲染 | ✅ 首页/分类/排行/最近更新/详情/我的追漫 六页截图正常 |

### 待办

- `bootstrap` 2.1s 偏慢（远程库 + 8084 章序列化）；上线前应加内存缓存或拆接口
- 线上仍是 Node + 静态 data.js：若发布 `store.js` 而线上无 `/api/comics/*`，会 404 后回退静态（不炸，但无收益）——切换需连 FastAPI 一起部署
- 封面图仍是 `public/imgs/covers2` 静态文件，未走 ④ 上传接口

---


## 2026-11-28 · 上线与数据一致性

### 部署

- 新增 `deploy/ecosystem-api.config.js`（pm2 托管 uvicorn）与 `deploy/deploy-api.sh`（一键发布）。
- 服务器 `/var/www/comic/api`：Python 3.10.12 + venv，FastAPI 0.162.5；pm2 名称 `comic-api`。
- `.env`：`ENABLE_SCHEDULER=false`（避免与本地重复导入）、`REQUIRE_ADMIN=false`（仅本机可访问）、`ALLOW_WRITE_SCRIPTS=false`、`STATIC_DIR=` 留空（静态仍由 Node 托管）。
- Node `server.js` 增加只读反代 `/api/comics*`、`/api/meta`，失败返回 503，前端 `store.js` 回退静态。

### 修复

- `_item()` 增加 `chapterNo`，并补进 `ComicItem` 模型——否则会被 `response_model` 过滤，卡片“更新至第 N 话”失效。
- `import_from_json()` 支持按 `data/id_map.json` 写入显式 id（新作品不再依赖自增顺序）。
- 新增 `sync_ids.py`：把已有 279 条错位 id 对齐到前端编号（两阶段避免主键冲突）。

### 验证

| 项 | 结果 |
|---|---|
| 线上 `/api/health` | `{"success":true,"db":"up"}` |
| 线上 `/api/comics/bootstrap` | 690 部 / 864KB / gzip 275KB / 0.87s |
| 首页数据源 | `data-source=api`、`YY.data=690` |
| 最近更新页 | 今天 12 部、2026-11-28 |
| 登录 / 收藏回归 | 错误密码 401、未登录收藏 401 |
| id 一致性 | `sync_ids.py --dry-run` → 需要调整 0 条 |

### 待办

- 100 部新作品缺 region/audience 与评分（源站不提供），地区筛选暂不可见；
- bootstrap 275KB(gzip) 可加 ETag 或拆成列表/详情两段；
- `/api/ops`、`/api/files` 目前只在服务器本机可用（未反代），需要时走 SSH 隧道访问。
