# api/ · FastAPI 学习项目

> 以「余音的小破站」为参照的 FastAPI 练习工程。**本地运行、独立端口 8000、不修改 `public/` 任何文件、不参与线上部署。**

## 1. 五个落点在这里怎么落地

| 落点 | 目录/文件 | 你能做的事 | 对应接口 |
|---|---|---|---|
| ① 全部 /api/* 接口 | `app/routers/{health,auth,favs,comics}.py` | 站点接口 + 漫画内容接口（列表/详情/统计/引导包） | `GET /api/health`、`/api/register`、`/api/login`、`/api/me`、`/api/favs`、`POST /api/favs/sync`、`GET /api/comics`、`/api/comics/{id}`、`/api/comics/bootstrap`、`/api/meta` |
| ② 数据管线管理面 | `app/routers/ops.py` + `app/services/scripts.py` | `import-comics` 把 JSON 导入数据库；`build-data` 重建静态 data.js（默认 dry-run） | `GET /api/ops/scripts`、`POST /api/ops/scripts/{name}/run`、`POST /api/ops/comics/import` |
| ③ 后台任务/定时任务 | `app/core/registry.py` + `app/core/scheduler.py` | 任务状态可查；每日 03:00 健康检查、03:10 漫画数据量检查 | `GET /api/ops/tasks`、`GET /api/ops/tasks/{id}`、`GET /api/ops/scheduler/jobs`、`POST /api/ops/scheduler/jobs/{id}/run` |
| ④ 文件上传 | `app/routers/files.py` + `app/services/uploads.py` | 白名单后缀、大小限制、随机文件名、防目录穿越 | `POST /api/files/upload`、`GET /api/files/`、`DELETE /api/files/{day}/{name}` |
| ⑤ 自动文档 | `app/main.py` 的 `description` + `openapi_tags` | 打开 `/docs` 即可交互式调接口（资源已本地化，不依赖 CDN） | 浏览器访问 |

### 数据模型（重要设计）

| 表 | 归属 | 说明 |
|---|---|---|
| `comics` | **全局共享** | 590 部作品的元数据 + 简介 + 章节目录；所有访客看到的都一样，不按用户复制 |
| `users` | 账号 | 登录凭据（bcrypt 哈希） |
| `favorites` | **跟用户走** | `(user_id, comic_id)` 唯一，记录“谁收藏了哪部”；`comic_id` 引用 `comics.id` |

> 为什么漫画数据不跟用户走：590 部 × 每个用户会浪费空间，且数据更新时无法统一维护。
> 正确关系是“内容全局、收藏按用户”，这也是所有内容型站点的通用做法。

### 前端如何吃到接口数据

`public/js/store.js` 在页面启动时请求 `/api/comics/bootstrap`，成功后用 `YY.setData()` **原地替换** `YY.data` 与详情表——页面模块完全不用改；接口失败自动回退到页面已引入的 `data.js`，站点不会白屏。`?src=static` 可强制使用静态数据对照。

## 2. 目录结构

```
api/
├─ app/
│  ├─ main.py                 # 入口：中间件、路由挂载、静态文件、生命周期
│  ├─ core/                   # 基础设施（与业务无关，可复用）
│  │  ├─ config.py            # 配置（读 api/.env）
│  │  ├─ db.py                # SQLAlchemy 引擎与连接上下文
│  │  ├─ security.py          # bcrypt / JWT / 鉴权依赖
│  │  ├─ errors.py            # 统一错误响应 {success, message}
│  │  ├─ rate_limit.py        # 内存限流依赖
│  │  ├─ registry.py          # 任务登记表（状态可查询）
│  │  └─ scheduler.py         # APScheduler 定时作业
│  ├─ schemas/                # Pydantic 模型（请求/响应）
│  ├─ services/               # 业务与数据访问（不处理 HTTP）
│  └─ routers/                # 路由（只做参数、鉴权、调服务）
├─ storage/uploads/           # 上传文件落盘（不入库）
├─ requirements.txt
├─ .env.example               # 配置模板
└─ start.bat                  # Windows 一键启动
```

**分层原则**：`routers → services → core`，反向不引用。这样换数据库、换鉴权方式时只改一层。

## 3. 快速开始

```bash
cd "D:/OneDrive/桌面/余音的小破站AI版/api"

# 首次：建虚拟环境 + 装依赖（约 1-2 分钟）
python -m venv .venv
source .venv/Scripts/activate
pip config set global.index-url https://pypi.tuna.tsinghua.edu.cn/simple
pip install -r requirements.txt

# 配置
cp .env.example .env
# 编辑 .env：至少填 DB_URL 的密码、JWT_SECRET

# 启动
uvicorn app.main:app --reload --port 8000
```

打开 <http://127.0.0.1:8000/docs>。

> 文档页的 Swagger 资源已本地化到 `app/static/swagger/`，**不依赖外网 CDN**，断网也能打开。
> 实际渲染效果见 `api/docs-preview.png`。

Windows 也可以直接双击 `start.bat`（首次会自动装依赖）。

## 4. 连数据库的两种方式

**方式 A：本地库（推荐入门）**

```bash
# 用 DBeaver 在你本机 MySQL 里执行两个建表脚本（与线上结构一致）
#   deploy/users.sql
#   deploy/favorites.sql
# 然后建账号
CREATE USER IF NOT EXISTS 'comic'@'localhost' IDENTIFIED BY '本地密码';
GRANT SELECT, INSERT, UPDATE, DELETE ON yuyin_comic.* TO 'comic'@'localhost';
```

`.env` 里填 `DB_URL=mysql+pymysql://comic:本地密码@127.0.0.1:3306/yuyin_comic?charset=utf8mb4`

**方式 B：SSH 隧道连服务器库（只读练习，更接近真实数据）**

```bash
ssh -N -L 13306:127.0.0.1:3306 103.236.89.123
```

`.env` 里把端口改成 `13306`。**练习阶段建议只用 GET 接口**，不要在本地跑注册/收藏写入，避免和线上数据混在一起。

> 两种方式都不用改任何线上配置；数据库只监听 127.0.0.1，外部无法直连。

## 5. 安全边界（默认配置是保守的）

| 开关 | 默认 | 含义 |
|---|---|---|
| `ALLOW_WRITE_SCRIPTS` | `false` | `build-data` 等会写文件的脚本只返回 dry-run 命令，不真正执行 |
| `REQUIRE_ADMIN` | `false` | ②③④ 类接口本地放行；一旦把 8000 暴露公网，必须改 `true` |
| `MAX_UPLOAD_MB` | `5` | 上传大小上限 |
| 上传后缀 | webp/jpg/jpeg/png/gif | 白名单校验，拒绝其他类型 |
| 上传路径 | `api/storage/uploads/` | 落在 `public/` 之外，不会影响线上静态资源 |

## 6. 与 Node 版的字段兼容性

- 成功响应保持 `{"success": true, ...}`
- 失败响应 `{"success": false, "message": "..."}`
- 校验失败为 422，`message` 里带字段名，另附 `errors` 明细
- 登录返回 `{success, message, token, user}`，字段名与 Node 版一致
- **bcrypt 哈希可直接校验**；`JWT_SECRET` 相同则两边 token 互通

## 7. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `pip` 报 `No matching distribution found` | shell 里设置了 `HTTP_PROXY/HTTPS_PROXY`，pip 走代理取不到索引 | 用 `env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy pip install -i https://pypi.org/simple -r requirements.txt`（Git Bash）；或在「系统属性 → 环境变量」里去掉代理 |
| `db: down` | `.env` 里 DB_URL 写错 / MySQL 没启动 | 先用 DBeaver 确认能连，再检查 URL 编码（密码里 `@` 需转义为 `%40`） |
| 422 且提示字段错 | Pydantic 校验未通过 | 看 `message` 里的字段名，或打开 `/docs` 看模型约束 |
| `ModuleNotFoundError: app` | 不在 `api/` 目录下启动 | `cd api` 后再 uvicorn |
| `/docs` 打不开 | 端口被占用 | 换 `--port 8001` |
| 上传大文件报 413 | 超过 `MAX_UPLOAD_MB` | 调大配置或压缩图片 |
| 定时任务没运行 | 未装 APScheduler 或开关关闭 | 看启动日志 `定时任务已启动` |

## 8. 下一步（建议顺序）

1. 用 `/docs` 把 ① 的接口全部跑一遍（无需写前端）
2. 做练习：给 `/api/comics/{id}` 加接口，数据直接读 `public/js/data.js`
3. 打开 `ALLOW_WRITE_SCRIPTS=true`，试一次 `build-data`（先 `git stash` 保住工作区）
4. 把 `tools/scrape_scrapling.py` 也做成白名单任务（需网络与反爬依赖，谨慎）
5. 熟练后再考虑是否把线上 3000 的 Node 服务替换为 FastAPI——**在此之前不要把 8000 暴露公网**

---

## 9. 线上部署（2026-11-28 起）

线上拓扑（NAT 未改动，浏览器仍只访问 3000）：

```
浏览器 → 103.236.89.123:46974 → Node 3000（静态 + 登录/收藏）
                                   └─ 反代 /api/comics*、/api/meta → FastAPI 8001（仅本机）
                                                                       └─ MySQL 3306
```

| 项 | 值 |
|---|---|
| 代码位置 | `/var/www/comic/api` |
| 虚拟环境 | `/var/www/comic/api/.venv`（Python 3.10.12 / FastAPI 0.162.5） |
| 配置 | `/var/www/comic/api/.env`（复用站点 JWT_SECRET 与 `comic` 口令） |
| 进程 | pm2 `comic-api`，`127.0.0.1:8001`，内存上限 320MB |
| 对外暴露 | **无**（ufw 未开 8001；Node 代理也不转发 `/api/ops`、`/api/files`） |

首次安装：

```bash
apt-get install -y python3.10-venv
cd /var/www/comic/api && python3 -m venv .venv
./.venv/bin/pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
cd /var/www/comic && pm2 start deploy/ecosystem-api.config.js && pm2 save
```

以后发布（只改 API 时）：

```bash
DEPLOY_HOST=103.236.89.123 DEPLOY_PORT=43019 bash deploy/deploy-api.sh
```

两个开关的含义：

- `COMIC_API=off`（写在站点 `/var/www/comic/.env`）→ Node 不再代理，整站回到纯静态 `data.js`；
- `pm2 stop comic-api` → 前台自动回退静态，页面不白屏，只是数据不再实时。
