# 部署备忘 · 余音的小破站

> 站点构成：`server.js`（Express，托管静态 + 登录接口）+ `public/`（35MB，含 590 张本地封面）+ 可选 MySQL。
> 只要 Node ≥ 18 就能跑，**不装数据库也能正常浏览**（只有登录/注册不可用）。

| 文件 | 用途 |
|---|---|
| `Dockerfile` / `docker-compose.yml` | 容器化部署，连 MySQL 一起跑 |
| `deploy/ecosystem.config.js` | 裸机 PM2 进程配置 |
| `deploy/deploy.sh` | 一键上传 + 装依赖 + 重启 |
| `deploy/Caddyfile` / `deploy/nginx.conf` | 反向代理 + HTTPS |
| `deploy/users.sql` | 建库建表 |
| `.env.example` | 环境变量模板 |

---

## 1. 买机器

| 选择 | 参考价（2026-10） | 备案 | 说明 |
|---|---|---|---|
| 阿里云香港轻量 2核2G/40G/30Mbps/1TB | 34 元/月，408 元/年 | **免备案** | 推荐，国内 30–60ms |
| 阿里云香港轻量 2核1G/1024GB | 24 元/月 | 免备案 | 也能跑，内存没余量 |
| 腾讯云国内轻量 2核2G/3M/200GB | 45 元/月（新用户 68 元/年） | 需 ICP 备案 | 国内最快，但漫画索引站备案难过 |

- 系统选 **Ubuntu 22.04 / 24.04**；
- 防火墙（安全组）先开 **22、80、443**，调试阶段可临时开 3000；
- 香港/海外机器**不需要备案**，域名解析过去即可。

## 2. 方式 A：Docker Compose（推荐，最省事）

```bash
# 服务器上装 Docker
curl -fsSL https://get.docker.com | sh

# 上传项目（本地执行，Windows 用 Git Bash）
cd /d/OneDrive/桌面/漫画网站
tar czf comic.tgz --exclude node_modules --exclude backup --exclude .tmp \
  --exclude data --exclude tools server.js package.json package-lock.json public deploy \
  Dockerfile docker-compose.yml .env.example
scp comic.tgz root@你的IP:/root/

# 服务器上
cd /root && mkdir -p /opt/comic && tar xzf comic.tgz -C /opt/comic && cd /opt/comic
cp .env.example .env
nano .env        # 必改 JWT_SECRET 与 DB_PASSWORD / DB_ROOT_PASSWORD
docker compose up -d --build
docker compose logs -f app     # 看到「数据库连接正常」即可 Ctrl+C
```

验证：`curl http://你的IP:3000/api/health` → `{"success":true,"db":"up",...}`

> 生成 `JWT_SECRET`：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 3. 方式 B：裸机 + PM2（不装 Docker）

```bash
# 1) Node 20 + pm2 + MySQL
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs mysql-server
sudo npm i -g pm2

# 2) 建库建表 + 建应用账号
sudo mysql < deploy/users.sql
sudo mysql -e "CREATE USER IF NOT EXISTS 'comic'@'localhost' IDENTIFIED BY '你的密码';
               GRANT SELECT,INSERT,UPDATE ON yuyin_comic.* TO 'comic'@'localhost'; FLUSH PRIVILEGES;"

# 3) 配置环境变量
cp .env.example .env && nano .env    # DB_HOST=127.0.0.1，填 DB_USER/DB_PASSWORD

# 4) 启动
mkdir -p logs
pm2 start deploy/ecosystem.config.js && pm2 save && pm2 startup
```

以后改完页面/数据，本地执行一条命令即可发布：

```bash
DEPLOY_HOST=你的IP DEPLOY_USER=root DEPLOY_PATH=/var/www/comic bash deploy/deploy.sh
```

## 4. 域名 + HTTPS

**Caddy（推荐，自动证书）**

```bash
sudo apt install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile     # 把 comic.example.com 换成你的域名
sudo systemctl reload caddy
```

**Nginx（想用 certbot 就选这个）**

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/comic.conf
sudo ln -s /etc/nginx/sites-available/comic.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d 你的域名
```

DNS 记得加一条 A 记录指向服务器 IP；走 HTTPS 后把 `.env` 里的
`CORS_ORIGIN=https://你的域名` 填上并重启（`pm2 restart comic --update-env`）。

## 5. 日常更新

```bash
# 改了漫画数据（tools/build_data.py 会重写 public/js/data.js）
python tools/build_data.py
bash deploy/deploy.sh          # 传上去并重启

# 只改了 HTML/CSS/JS 也一样，deploy.sh 每次都整包上传（35MB，几秒钟）
```

浏览器看到旧数据时按 `Ctrl+F5` 强刷；`data.js` 服务端只缓存 1 小时，封面缓存 7 天。

## 6. 运维三件事

```bash
# 看日志
docker compose logs -f app            # Docker
pm2 logs comic --lines 100            # PM2

# 备份数据库（建议加进 crontab，每天 3 点）
mysqldump -ucomic -p yuyin_comic | gzip > /root/backup/comic-$(date +%F).sql.gz

# 看资源占用
docker stats / pm2 monit / free -h / df -h
```

站点是静态为主，2核2G 足够；如果哪天内存吃紧，先看 `free -h` 里的 MySQL。

## 7. 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 502 Bad Gateway | Node 没起来：`pm2 logs comic` / `docker compose logs app`，多半是 3000 端口被占或 `.env` 写错 |
| 登录提示「数据库不可用」 | `.env` 里 `DB_HOST/DB_USER/DB_PASSWORD` 不对；容器部署时 `DB_HOST` 必须是 `db` |
| 页面能开但封面 404 | `public/imgs/covers2` 没传上去（打包时别漏 `public`）；确认 `data.js` 里路径是 `imgs/covers2/xxx.webp` |
| 改了数据前台没变 | 浏览器缓存，`Ctrl+F5`；或 `data.js` 被反代缓存了，检查 Caddy/Nginx 的缓存规则 |
| Docker 里没自动建表 | 数据卷已存在时初始化脚本不会重跑：`docker compose exec -T db mysql -uroot -p < deploy/users.sql` |
| 容器时间差 8 小时 | `docker-compose.yml` 里给 app 加 `TZ: Asia/Shanghai` |
| 磁盘满 | 封面 35MB + MySQL 几十 MB，40G 盘不会满；先看 `/var/log`、`docker system df` |

## 8. 别忘了

- `.env`、`sql.env` 永远不要提交或打包上传（`.dockerignore`、`.gitignore` 已排除）；
- 站点性质是「漫画元数据索引 + 外链阅读」，页面底部已声明不存储漫画内容，保留这段声明；
- 抓取补数据要在**服务器**上跑（独立 IP），仍然要温和：单线程、间隔 3–4 秒、每批 ≤80、遇 403 立即停。

## 9. Git 部署（push 即上线）

仓库已初始化（`main` 分支，904 个文件 / 32MB），`.gitignore` 排除了 `node_modules`、`.tmp`、
`backup`、`sql.env`、`*.log`；`.gitattributes` 把封面标记为二进制，避免 diff 与换行转换。

### 9.1 首次推到远端

```bash
# 在 GitHub 建一个空仓库（不要勾选 README / .gitignore，否则要先 pull 合并）
git remote add origin git@github.com:<你的账号>/yuyin-comic-site.git
git push -u origin main
```

用 HTTPS 的话把地址换成 `https://github.com/<你的账号>/yuyin-comic-site.git`，
首次 push 会弹浏览器授权（Windows 凭据管理器会记住）。

仓库建议保持 **private**：封面与作品元数据来自第三方源站，公开仓库等于公开再分发。

### 9.2 配一次服务器（只需一次）

```bash
# 服务器上：建目录与部署用户
adduser --disabled-password --gecos "" deployer
mkdir -p /var/www/comic && chown -R deployer:deployer /var/www/comic

# 本地：生成专用部署密钥（不要用你自己的个人密钥）
ssh-keygen -t ed25519 -C "github-actions-deploy" -f ~/.ssh/comic_deploy -N ""
ssh-copy-id -i ~/.ssh/comic_deploy.pub deployer@你的服务器IP

# 服务器上：先把 .env 与数据库准备好（见第 3 节），否则首启会退化成 503
```

### 9.3 GitHub Secrets

仓库 → Settings → Secrets and variables → Actions → New repository secret：

| 名称 | 值 | 必填 |
|---|---|---|
| `SSH_HOST` | 服务器 IP 或域名 | 是 |
| `SSH_USER` | `deployer` | 是 |
| `SSH_KEY` | `~/.ssh/comic_deploy` 的**私钥全文**（含 `-----BEGIN` 与 `-----END`） | 是 |
| `SSH_PORT` | SSH 端口，默认 22 | 否 |
| `DEPLOY_PATH` | `/var/www/comic` | 是 |

四个必填项缺任意一个，流水线不会失败，只会在日志里打一条 notice 并跳过部署（`.github/workflows/deploy.yml` 里的 guard 步骤）。

### 9.4 工作流做了什么

`.github/workflows/deploy.yml`：`push` 到 `main` 或手动触发 → rsync 整包同步 → `npm ci --omit=dev` → `pm2 reload`。

三个要点：

1. **`.env` / `sql.env` / `node_modules` / `.tmp` / `logs` 在 rsync 的 `--exclude` 里**，
   `--delete` 因此不会删掉服务器上的这些文件 —— 改了同步参数请保留这几条，否则会清空生产环境变量。
2. 站点是静态为主，一次同步约 32MB，30Mbps 出口约 10 秒；`pm2 reload` 是平滑重启，不中断连接。
3. 数据是构建产物：`public/js/data.js` 由 `tools/build_data.py` 生成，**提交它**而不是在服务器上重新抓取。

### 9.5 日常流程

```bash
python tools/build_data.py     # 数据有变时先重建
git add -A && git commit -m "data: 补齐 N 部详情"
git push                       # 剩余的事交给 Actions
```

### 9.6 其他 git 部署选项

| 方式 | 适合 | 代价 |
|---|---|---|
| Actions + rsync + PM2（上面的方案） | 自建服务器、要保留 MySQL 账号系统 | 需要一台服务器与一次密钥配置 |
| Docker Compose + Actions | 想连 MySQL 一起托管 | 服务器要装 Docker，镜像构建耗时更长 |
| Vercel / Netlify / Cloudflare Pages | 只想公开浏览 | 只能发 `public/`，`/api` 不存在，登录注册不可用 |
| Gitee 仓库 + 自建 Webhook | 国内服务器拉取更快 | 需自己写 webhook 接收端 |

只用静态托管时，把发布目录设为 `public`，并把 `public/js/pages/auth.js` 里接口失败的提示改成
「登录服务未启用」，否则用户会看到一段 HTML 报错。

## 10. 免费静态托管（不买服务器）

### 10.1 先说 Gitee Pages：已经下线

Gitee 工作人员在官方反馈仓库（`oschina/git-osc` 的 issue）里的原话是：
「由于不可抗原因，Pages 服务已经下线，暂无具体计划再次上线」。下线时间在 2024 年 5 月，
更早的 2022 年 1 月就已经对非企业用户停止免费提供。

结论：**现在按网上教程开不出来**，仓库「服务」菜单里的入口也没了。
2026 年仍在流传的「Gitee Pages 2026 最新教程」基本都是内容农场洗稿，判断方法很简单 ——
凡是通篇没提「已下线」的，就是没实测过的。

### 10.2 GitHub Pages（已配好，两次点击上线）

`.github/workflows/pages.yml` 已经把 `public/` 打包成站点产物。你要做的只有两步：

1. 把仓库推到 GitHub；
2. 仓库 **Settings → Pages → Source** 选 **GitHub Actions**。

之后每次 `git push` 自动发布，地址形如 `https://<账号>.github.io/<仓库名>/`。

三个前提：

- **免费账号要求仓库 public**（private 仓库用 Pages 需要 GitHub Pro）。而本项目的封面与元数据来自
  第三方源站，公开仓库等于公开再分发，这一点需要你自己权衡；
- 站点文件在 `public/` 子目录，所以必须走 Actions 发布；Pages 的「Deploy from a branch」只支持
  仓库根目录或 `/docs`；
- 页面里的相对路径（`css/`、`js/`、`imgs/`）在 `/<仓库名>/` 这种子路径下能正确解析，
  不需要改任何代码。

### 10.3 其他静态托管

| 平台 | 国内速度 | 备案 | 说明 |
|---|---|---|---|
| GitHub Pages | 一般，时快时慢 | 不需要 | 免费、自动部署、1GB 存储 |
| Cloudflare Pages | 中等 | 不需要 | 无限带宽、每月 500 次构建 |
| Vercel / Netlify | 中等 | 不需要 | 部署体验最好，Netlify 已改积分制 |
| 腾讯云 EdgeOne Pages | 快 | 绑大陆节点需 ICP | 最接近当年 Gitee Pages 的体验 |
| 阿里云 OSS / 腾讯云 COS | 快 | 绑自定义域名需 ICP | 按量计费，适合纯静态 |

### 10.4 静态托管换不来什么

`/api/login`、`/api/register` 只在 `server.js` 里，纯静态托管没有 Node 进程，所以：

- 登录、注册不可用（前端会提示接口失败）；
- 追漫收藏仍然可用 —— 它存在浏览器 `localStorage`，与服务端无关；
- 想同时要「免费链接」和「账号系统」，只能二选一，或者按第 3 节买一台服务器。

## 11. 自定义域名：Cloudflare Tunnel（NAT VPS 适用）

**为什么是 Tunnel 不是 Caddy**：NAT VPS 的公网 80/443 被服务商拦截页占用，
面板的 NAT 转发明确禁止外部端口 80/443/22（只能随机高端口）。
所以无法让服务器直接监听 80/443 —— 改由 **cloudflared 主动出站**连 Cloudflare，
由 CF 边缘接 443 再回源到 `127.0.0.1:3000`，服务器不需要任何入站端口。

```
访客 https://yuyin.gay
   → Cloudflare 边缘（NS: clarissa / noah .ns.cloudflare.com）
   → cloudflared 隧道（QUIC 出站，无入站端口）
   → 127.0.0.1:3000（Node，静态 + API）
```

### 11.1 现状（2026-12-15 配置）

| 项 | 值 |
|---|---|
| 域名 | `yuyin.gay`（到期 2027-12-15，自动续订已关） |
| 域名 NS | Cloudflare（Free 计划，Already Active） |
| Tunnel | `yuyin-comic` / `c1a241bd-cd83-4d13-85c3-8df74e18ea88` |
| 隧道配置 | `/etc/cloudflared/config.yml`（ingress: yuyin.gay → http://127.0.0.1:3000） |
| 凭据文件 | `/root/.cloudflared/c1a241bd-....json`（600）# 勿入库、勿外发 |
| 登录证书 | `/root/.cloudflared/cert.pem`（600） |
| 系统服务 | `cloudflared`（systemd，enabled，开机自启） |
| DNS | CF 自动创建的 CNAME：`yuyin.gay → c1a241bd-....cfargotunnel.com`（橙云） |
| 旧入口 | `http://103.236.89.123:46974` 仍可用（直连，未动） |

### 11.2 从零重建

```bash
# 1) 域名 NS 改到 Cloudflare 给的两个 NS（在域名商的「名称服务器」里改）
# 2) 任意一台带浏览器的机器上取证（Windows 可装 cloudflared.exe）：
#    cloudflared tunnel login   → 浏览器选 yuyin.gay → Authorize
#    把生成的 cert.pem 传到服务器 /root/.cloudflared/（chmod 600）
# 3) 服务器上：
cloudflared tunnel create yuyin-comic
cloudflared tunnel route dns yuyin-comic yuyin.gay

mkdir -p /etc/cloudflared
cat > /etc/cloudflared/config.yml <<'YAML'
tunnel: <TUNNEL_ID>
credentials-file: /root/.cloudflared/<TUNNEL_ID>.json
ingress:
  - hostname: yuyin.gay
    service: http://127.0.0.1:3000
  - service: http_status:404
YAML

cloudflared --config /etc/cloudflared/config.yml service install
systemctl enable --now cloudflared
```

### 11.3 运维

```bash
systemctl status cloudflared            # active/enabled
journalctl -u cloudflared -n 30 --no-pager   # 看到 "Registered tunnel connection" x3 即正常
systemctl restart cloudflared           # 改配置后重启
cloudflared tunnel list                 # 看隧道状态
curl -sI https://yuyin.gay              # 外部验证
```

### 11.4 反代后的两个细节（已改代码）

- `server.js` 设了 `app.set('trust proxy', 'loopback')`，限流改取 `req.ip`：
  只有来自本机 127.0.0.1（隧道）的 X-Forwarded-For 才被信任，
  公网直连 46974 的请求无法伪造；否则全站会共用 127.0.0.1 一个限流桶。
- 域名/邮箱/头像 cookie 等无硬编码，换域名不用改前端。

### 11.5 注意

- **证书/凭据**：`cert.pem` 与 `<UUID>.json` 是账号级/隧道凭据，只放 `/root/.cloudflared`（600）与本地 `E://cloudflared//.cloudflared//`，**不要提交到仓库**。
- **HTTP → HTTPS 跳转**：CF 默认不强制。到 CF 面板 `SSL/TLS → 边缘证书 → Always Use HTTPS` 打开（浏览器地址栏会从 http 跳到 https）。
- **速度**：免费 CF 边缘无中国大陆节点，国内访问走美西（lax）再回源国内服务器，首包约 2–3 秒，静态资源 CF 缓存后会快些；这是免费+d躲端口方案的预期代价。
- **到期**：`yuyin.gay` 一年后（2027-12-15）不续费会失效，CF 的 CNAME 与 Tunnel 路由随之失效；届时换域名只需重跑 `cloudflared tunnel route dns <tunnel> <新域名>` 并改 config 的 hostname。
- Tunnel 的 token/cert 与 CF 账号绑定，勿在公共场合贴出 `cert.pem`。
