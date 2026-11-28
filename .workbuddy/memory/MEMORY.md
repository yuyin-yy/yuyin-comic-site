# 项目长期约定 · 余音的小破站

## 技术栈
- 静态前端（无框架、无 jQuery/Bootstrap）+ Express 4 + MySQL(users 表) + JWT + bcryptjs。
- 启动：`npm start` → http://localhost:3000 （同时托管静态站点与 /api/*）。

## 前端目录（v4，七页 + 分层）
```
public/
├─ css/
│  ├─ base.css         设计变量 + 重置 + 容器/工具类
│  ├─ layout.css       导航（无下拉菜单）、移动抽屉、页脚（两栏：说明 + 联系声明）
│  ├─ components.css   按钮、区块标题、卡片、榜单面板、站娘、Toast、进场动画
│  ├─ pages.css        首页 Hero/两栏、详情页、登录页（唱片）、我的追漫
│  ├─ filter.css       分类页：暗色页头 + 五行筛选卡片 + 分页
│  ├─ rank.css         排行榜：三栏（冠军海报/榜单表/题材与说明）
│  ├─ updates.css      最近更新：3 秒轮播 + 本周热门 + 季度内列表 + 更早卡片墙
│  ├─ orb.css          封面球：舞台/卡片/标题/提示条（含自己的断点）
│  └─ responsive.css   断点 1180 / 1080 / 900 / 720 / 460（+359）
├─ js/
│  ├─ core.js          命名空间 YY：DOM/转义/参数/收藏/登录态/Toast/图标/fmtHeat
│  ├─ data.js          全部作品数据（由 tools/build_data.py 生成，勿手改）
│  ├─ ui/nav.js        导航 + 搜索联想 + 随机一部 + 抽屉 + 登录态
│  ├─ ui/footer.js     页脚（站点说明 + 联系声明，不放分类/题材链接）
│  ├─ ui/card.js       卡片/网格/榜单/追漫按钮/滚动进场
│  ├─ ui/orb.js        首页「最近更新」封面球（拖动旋转 / 滚轮摊平成网格）
│  ├─ ui/tilt.js       详情页「主封面」：3D 倾斜 + 跟随光泽（银框）
│  ├─ ui/mascot.js     左下角站娘：表情按钮收起弹出、打字机气泡、台词池
│  ├─ pages/*.js       home / category / rank / updates / detail / auth / my
│  └─ app.js           按 body[data-page] 分发，加载公共组件
└─ index.html / category.html / rank.html / updates.html / index02.html / Login.html / my.html
```
- 导航顺序：首页 / 分类 / 排行榜 / 最近更新 / **罗生门** / 我的追漫（「全部漫画」页已删除，由分类页取代）。
- 详情页**左侧主封面**（`.detail-cover`）是银框 + 3D 倾斜：`ui/tilt.js` 写 `--gx/--gy`
  与 transform，样式在同名规则（`pages.css` 详情页段）。银框由 `padding: var(--frame)` +
  金属渐变背景撑出来，`--frame` 桌面 10 / ≤900 8 / ≤720 6。
  底部「相关推荐」卡片保持原样（之前误加在这批 `.card` 上，已撤）。
- 首页底部「最近更新」是一颗封面球（`YY.orb`）：拖动旋转，滚轮或标题右侧的分段按钮摊平成网格；
  平铺只铺 4 行（窄屏 6 行），多出来的封面原地淡出。调球体看 `js/ui/orb.js` 顶部常量与 `layout()`。

## 罗生门模块（public/gate/，2026-11-08）
独立成块，不按分层拆：`index.html` + `gate.css` + `gate.js` + `gate-fx.js` + `img/`（1440 / 800 两档）。
不引 nav/footer/core.js，只读 `window.COMICS`；落地跳 `../index02.html?id=`。
- 页面是整屏插画 + 一扇门：门页 = 同一张底图裁下门那块，`background-position`
  必须减**整图在视口里的原点**（不是门的坐标），否则窄屏整块错位。
- 门框比例常量在 `gate.js` 顶部 `DOOR`（原图 1600×1000 上量：704,365→908,778）。
- 无站内导航，只有一个「返回站点」；顶部 `.gate-top` 的点击不参与推门。
- 导航 6 项后在 1081~1140 会挤，`responsive.css` 开头用 1140 提前收抽屉。

### 光尘层 gate-fx.js（Canvas 2D，桌面约 1300 / 手机约 600 颗）
`<canvas class="gate-fx">` 放在 `.gate-world` 里门之后（跟推镜一起缩放），
`pointer-events:none`。`GateFx.setDoor(门矩形)` / `GateFx.burst()` 由 `gate.js` 调，
另有 `GateFx.debug(k)` 吐某层每颗坐标（含 `orb` / `lite`）用于核对。十一类粒子：
1 天空浮尘 / 2 水面碎光 / 3 门缝光尘 / 4 大虚焦光斑 / 5 水面波纹 / 6 门框柔光 /
7 水面波光带 / 8 天空流雾 / 11 球面尘粒 / 12 沿轨道的光弧 / 13 落向球心的流星。
- **必须分两遍画**：柔光 + 尘云（4/5/6/7/8/11/12/13）用 `lighter`，
  实点（1/2/3）用 `source-over`。全用加光时暖色会被顶成纯白。
- 贴图：`dot`（实心核大，小点用）/ `halo`（柔，大光斑用）/ `bar`（128×24 横向羽化，
  光弧用）/ `spark`（白芯 + 一圈饱和青蓝，尘粒用）。
- **绕门的球形尘云（2026-11-14 二次改版，取代平面椭圆吸积盘）**：
  `addOrb(尘, 弧, 流星)`。每颗存 `rad / ci,si,cn,sn`（轨道倾角与升交点的三角值），
  每帧算 xyz 再透视投影：`persp = ORB_DIST/(ORB_DIST - z)`（`ORB_DIST = 4.2`），
  `p.sc = persp*(0.8+0.35*dep)`、`p.al *= 0.55+0.45*dep`。
  球的半径 `sg.rx = min(door.h*0.56, W*0.44)`、`sg.ry = rx*1.04`。
  倾角取法：球面上均匀挑法线（`ny` 均匀、`ph` 均匀）→ `ci=ny, si=√(1-ny²),
  cn=sin ph, sn=cos ph`。**倾角一集中，所有轨道就共面，投影还是那个平面圈。**
- **径向呼吸必须写成乘**：`rad = p.rad*(1+sin(...)*rsw)`。写成 `p.rad += sin(...)`
  是把正弦当速度积分，振幅会累积到 `rsw/(rsp*dt)` 倍 —— 实测粒子漂到 1.8 个球半径。
- 九成粒子贴在外壳（`rad 0.94~1.04`），一成散在球内当体积。球面投影天然「边缘密、
  中间疏」，轮廓才立得住；内部粒子给多了就糊成一颗星团。
- **暗球托底**：径向渐变「中心浅、0.84R 最深（0.46）、边缘收到 0」。中间留浅是
  为了不糊死那扇门。暗点只在外圈撒 150 颗、alpha ≤0.05 —— 稍重一点门板上就是灰斑。
- **轮廓光不能画成一根连续亮线**：会立刻被读成玻璃泡。改成 26 段抖动 + 随机丢 18%
  的大柔光（blur 13），再沿轮廓撒 300 颗小尘点。
- `addColorStop` 的偏移只认 0~1：渐变半径直接给到 1.26R，色标按比例换算；
  `ORB_PAD = 1.3` 必须大于 1.26，否则离屏贴图外沿会被裁出硬边。
- `waterTop()` 按门反推 `door.y + door.h*0.654`（门顶 0.365 / 门底 0.778 / 建筑下沿 0.635）。
- 速度单位是 **px/秒**；另有全局气流 `skyWind()` / `waterFlow()` 给所有粒子共享。
- **新粒子一定要带 `sw/swp`**：`Math.sin(time*undefined)` 得 NaN，`drawImage` 静默不画。
- 天空浮尘**不再上浮**（`vy` 改成 ±2.5）：满屏白点朝上走会被读成雪/灰尘。
- 手机 `lite = 掉帧 || W <= 720`；掉帧兜底：头 45 帧平均 >26ms 降 DPR 到 1 并减粒子。
  `prefers-reduced-motion` 下 CSS `display:none` + 脚本不启动。
- **`sizeCanvas` 不能只信 `canvas.clientWidth`**：CSS 未生效时它返回内在宽度 300
  （不是 0），`|| innerWidth` 兜底救不到，画布会按 300×150 建起来再被拉伸。
  小于视口九成一律不认。`setDoor` 可能比本文件先跑（`window.GateFx` 还没定义），
  所以要有 `hasDoorParts` 补建 + dispatch resize 兜底。

### 会飘的背景 gate-flow.js（2026-11-09）
WebGL 单 quad，重画同一张 `.gate-art`，只做 UV 位移，不引 three.js。
天空区按 `smoothstep(0.30,0.52,lum)` **只推亮的部分**（云），深色木框不动；
水面区 `smoothstep(0.61,0.73,y)` + 两层高频波纹。DPR 上限 1.5，`document.hidden` 暂停，
`webglcontextlost` 摘 `.is-on` 退回静态图；`?fx=0` / 减少动效 / 无 WebGL 直接不启动。
验收用帧间差分：天空 5.41 / 水面 9.61 / 建筑 0.28，深色结构 IoU 0.729（偏移 0,0）。

## 最近更新轮播（2026-11-09 改版）
- 8 张站内插画在 `public/imgs/banner/art-01…08.webp`，每张两档（1600 / 900，q82）。
  换图按同样命名丢进去，只改 `js/pages/updates.js` 顶部的 `ART_N`。
- 首屏只加载第一张（129KB）；其余是 `data-src`，`warm(i)` 在轮到前一张时才挂 `src/srcset`。
  **`go()` 里必须同时 `warm(cur)`** —— 点圆点往回跳时目标从没下载过，会黑一整块。
- 满幅 `object-fit: cover`，左下角只有「● 插画选 ILLUSTRATION」，右上角圆点 + `01 / 08`。
  旧的 `.car-info / .car-art / .car-kicker / .car-btn / .car-meta` 整段已删，别再往回调。
- 箭头默认 `opacity:0`，靠 `.car-arrow::before { inset:-240px -64px }` 把整条边缘做成热区
  （超出部分被 `overflow:hidden` 裁掉）；`@media (hover:none)` 常驻，另补了触屏左右划动。
- 倾斜复用 `ui/tilt.js`（已改成 `TARGETS` 数组，按 `data-page` 匹配）：
  轮播 `ry 5 / rx 3.4 / persp 1600 / lift 6`。角度再大右边缘会压到「本周热门」，
  18px 的栅格间距只够约 19px 位移。
- 自动播放 4.5s，推镜 12s；≤900 用 16:9，≤720 用 4:3。

## 站娘（js/ui/mascot.js，2026-11-09）
- 台词分池：`LINES`（45 条通用）+ `GREETS`（四时段各 4 条）+
  `DOUBLE / HOVER / IDLE / BACK / TOP / BOTTOM / LATENIGHT` 七个场景池。
- 连击用 `burst` 计数（间隔 <380ms 才算同一串）：2 = 双击台词、5 = 老彩蛋、
  6~8 只晃不说话、≥9 = 收尾。**别再用「数组到 5 就清空」的写法**，那样 9 次分支永远到不了。
- 自发台词统一走 `quip(pool, gap)`：有人正在说话、或距上次开口不到 gap 就放弃。
- 另加：悬停 1.2s 开口（40s 一次）、90s 无操作、切回标签页、从很下面滚回顶部、点气泡收起。

## 模块约定
- 依赖方向：`pages/* → ui/* → core.js`，反向不引用；跨模块只通过 `window.YY`。
- 新增页面：建 `pages/xxx.js` 并在 `app.js` 的 `ROUTES` 登记，`body[data-page]` 与之一致。
- 脚本按顺序引入：data.js → core.js → ui/* → pages/该页 → app.js；不用 ES module（兼容 file://）。
- 样式只进对应层的 css 文件，禁止页面内联 `<style>`；颜色一律用 base.css 的变量。
- 复用类名要带页面前缀（`.rank-tabs` 而非 `.tabs`）——登录页已有 `.tabs`，曾导致背景冲突。

## 数据字段（data.js 每条）
id/title/author/cover/tags/region/audience/rating/status/chapter/chapterNo/total/heat/
updated/desc/**hasChs**/**pending**/readUrl/detailUrl/srcId/chs
- `chs`：`[[章节id, "第N话 标题", "日期"], …]`，新话在前，最多 16 条；链接由 `readUrl` 换 id 得到。
- `hasChs=1` 表示能直达原站章节；`0` 表示详情没抓到（`pending=1`）。
  **pending 的条目一律不给外链**：阅读入口与章节空态都跳 `404.html?from=pending&id&t`，
  该页会显示「《标题》的内容还没抓到」并给出回作品页的出口。
- `rating=0` 表示源站无评分 —— UI 隐藏角标、详情页显示「—」，不要填假分数。

## 数据管线（tools/，源站 guazimanhua.com）
- `scrape_guazi.py`：列表页收集候选（city/audience/is_end/sort=hits 多入口合并，带 region/受众标签）
  → 详情页解析 `<script type=application/ld+json>` + `all-chapter-grid`（完整章节 id）
  → 封面下载 → 汇总 `data/guazi_comics.json`。参数：`--list / --detail N / --cover N / --build / --all N`。
  注意：它的 `fetch()` 走 urllib，**详情页必被 403**，只适合翻列表页。
- `scrape_scrapling.py`：**当前唯一在用的详情补抓脚本**（Scrapling 0.5 / curl_cffi 指纹伪装）。
  单会话复用 + 1.8~3.2s 抖动间隔 + 每 35 个长休 20~30s + 403/429 分级冷却（90/240/480/900s）
  + 断点续跑（跳过已有 `.tmp/gz/details/<id>.json`）+ 失败留痕 `.tmp/gz/failed_ids.json`。
  实测一轮 26 分钟补 397 部，仅触发 1 次（误判）风控。风控判定只看 `<title>`，别用正文关键词。
  用法：`python tools/scrape_scrapling.py --all`（`--stealth` 为浏览器兜底，慢 10 倍）。
- `guazi_loop.py`：**已弃用**（依赖会被 403 的 urllib 链路），保留作历史参考。
- `build_data.py`：`data/guazi_comics.json` → `public/js/data.js`（编号、chapterNo、hasChs、pending、排序）。
- `compress_covers.py`：封面转 webp(320w,q82)，约 25KB/张；需系统 Python（D:\Python39 有 Pillow）。
- `shot.js`：**本地截图/验收工具**，连 CDP 用 `Emulation.setDeviceMetricsOverride`
  钉死视口再截（无头 Chrome 的 `--window-size` 与实际视口差 150px 左右，会看错版式）。
  `node tools/shot.js --url … --w 1440 --h 900 --out .tmp/a.png`；
  另有 `--touch`（DPR2 手机）/`--click`/`--eval`/`--wait`/`--probe`/
  `--shots N --gap ms`（同一次加载连拍，做帧间差分）/`--reduce`（模拟减少动效）。
  **三个会骗人的默认行为，别再踩**：
  1. CDP 新建的标签是后台页，rAF 与 CSS 过渡全暂停 —— 必须 `Page.bringToFront`，
     否则截出来永远是第一帧，差分会得到「天空水面完全静止」的假结论；
  2. `--wait` 以前只挂在 `--eval`/`--click` 上，单纯截图会在导航后 1.8s 就按快门，
     带 opacity 过渡的图层还是透明的，会被误判成「根本没画」—— 现在无条件生效；
  3. 复用 user-data-dir 会缓存 js/css，改完参数截图毫无反应 —— 已 `setCacheDisabled`。
  probe 也已挪到截图**之前**，保证读到的状态就是画面上的状态。
- 旧数据快照：`data/legacy_manhua3.json`（200 部，来自 manhua3，链接多已失效）。
- manhua3 那套脚本（scrape_manhua3/scan_cache/localize_covers）保留但不再使用。
- 现状（2026-11-01）：590 部全部有详情/简介/评分/章节，data.js 约 1.0MB（gzip 后 255KB，
  反代已有 encode gzip / zstd）。遗留缺口：124 部 `region` 为空（来自 sort=hits 入口，列表页未带地区），
  补法是把 LIST_TASKS 的 city 分类翻页跑全再按 id 覆盖，约 100 个列表请求。

## 其他约定
- 收藏键 `yy-favs`、登录令牌 `yy-token`、站娘状态 `yy-mascot`（迁移键 `yy-mascot-v2`）。
- 密钥/DB 口令只放 `sql.env` 或环境变量，已进 .gitignore；生产必须覆盖 JWT_SECRET。
- 旧版源码归档在 `backup/`；大改前先备份。

## 视觉基线
纸感背景 #f5f3ef、墨黑 #14161c、强调红 #e5323f；卡片圆角 16px、封面 3:4；
系统字体栈（PingFang SC / Microsoft YaHei）。

## 部署（deploy/ + 根目录）
- 运行面：`server.js` 静态托管 `public/`（35MB）+ `/api/{register,login,me,health}`；
  没有数据库时静态站点照常，`/api` 返回 503。
- 配置文件：`Dockerfile` / `docker-compose.yml`（app + mysql8，首启自动灌 `deploy/users.sql`）
  / `.dockerignore` / `.env.example`（JWT_SECRET、DB_*、CORS_ORIGIN）。
- `deploy/`：`ecosystem.config.js`（PM2，cwd 指向项目根）、`deploy.sh`（tar over ssh 上传 +
  远端 npm ci + pm2 重启，不传 .env）、`Caddyfile` / `nginx.conf`（反代 + /imgs 7 天缓存）、
  `users.sql`（users 表）。
- 推荐：阿里云香港轻量 2核2G/30Mbps（免备案）；国内机房需 ICP 备案。
- 部署说明见根目录 `DEPLOY.md`（含备份、排错表、更新流程）。

## Git 与 CI（2026-11-02 起）
- 仓库已 `git init`（`main` 分支），首个提交含 904 文件 / 32MB；提交身份只设在本仓库。
- `.gitattributes`：封面标 binary，`* text=auto`（仓库里存 LF，服务器 checkout 也是 LF）。
- `.github/workflows/deploy.yml`：push main → rsync（`--delete` + 保护性 exclude）→ `npm ci`
  → `pm2 reload`。未配 Secrets 时 guard 步骤跳过部署而不报错。
- **改 rsync 参数必须保留** `--exclude '.env' '.env*' 'sql.env' 'node_modules' '.tmp' 'logs'`，
  它们同时是 `--delete` 的保护名单，删掉会清空服务器上的生产环境变量。
- 远端仓库需用户自己建（GitHub 连接器只有只读权限，代建会 403）。详见 `DEPLOY.md` 第 9 节。
