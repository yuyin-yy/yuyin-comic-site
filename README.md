# 余音的小破站 · 漫画索引

在线入口：[https://yuyin.gay](https://yuyin.gay)

个人维护的漫画索引站点。整理国漫、日漫与韩漫的连载进度、评分、简介与章节入口，
**阅读跳转到原站，本站不存储任何漫画内容**。

> A self-hosted **manga / comic index** for Chinese, Japanese and Korean comics.
> It tracks serialization progress, ratings, synopsis and chapter links.
> Reading opens on the original site — this project hosts no comic content.

关键词：漫画索引 · 追漫 · 国漫 · 日漫 · 韩漫 · manga index · comic library · self-hosted · web scraper

前后端都是手写的：前端不使用框架（原生 JS + CSS），后端 Node.js + MySQL，
数据管线用 Python（抓取、封面本地化、每日自动更新）。

## 功能

**浏览**

- 作品索引：按题材、地区、受众、连载状态、评分筛选，支持关键词搜索
- 排行榜：人气榜 / 评分榜 / 更新榜，每日刷新名次并记录变化
- 最近更新：插画轮播 + 封面球（可拖动旋转，滚轮摊平成网格）
- 作品详情：封面 3D 倾斜、章节目录、相关推荐

**账号**

- 注册 / 登录（图形验证码 + 限流，JWT 鉴权）
- 个人资料：用户名、简介、生日滚轮、头像上传
- 收藏同步：收藏列表跟随账号，换设备可见

**管理与运维**

- 后台：数据导入、用户管理、收藏统计、更新日志查看
- 每日 04:30 自动更新：抓取 → 封面本地化 → 重建静态数据 → 入库 → 榜单 → 日志归档
- 数据质量：封面 404 的作品自动拉黑，不再抓取
- 日志只保留 7 天，更早的并入归档文件

## 技术栈

| 层 | 选择 |
|---|---|
| 前端 | 原生 JavaScript（无框架）、CSS 变量 + 分层样式表、IntersectionObserver 懒加载 |
| 服务 | Node.js + Express（静态托管 + REST API） |
| 数据 | MySQL 8（作品 / 用户 / 收藏 / 元信息） |
| 鉴权 | JWT（HS256）+ bcrypt |
| 数据管线 | Python 3 + Scrapling / curl_cffi（指纹伪装）、Pillow（封面压缩） |
| 备选后端 | FastAPI（查询接口与运维任务，与 Node 共用同一套表） |
| 部署 | PM2 + Caddy / Nginx 反代，可选 Docker Compose |

## 目录结构

```
public/            前端静态站点
  css/             分层样式（base / layout / components / pages / 响应式）
  js/              core（工具）/ ui（导航、卡片、页脚、站娘）/ pages（各页逻辑）
  imgs/            站内插画与封面
routes/            Node API 路由（认证、资料、收藏、后台）
lib/               校验、鉴权、数据库、图片头解析、内容审核
server.js          静态托管 + API 入口
api/               FastAPI 应用（查询、数据管线、任务调度）
tools/             抓取、封面本地化、数据构建、日志归档、截图验收
data/              作品原始数据、ID 映射、审核词表、黑名单
deploy/            部署脚本、PM2 配置、反代配置、建表 SQL
```

## 本地运行

需要 Node.js 18+ 与 MySQL 8。

```bash
npm install

# 配置：复制模板后填写数据库与密钥
cp .env.example .env

# 建表
mysql -u root -p < deploy/users.sql

npm start           # http://localhost:3000
```

没有数据库时静态站点仍可访问，`/api/*` 返回 503。

## 数据更新

```bash
python tools/update_recent.py --limit 50   # 抓取最近更新
python tools/localize_covers.py             # 封面下载到本地
python tools/build_data.py                  # 生成前端静态数据

# 写入数据库（在 api/ 下执行，需要 api 的虚拟环境）
cd api && python -c "from app.services.comics import import_from_json; print(import_from_json())"
```

抓取脚本带请求节奏控制与风控冷却，单轮约数百部。
封面下载失败（HTTP 404）的作品会写入 `data/blacklist.json`，后续不再抓取。

## 部署

见 `DEPLOY.md`。要点：

- 静态站点与 API 同进程（Node 监听本地端口，反代对外）
- `.env`、`sql.env` 不入库，生产环境必须覆盖 `JWT_SECRET`
- 数据抓取默认**暂停**：cron 仍调用 `tools/server_daily_update.sh`，但脚本先读 `data/update-control.json`，未开启则直接跳过。可在后台「数据导入」里切换开关，或手动点「更新最近（增量）」「全量回刷」执行一次

## 免责声明

本站为个人学习项目，不提供、不存储、不代理任何漫画内容。
所有作品的版权归原作者与原发布平台所有，阅读入口指向原站。
如有侵权，请联系删除。

收录信息来自公开页面，仅用于索引与检索。
