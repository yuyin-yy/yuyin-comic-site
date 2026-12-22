/**
 * 余音的小破站 · 服务端
 * ---------------------------------------------------------------
 * 职责：1) 托管 public 静态站点  2) 提供注册 / 登录 / JWT 鉴权接口
 *
 * 相较旧版修复：
 *  - 补上 express.static，静态页面不再需要另外开服务
 *  - 统一 JWT 密钥（旧版签发用 'secretKey'，校验用 secretKey，导致 /api/protected 必然 403）
 *  - 数据库连接池改为 mysql2/promise，避免 getConnection 未 release 造成的连接泄漏
 *  - 数据库不可用时不再 throw 直接退出，静态站点仍可访问
 *  - 输入校验、统一 JSON 错误响应、不再打印明文密码
 */
'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');

/* 配置、数据库、鉴权、限流、验证码已抽到 lib/ 与 routes/：
 *   lib/config.js      环境变量与常量（必须最先加载）
 *   lib/db.js          MySQL 连接池
 *   lib/http.js        统一错误响应
 *   lib/rate-limit.js  内存限流
 *   lib/captcha.js     图形验证码
 *   lib/security.js    JWT 与管理员判定
 *   lib/users.js       用户 id 分配、建号、读资料
 *   routes/auth.js     验证码 / 查重 / 注册 / 登录 / me
 *   routes/profile.js  改资料 / 改密码
 * 本文件只保留：启动、静态托管、追漫清单、后台管理。 */
const { PORT, JWT_SECRET, JWT_EXPIRES, ADMIN_USERS } = require('./lib/config');
const pool = require('./lib/db');
const { bad } = require('./lib/http');
const rateLimit = require('./lib/rate-limit');
const { signToken, auth, isAdminUser, adminOnly } = require('./lib/security');
const { insertNewUser, loadProfile } = require('./lib/users');

const app = express();

// 反代信任：只信任本机 loopback（cloudflared 隧道连进来是 127.0.0.1）。
// 公网直连（NAT 46974 → 3000）的 remoteAddress 是公网 IP，不会信任它带来的
// X-Forwarded-For，所以直连用户无法伪造来源绕过限流。
// 没有这一行，走 Tunnel 时 limiter 看到的所有用户都是 127.0.0.1，全站共用一个桶。
app.set('trust proxy', 'loopback');
// 启动时探测一次，不阻塞静态站点
(async () => {
  try {
    const conn = await pool.getConnection();
    await conn.query('SELECT 1');
    conn.release();
    console.log('[db] 数据库连接正常');
  } catch (err) {
    console.warn('[warn] 数据库连接失败，注册/登录不可用：', err.code || err.message);
  }
})();

/* ---------------- 中间件 ---------------- */
app.disable('x-powered-by');

// 基础安全响应头；CSP 先上 Report-Only（只上报不拦截），
// 确认没有漏配资源后再切强制。页面有内联样式与少量内联事件，所以 style-src 放 unsafe-inline。
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  'report-uri /api/csp-report'
].join('; ');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
  next();
});

// 只允许本站与本地调试来源，同时兼容直接打开 file:// 的场景
const ALLOW_ORIGINS = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true); // file:// / 同源 / curl
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
    if (ALLOW_ORIGINS.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json({ limit: '32kb', type: ['application/json', 'application/csp-report'] }));

/* 认证与资料路由：路径自带 /api 前缀，直接挂到根上 */
app.use(require('./routes/auth'));
app.use(require('./routes/profile'));
app.use(require('./routes/account'));

// 账号安全附加表（user_security / account_tokens）：启动时确保存在，失败只记日志
require('./lib/account').ensureSchema().catch((err) => {
  console.warn('[account] 初始化账号安全表失败：' + err.message);
});

// 旧地址兜底：「全部漫画」页已并入分类页，历史书签/外部链接不要变成 404
const LEGACY_ROUTES = {
  '/index01.html': '/category.html',
  '/index01': '/category.html',
  '/browse.html': '/category.html'
};

app.get(Object.keys(LEGACY_ROUTES), (req, res) => {
  const to = LEGACY_ROUTES[req.path.replace(/\/+$/, '')] || '/category.html';
  const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(301, to + qs);
});

// 用户头像：独立目录，不混进 public。
// 文件名带 8 字节随机后缀，内容永不变化，可以放心长缓存。
const AVATAR_DIR = path.join(__dirname, 'storage', 'avatars');
try { fs.mkdirSync(AVATAR_DIR, { recursive: true }); } catch (e) { /* 权限问题交给上传时报错 */ }
app.use('/avatars', express.static(AVATAR_DIR, {
  maxAge: '30d',
  immutable: true,
  fallthrough: true
}));

// 静态站点
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: '1h',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    // css/js 是「改了马上要生效」的文件：1 小时强缓存会让浏览器拿旧样式配新结构，
    // 出现过「页面裸奔 + Cannot set properties of null」的假故障。
    // 这里改成 no-cache（仍然缓存，只是每次都带 ETag 来问一句，没变就是 304，很便宜）。
    else if (/\.(css|js)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
}));

/* ---------------- 工具 ---------------- */
// 格式规则统一由 lib/validate 提供，避免这里和 routes 里各写一套导致不一致
const { USERNAME_RE, EMAIL_RE } = require('./lib/validate');
const { checkUsername } = require('./lib/moderation');

/* ---------------- CSP 违规上报 ----------------
   浏览器（或扩展）会把被 Report-Only 策略拦下的资源地址 POST 到这里。
   只落盘最近若干条，供排查后再决定是否切强制；接口公开但限流。 */
const CSP_LOG_DIR = path.join(__dirname, 'logs');
app.post('/api/csp-report', rateLimit('csp-report', 60, 60 * 1000), (req, res) => {
  try {
    if (req.body) {
      fs.mkdirSync(CSP_LOG_DIR, { recursive: true });
      const file = path.join(CSP_LOG_DIR, 'csp-report.log');
      try {
        if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.old');
      } catch (e) { /* 文件还不存在 */ }
      const line = JSON.stringify({
        at: new Date().toISOString(),
        ip: req.ip,
        report: req.body
      }).slice(0, 2000);
      fs.appendFileSync(file, line + '\n');
    }
  } catch (e) {
    console.warn('[csp] 上报写入失败：' + e.message);
  }
  res.status(204).end();
});

/* ---------------- 追漫清单（账号级收藏） ---------------- */
// 单次请求最多同步的条目数，防止刷接口
const FAV_LIMIT = 2000;

/** 清洗 id 数组：只保留 1-32 位的字母数字下划线连字符 */
function normIds(v) {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => String(x).trim())
    .filter((x) => /^[A-Za-z0-9_-]{1,32}$/.test(x))
    .slice(0, FAV_LIMIT);
}

async function listFavs(userId) {
  const [rows] = await pool.execute(
    'SELECT comic_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC',
    [userId]
  );
  return rows.map((r) => r.comic_id);
}

app.get('/api/favs', rateLimit('favs', 120, 60 * 1000), auth, async (req, res, next) => {
  try {
    res.json({ success: true, list: await listFavs(req.user.id) });
  } catch (err) {
    next(err);
  }
});

/**
 * 记录「收藏 / 取消收藏」事件流水，供后台统计新增与取消的数量。
 * 这是辅助数据：写失败只打日志，绝不回滚或抛错影响收藏本身。
 * 调用方需保证传入的是「真正发生变化的 id」，否则统计会虚高。
 */
async function logFavEvents(userId, ids, action) {
  if (!ids.length) return;
  try {
    const values = ids.map(() => '(?, ?, ?)').join(',');
    const params = [];
    ids.forEach((id) => params.push(userId, String(id), action));
    await pool.query(
      'INSERT INTO fav_events (user_id, comic_id, action) VALUES ' + values,
      params
    );
  } catch (err) {
    console.warn('[favs] 事件记录失败（不影响收藏本身）：' + err.message);
  }
}

app.post('/api/favs/sync', rateLimit('favs', 120, 60 * 1000), auth, async (req, res, next) => {
  const add = normIds(req.body && req.body.add);
  const remove = normIds(req.body && req.body.remove);

  try {
    if (add.length) {
      // 先查哪些本来就已经收藏了：INSERT IGNORE 对重复项不生效，
      // 若不加这层过滤，同一步骤重试会把「新增」事件记重复，统计就虚高。
      const marks = add.map(() => '?').join(',');
      const [had] = await pool.query(
        'SELECT comic_id FROM favorites WHERE user_id = ? AND comic_id IN (' + marks + ')',
        [req.user.id].concat(add)
      );
      const hadSet = Object.create(null);
      had.forEach((r) => { hadSet[String(r.comic_id)] = 1; });
      const fresh = add.filter((id) => !hadSet[String(id)]);

      const values = add.map(() => '(?, ?)').join(',');
      const params = [];
      add.forEach((id) => params.push(req.user.id, id));
      await pool.query(
        'INSERT IGNORE INTO favorites (user_id, comic_id) VALUES ' + values,
        params
      );

      if (fresh.length) await logFavEvents(req.user.id, fresh, 'add');
    }
    if (remove.length) {
      const marks = remove.map(() => '?').join(',');
      const [had] = await pool.query(
        'SELECT comic_id FROM favorites WHERE user_id = ? AND comic_id IN (' + marks + ')',
        [req.user.id].concat(remove)
      );
      const existed = had.map((r) => String(r.comic_id));

      await pool.query(
        'DELETE FROM favorites WHERE user_id = ? AND comic_id IN (' + marks + ')',
        [req.user.id].concat(remove)
      );

      // 只有真的删掉了才记「取消收藏」，否则重复调用会把取消数刷高
      if (existed.length) await logFavEvents(req.user.id, existed, 'remove');
    }
    res.json({ success: true, list: await listFavs(req.user.id) });
  } catch (err) {
    next(err);
  }
});

app.get('/api/health', async (_req, res) => {
  let db = 'down';
  try {
    const conn = await pool.getConnection();
    await conn.query('SELECT 1');
    conn.release();
    db = 'up';
  } catch (_) { /* 忽略，按 down 返回 */ }
  res.json({ success: true, db, uptime: Math.round(process.uptime()) });
});

/* ---------------- 漫画数据代理（FastAPI，只读） ----------------
 * 数据驱动的部分（comics / meta）跑在 api/ 里的 FastAPI 上。
 * 这里只做单向转发，好处：
 *   1. 浏览器仍只访问 3000 一个端口，不用改 NAT 规则，也没有跨域问题
 *   2. FastAPI 挂了就返回 503，前端 store.js 会自动回退到静态 data.js，
 *      页面最多是"数据旧一点"，不会白屏
 * 想完全关掉（纯静态模式）：在 .env 里设 COMIC_API=off
 */
const COMIC_API = (process.env.COMIC_API || 'http://127.0.0.1:8001').replace(/\/+$/, '');

/** 把当前请求原样转发给 FastAPI（只用于 GET，不做请求体流式转发） */
function forwardToApi(req, res, tag) {
  const upstream = http.request(COMIC_API + req.originalUrl, {
    method: 'GET',
    timeout: 8000,
    headers: {
      accept: req.headers.accept || 'application/json',
      // 原样透传：客户端没要 gzip 就不要回 gzip，否则 curl/脚本拿到的是压缩流
      'accept-encoding': req.headers['accept-encoding'] || 'identity',
      // ETag 缓存校验必须透传，否则后端收不到 If-None-Match，永远返回 200 全量
      'if-none-match': req.headers['if-none-match'] || ''
    }
  }, (up) => {
    const headers = Object.assign({}, up.headers, { 'X-Api-Proxy': 'fastapi' });
    res.writeHead(up.statusCode || 502, headers);
    up.pipe(res);
  });

  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', (err) => {
    console.warn('[' + tag + '] 上游不可用：' + err.message);
    if (!res.headersSent) bad(res, 503, '数据服务暂不可用，前端会回退静态数据');
  });
  upstream.end();
}

if (COMIC_API && COMIC_API !== 'off') {
  // ① 漫画数据：站点首屏与详情页读它
  app.use(['/api/comics', '/api/meta'], (req, res) => {
    if (req.method !== 'GET') return bad(res, 405, '只读接口，仅支持 GET');
    forwardToApi(req, res, 'comics');
  });

  // ② 接口文档：/docs（Swagger UI）与它依赖的 /openapi.json、/static/swagger/*
  //    这样在外面打开 http://IP:46974/docs 就能查接口，不必连本地服务。
  //    注意：文档里能看到的 /api/ops、/api/files 依然没有反代，点 Execute 会 404。
  app.use(['/docs', '/openapi.json', '/static/swagger'], (req, res) => {
    if (req.method !== 'GET') return bad(res, 405, '只读，仅支持 GET');
    forwardToApi(req, res, 'docs');
  });
}

/* ---------------- 数据管理后台（仅限 ADMIN_USERS） ----------------
 * 为什么单独做一层：
 *   /api/comics 是公开只读；改数据不能跟着公开，否则任何注册用户都能改站。
 *   这里用「登录 + 用户名白名单」双重校验，只有 ADMIN_USERS 里的人能进。
 *   默认只有 yuyin；要加人就在 .env 写 ADMIN_USERS=yuyin,someone
 */
/** 判断某个登录用户是不是管理员：users.is_admin 优先，环境变量作为兜底
 *  （兜底是为了防止误改字段把站长自己锁在门外） */
/** 调本机 FastAPI（用于触发导入 / 查任务），返回解析后的 JSON */
function callApi(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(COMIC_API + apiPath, {
      method,
      timeout: 12000,
      headers: Object.assign(
        { accept: 'application/json' },
        payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}
      )
    }, (up) => {
      const chunks = [];
      up.on('data', (c) => chunks.push(c));
      up.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (up.statusCode >= 400) return reject(new Error('接口 ' + up.statusCode + '：' + text.slice(0, 120)));
        try { resolve(JSON.parse(text)); } catch (e) { reject(new Error('返回不是 JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('接口超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

app.get('/api/admin/me', adminOnly, (req, res) => {
  res.json({ success: true, user: { id: req.user.id, username: req.user.username } });
});

app.get('/api/admin/stats', adminOnly, async (_req, res, next) => {
  try {
    const [rows] = await pool.execute(
      "SELECT COUNT(*) AS total,"
      + " CAST(SUM(status = '连载中') AS UNSIGNED) AS serial,"
      + " CAST(SUM(status = '已完结') AS UNSIGNED) AS done,"
      + " DATE_FORMAT(MAX(updated), '%Y-%m-%d') AS last_updated FROM comics"
    );
    res.json({ success: true, stats: rows[0] });
  } catch (err) { next(err); }
});

const ADMIN_COLUMNS = "id, src_id, title, chapter, status, heat, rating, archived,"
  + " DATE_FORMAT(updated, '%Y-%m-%d') AS updated";

app.get('/api/admin/comics', adminOnly, rateLimit('admin-read', 180, 60 * 1000), async (req, res, next) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const size = Math.min(50, Math.max(1, parseInt(req.query.page_size, 10) || 20));
  const keyword = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  // 健康度筛选：stalled=连载中且半年没动；norating=无评分；nofav=没人收藏；dirty=详情没抓全
  const health = String(req.query.health || '').trim();
  // 归档视图：默认只看未归档（0）；1 只看已归档；all 两者都要
  const archView = String(req.query.archived || '0').toLowerCase();
  // in: 搜索字段（id / title / chapter）；order: 正序或倒序（都按 id 排）
  const inField = ['id', 'title', 'chapter'].includes(String(req.query.in))
    ? String(req.query.in) : 'title';
  const orderSql = String(req.query.order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  const where = [];
  const params = [];
  if (keyword) {
    if (inField === 'id') {
      const num = parseInt(keyword, 10);
      where.push('id = ?');
      params.push(Number.isFinite(num) ? num : -1); // 非数字直接查不到，别退化成模糊匹配
    } else if (inField === 'chapter') {
      where.push('chapter LIKE ?');
      params.push('%' + keyword + '%');
    } else {
      where.push('title LIKE ?');
      params.push('%' + keyword + '%');
    }
  }
  if (status) { where.push('status = ?'); params.push(status); }

  // 归档过滤：不传或 0 时只看正常的，避免误操作已归档的作品
  if (archView === '1') where.push('archived = 1');
  else if (archView !== 'all') where.push('archived = 0');

  // 健康度：用 CURDATE 动态算，不写死日期，过几个月依然成立
  if (health === 'stalled') {
    where.push("status = '连载中' AND updated < DATE_SUB(CURDATE(), INTERVAL 6 MONTH)");
  } else if (health === 'norating') {
    where.push('rating = 0');
  } else if (health === 'nofav') {
    where.push('id NOT IN (SELECT DISTINCT comic_id FROM favorites)');
  } else if (health === 'dirty') {
    where.push('(has_chs = 0 OR pending = 1 OR rating = 0)');
  }
  const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';

  try {
    const [countRows] = await pool.execute('SELECT COUNT(*) AS n FROM comics' + whereSql, params);
    // LIMIT/OFFSET 不能用占位符（mysqld_stmt_execute 会报参数错误），
    // 这里 page/size 已经过 Number + 上下限校验，直接拼整数是安全的
    const offset = (page - 1) * size;
    const [rows] = await pool.query(
      'SELECT ' + ADMIN_COLUMNS + ' FROM comics' + whereSql
      + ' ORDER BY id ' + orderSql + ' LIMIT ' + size + ' OFFSET ' + offset,
      params
    );
    res.json({ success: true, page, page_size: size, total: countRows[0].n, list: rows });
  } catch (err) { next(err); }
});

/* 图表数据：概览页与收藏页的图形化用。
   一次返回全部序列，避免前端开 5 个请求（每个都要过一次鉴权 + 限流）。
   题材分布用 Node 侧统计而不是 JSON_TABLE：853 行 JSON.parse 约 5ms，
   比多写一段只有 MySQL 8 才支持的 SQL 更省心，也不受版本差异影响。 */
app.get('/api/admin/charts', adminOnly, rateLimit('admin-charts', 120, 60 * 1000), async (_req, res, next) => {
  try {
    // ① 按月更新量（最近 12 个月，SQL 出来是新→旧，反转成旧→新便于画折线）
    const [monthRows] = await pool.query(
      "SELECT DATE_FORMAT(updated, '%Y-%m') AS m, COUNT(*) AS n FROM comics"
      + ' WHERE archived = 0 AND updated IS NOT NULL'
      + ' GROUP BY m ORDER BY m DESC LIMIT 12'
    );
    const monthly = monthRows.reverse().map((r) => ({ label: r.m, value: Number(r.n) }));

    // ② 题材分布 Top 8
    const [tagRows] = await pool.query('SELECT tags FROM comics WHERE archived = 0');
    const counter = Object.create(null);
    for (const row of tagRows) {
      const arr = Array.isArray(row.tags) ? row.tags : [];
      for (const t of arr) {
        const k = String(t || '').trim();
        if (k) counter[k] = (counter[k] || 0) + 1;
      }
    }
    const tags = Object.keys(counter)
      .map((k) => ({ label: k, value: counter[k] }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);

    // ③ 状态占比
    const [statusRows] = await pool.query(
      "SELECT COALESCE(NULLIF(status, ''), '未标注') AS label, COUNT(*) AS n"
      + ' FROM comics WHERE archived = 0 GROUP BY label ORDER BY n DESC'
    );
    const status = statusRows.map((r) => ({ label: r.label, value: Number(r.n) }));

    // ④ 数据健康度（用于概览页的红黄绿提示）
    const [healthRows] = await pool.query(
      'SELECT'
      + " CAST(SUM(status = '连载中' AND updated < DATE_SUB(CURDATE(), INTERVAL 6 MONTH)) AS UNSIGNED) AS stalled,"
      + ' CAST(SUM(rating = 0) AS UNSIGNED) AS norating,'
      + ' CAST(SUM(archived = 1) AS UNSIGNED) AS archived,'
      + ' CAST(SUM(has_chs = 0 OR pending = 1) AS UNSIGNED) AS dirty'
      + ' FROM comics'
    );

    // ⑤ 收藏 Top 10
    const [favTopRows] = await pool.query(
      'SELECT c.title, COUNT(*) AS n FROM favorites f'
      + ' LEFT JOIN comics c ON c.id = f.comic_id'
      + ' GROUP BY f.comic_id, c.title ORDER BY n DESC, c.title ASC LIMIT 10'
    );
    const favTop = favTopRows.map((r) => ({ label: r.title || '(已删除)', value: Number(r.n) }));

    // ⑥ 收藏按周（最近 8 周）
    const [favWeekRows] = await pool.query(
      "SELECT DATE_FORMAT(created_at, '%m-%d') AS d, COUNT(*) AS n FROM favorites"
      + " WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 8 WEEK)"
      + ' GROUP BY d ORDER BY d ASC'
    );
    const favWeekly = favWeekRows.map((r) => ({ label: r.d, value: Number(r.n) }));

    // ⑦ 收藏题材分布：把被收藏作品的 tags 展开计数
    const [favTagRows] = await pool.query(
      'SELECT c.tags FROM favorites f JOIN comics c ON c.id = f.comic_id'
    );
    const favTagCount = Object.create(null);
    for (const row of favTagRows) {
      const arr = Array.isArray(row.tags) ? row.tags : [];
      for (const t of arr) {
        const k = String(t || '').trim();
        if (k) favTagCount[k] = (favTagCount[k] || 0) + 1;
      }
    }
    const favTags = Object.keys(favTagCount)
      .map((k) => ({ label: k, value: favTagCount[k] }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);

    // ⑧ 近 7 天的收藏 / 取消流水。fav_events 从 2026-11-30 开始记录，
    //    在此之前的取消动作没有留痕，所以「取消数」会明显偏少，这是正常现象。
    let favEvents = { add: 0, remove: 0, since: '' };
    try {
      const [evRows] = await pool.query(
        "SELECT action, COUNT(*) AS n FROM fav_events"
        + " WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)"
        + ' GROUP BY action'
      );
      const [sinceRows] = await pool.query(
        "SELECT DATE_FORMAT(MIN(created_at), '%Y-%m-%d') AS d FROM fav_events"
      );
      evRows.forEach((r) => {
        if (r.action === 'add') favEvents.add = Number(r.n);
        else if (r.action === 'remove') favEvents.remove = Number(r.n);
      });
      favEvents.since = sinceRows[0].d || '';
    } catch (_) { /* 表不存在时静默降级 */ }

    res.json({
      success: true,
      monthly, tags, status, favTop, favWeekly, favTags, favEvents,
      health: healthRows[0]
    });
  } catch (err) { next(err); }
});

/* 批量操作：归档 / 取消归档 / 删除。
   必须注册在 /api/admin/comics/:id 之前，否则 "batch" 会被当成 :id 参数。

   删除与归档的区别要记住：
   - 归档 = 前台隐藏，数据与用户收藏都保留，随时可撤销
   - 删除 = 物理删除，连带清掉所有用户收藏，不可恢复
   所以删除要求 body.confirm === 'DELETE'，并且单次上限收到 100（归档是 200）。 */
app.post('/api/admin/comics/batch', adminOnly, rateLimit('admin-batch', 20, 60 * 1000), async (req, res, next) => {
  const body = req.body || {};
  const action = String(body.action || '');
  if (action !== 'archive' && action !== 'unarchive' && action !== 'delete') {
    return bad(res, 400, 'action 只能是 archive / unarchive / delete');
  }

  // 去重 + 只保留正整数，防止传入奇怪的值
  const raw = Array.isArray(body.ids) ? body.ids : [];
  const ids = [];
  const seen = Object.create(null);
  for (const x of raw) {
    const n = parseInt(x, 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    if (seen[n]) continue;
    seen[n] = 1;
    ids.push(n);
  }
  if (!ids.length) return bad(res, 400, '请先选择作品');

  /* ---------------- 批量删除 ---------------- */
  if (action === 'delete') {
    // 双保险：前端有输入框确认，这里再挡一次直接调接口的情况
    if (String(body.confirm || '') !== 'DELETE') {
      return bad(res, 400, '批量删除需要 confirm 字段为 DELETE');
    }
    if (ids.length > 100) return bad(res, 400, '批量删除单次最多 100 部，请分批操作');

    const ph = ids.map(() => '?').join(',');
    const conn = await pool.getConnection();
    let removed = 0;
    let favN = 0;
    try {
      const [found] = await conn.query(
        'SELECT id, src_id FROM comics WHERE id IN (' + ph + ')', ids
      );
      if (!found.length) {
        await conn.rollback();
        return bad(res, 404, '所选作品都不存在');
      }
      const realIds = found.map((r) => r.id);
      const srcIds = found.map((r) => r.src_id);
      const marks = realIds.map(() => '?').join(',');

      await conn.beginTransaction();
      // comic_id 是 VARCHAR，参数要转字符串才能匹配上
      const [fav] = await conn.query(
        'DELETE FROM favorites WHERE comic_id IN (' + marks + ')',
        realIds.map(String)
      );
      favN = fav.affectedRows;
      const [del] = await conn.query(
        'DELETE FROM comics WHERE id IN (' + marks + ')', realIds
      );
      removed = del.affectedRows;
      await conn.commit();

      // 事务提交后再动文件：失败只影响「下次会不会复活」，不影响本次删除
      dropManyFromSourceJson(srcIds);
      bumpDataRev();
      scheduleRebuild();

      console.log('[admin] %s 批量删除 %d 部，连带收藏 %d 条',
        req.user.username, removed, favN);
      return res.json({ success: true, action: 'delete', removed, favorites: favN });
    } catch (err) {
      await conn.rollback().catch(() => {});
      return next(err);
    } finally {
      conn.release();
    }
  }

  /* ---------------- 归档 / 取消归档 ---------------- */
  if (ids.length > 200) return bad(res, 400, '单次最多处理 200 部，请分批操作');

  const ph = ids.map(() => '?').join(',');
  try {
    const target = action === 'archive' ? 1 : 0;
    const [result] = await pool.query(
      'UPDATE comics SET archived = ? WHERE id IN (' + ph + ')',
      [target].concat(ids)
    );

    // 归档时告诉前端「有多少条收藏会被隐藏」，让操作者心里有数
    let favorited = 0;
    if (target === 1) {
      const [rows] = await pool.query(
        'SELECT COUNT(*) AS n FROM favorites WHERE comic_id IN ('
        + ids.map(() => '?').join(',') + ')',
        ids.map(String)   // favorites.comic_id 是 VARCHAR，必须转字符串匹配
      );
      favorited = rows[0].n;
    }

    console.log('[admin] %s 批量%s %d 部（实际影响 %d）',
      req.user.username, action === 'archive' ? '归档' : '恢复', ids.length, result.affectedRows);
    res.json({ success: true, affected: result.affectedRows, favorited });
  } catch (err) { next(err); }
});

app.post('/api/admin/comics/:id', adminOnly, rateLimit('admin-write', 60, 60 * 1000), async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return bad(res, 400, 'id 不合法');

  const body = req.body || {};
  const sets = [];
  const params = [];

  if (Object.prototype.hasOwnProperty.call(body, 'title')) {
    const v = String(body.title || '').trim();
    if (!v || v.length > 200) return bad(res, 400, '标题需为 1-200 字');
    sets.push('title = ?'); params.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'chapter')) {
    const v = String(body.chapter || '').trim();
    if (v.length > 200) return bad(res, 400, '章节名过长');
    sets.push('chapter = ?'); params.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'status')) {
    const v = String(body.status || '').trim();
    if (!['连载中', '已完结'].includes(v)) return bad(res, 400, '状态只能是「连载中」或「已完结」');
    sets.push('status = ?'); params.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'heat')) {
    const v = parseInt(body.heat, 10);
    if (!Number.isFinite(v) || v < 0) return bad(res, 400, '热度需为非负整数');
    sets.push('heat = ?'); params.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'rating')) {
    const v = Number(body.rating);
    if (!Number.isFinite(v) || v < 0 || v > 10) return bad(res, 400, '评分需在 0-10 之间');
    sets.push('rating = ?'); params.push(Math.round(v * 10) / 10);
  }

  if (!sets.length) return bad(res, 400, '没有需要修改的字段');

  try {
    const [before] = await pool.execute('SELECT src_id FROM comics WHERE id = ? LIMIT 1', [id]);
    const [result] = await pool.execute(
      'UPDATE comics SET ' + sets.join(', ') + ' WHERE id = ?', params.concat([id])
    );
    if (!result.affectedRows) return bad(res, 404, '作品不存在');

    // 同步到抓取源 JSON，再异步重建静态 data.js
    const jsonPatch = {};
    if (Object.prototype.hasOwnProperty.call(body, 'title')) jsonPatch.title = String(body.title).trim();
    if (Object.prototype.hasOwnProperty.call(body, 'chapter')) jsonPatch.chapter = String(body.chapter || '').trim();
    if (Object.prototype.hasOwnProperty.call(body, 'status')) jsonPatch.status = String(body.status).trim();
    if (Object.prototype.hasOwnProperty.call(body, 'heat')) jsonPatch.heat = parseInt(body.heat, 10) || 0;
    if (Object.prototype.hasOwnProperty.call(body, 'rating')) {
      jsonPatch.rating = Math.round((Number(body.rating) || 0) * 10) / 10;
    }
    const inJson = before.length ? patchSourceJson(before[0].src_id, jsonPatch) : false;
    bumpDataRev();
    scheduleRebuild();

    const [rows] = await pool.execute('SELECT ' + ADMIN_COLUMNS + ' FROM comics WHERE id = ?', [id]);
    console.log('[admin] %s 修改 comics#%d（%s），源 JSON %s',
      req.user.username, id, sets.join(', '), inJson ? '已同步' : '未命中');
    res.json({ success: true, item: rows[0], source_json: inJson, rebuild: 'scheduled' });
  } catch (err) { next(err); }
});

/* 从抓取源 JSON 里摘掉一条。
 * 为什么必须做：导入是「只增改、不删除」，JSON 里留着的话，
 * 每天 04:30 的定时任务会把它重新导回来，等于白删。 */
const SOURCE_JSON = path.join(__dirname, 'data', 'guazi_comics.json');

function dropFromSourceJson(srcId) {
  try {
    if (!srcId || !fs.existsSync(SOURCE_JSON)) return false;
    const list = JSON.parse(fs.readFileSync(SOURCE_JSON, 'utf8'));
    if (!Array.isArray(list)) return false;
    const next = list.filter((x) => String(x.srcId) !== String(srcId));
    if (next.length === list.length) return false;
    fs.writeFileSync(SOURCE_JSON, JSON.stringify(next, null, 1), 'utf8');
    return true;
  } catch (err) {
    console.warn('[admin] 同步源 JSON 失败：' + err.message);
    return false;
  }
}

/* 批量版：一次性读写 JSON。逐个调用 dropFromSourceJson 会重复读写整份文件，
   删 100 部就是 100 次「读 1.2MB + 写 1.2MB」，明显浪费。 */
function dropManyFromSourceJson(srcIds) {
  try {
    if (!Array.isArray(srcIds) || !srcIds.length || !fs.existsSync(SOURCE_JSON)) return 0;
    const list = JSON.parse(fs.readFileSync(SOURCE_JSON, 'utf8'));
    if (!Array.isArray(list)) return 0;
    const drop = Object.create(null);
    srcIds.forEach((id) => { drop[String(id)] = 1; });
    const next = list.filter((x) => !drop[String(x.srcId)]);
    const removed = list.length - next.length;
    if (removed) fs.writeFileSync(SOURCE_JSON, JSON.stringify(next, null, 1), 'utf8');
    return removed;
  } catch (err) {
    console.warn('[admin] 批量同步源 JSON 失败：' + err.message);
    return 0;
  }
}

/* 把后台的修改同步回抓取源 JSON。
 * data.js 是从 JSON 构建的，不改 JSON 直接重建，会把刚才的修改覆盖回旧值。 */
function patchSourceJson(srcId, patch) {
  try {
    if (!srcId || !fs.existsSync(SOURCE_JSON)) return false;
    const list = JSON.parse(fs.readFileSync(SOURCE_JSON, 'utf8'));
    if (!Array.isArray(list)) return false;
    const item = list.find((x) => String(x.srcId) === String(srcId));
    if (!item) return false;
    Object.assign(item, patch);
    fs.writeFileSync(SOURCE_JSON, JSON.stringify(list, null, 1), 'utf8');
    return true;
  } catch (err) {
    console.warn('[admin] 同步源 JSON 失败：' + err.message);
    return false;
  }
}

/* 数据修订号 +1：让 /api/comics/bootstrap 的 ETag 失效，
 * 前端下次带旧 ETag 请求时不会再拿到 304，从而拉到最新数据。 */
function bumpDataRev() {
  pool.execute("UPDATE meta SET v = CAST(v AS UNSIGNED) + 1 WHERE k = 'data_rev'")
    .catch((e) => console.warn('[admin] bump data_rev 失败：' + e.message));
}

/* 异步重建静态 data.js（0.2 秒左右，不阻塞请求）。
 * 连续改多条时用 1.2 秒防抖，只跑最后一次。 */
let rebuildTimer = null;
let rebuilding = false;

function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(async () => {
    if (rebuilding) return; // 上一轮还没跑完就跳过，反正下次改动还会触发
    rebuilding = true;

    // 重建前先把「已归档」名单落盘：build_data.py 只读 JSON，不知道哪些被归档了，
    // 不先导出的话，手动点「重建静态数据」会把归档的作品又写回 data.js，
    // 前台首屏会闪出来（API 随后再把它过滤掉）。
    try {
      const [rows] = await pool.execute('SELECT src_id FROM comics WHERE archived = 1');
      const txt = rows.length ? rows.map((r) => r.src_id).join('\n') + '\n' : '';
      fs.writeFileSync(path.join(__dirname, 'data', 'archived_src_ids.txt'), txt);
    } catch (err) {
      // 数据库不可用时保持原文件不动，宁可少剔除也不要清空错误地全放出来
      console.warn('[admin] 导出归档名单失败：' + err.message);
    }

    let py = process.env.BUILD_PYTHON || path.join(__dirname, '.venv-scrape', 'bin', 'python');
    if (!fs.existsSync(py)) py = process.platform === 'win32' ? 'python' : 'python3';
    const script = path.join(__dirname, 'tools', 'build_data.py');
    if (!fs.existsSync(script)) { rebuilding = false; return; }

    const child = spawn(py, [script], { cwd: __dirname, stdio: 'ignore' });
    child.on('error', (err) => {
      rebuilding = false;
      console.warn('[admin] 重建静态数据失败：' + err.message);
    });
    child.on('exit', (code) => {
      rebuilding = false;
      console.log('[admin] 静态数据重建完成（exit=%s）', code);
    });
  }, 1200);
}

app.delete('/api/admin/comics/:id', adminOnly, rateLimit('admin-del', 30, 60 * 1000), async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return bad(res, 400, 'id 不合法');

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [found] = await conn.execute('SELECT src_id FROM comics WHERE id = ?', [id]);
    if (!found.length) {
      await conn.rollback();
      return bad(res, 404, '作品不存在');
    }
    const srcId = found[0].src_id;
    // favorites.comic_id 是 VARCHAR 且没有外键，删除作品时要顺手清掉收藏
    const [fav] = await conn.execute('DELETE FROM favorites WHERE comic_id = ?', [String(id)]);
    const [result] = await conn.execute('DELETE FROM comics WHERE id = ?', [id]);
    if (!result.affectedRows) {
      await conn.rollback();
      return bad(res, 404, '作品不存在');
    }
    await conn.commit();

    // 事务提交后再动文件：失败了只影响「下次会不会复活」，不影响本次删除
    const fromJson = dropFromSourceJson(srcId);
    bumpDataRev();
    if (fromJson) scheduleRebuild();
    console.log('[admin] %s 删除 comics#%d（src_id=%s），连带收藏 %d 条，源 JSON %s',
      req.user.username, id, srcId, fav.affectedRows, fromJson ? '已移除' : '未命中');
    res.json({
      success: true,
      removed: result.affectedRows,
      favorites: fav.affectedRows,
      source_json: fromJson
    });
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
});

// 触发「把 data/guazi_comics.json 导入数据库」，返回 FastAPI 的任务 id
app.post('/api/admin/import', adminOnly, rateLimit('admin-import', 6, 60 * 1000), async (req, res, next) => {
  try {
    const data = await callApi('POST', '/api/ops/comics/import', {});
    console.log('[admin] %s 触发数据导入：%s', req.user.username, (data.task || {}).id || '?');
    res.json({ success: true, task: data.task || null });
  } catch (err) { next(err); }
});

// 查询导入任务状态（透传 FastAPI）
app.get('/api/admin/tasks/:id', adminOnly, async (req, res, next) => {
  try {
    const data = await callApi('GET', '/api/ops/tasks/' + encodeURIComponent(req.params.id));
    res.json(data);
  } catch (err) { next(err); }
});

/* ---------------- 后台：概览 / 用户 / 收藏 / 系统 ---------------- */
app.get('/api/admin/overview', adminOnly, async (_req, res, next) => {
  try {
    const [statRows] = await pool.execute(
      "SELECT COUNT(*) AS total,"
      + " CAST(SUM(status = '连载中') AS UNSIGNED) AS serial,"
      + " CAST(SUM(status = '已完结') AS UNSIGNED) AS done,"
      + " DATE_FORMAT(MAX(updated), '%Y-%m-%d') AS last_updated FROM comics"
    );
    const [recent] = await pool.query(
      "SELECT id, title, chapter, DATE_FORMAT(updated, '%Y-%m-%d') AS updated"
      + ' FROM comics ORDER BY updated DESC, id DESC LIMIT 8'
    );
    const [topFav] = await pool.query(
      'SELECT f.comic_id AS id, COUNT(*) AS n, c.title FROM favorites f'
      + ' LEFT JOIN comics c ON c.id = f.comic_id'
      + ' GROUP BY f.comic_id, c.title ORDER BY n DESC LIMIT 5'
    );
    res.json({ success: true, stats: statRows[0], recent, top_favorites: topFav });
  } catch (err) { next(err); }
});

app.get('/api/admin/users', adminOnly, rateLimit('admin-users', 120, 60 * 1000), async (req, res, next) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const size = Math.min(50, Math.max(1, parseInt(req.query.page_size, 10) || 20));
  const keyword = String(req.query.q || '').trim();
  // 搜索范围：id / email / username（其他值一律回落到用户名）
  const rawIn = String(req.query.in);
  const inField = rawIn === 'id' || rawIn === 'email' ? rawIn : 'username';
  const orderSql = String(req.query.order).toLowerCase() === 'desc' ? 'DESC' : 'ASC';

  const where = [];
  const params = [];
  if (keyword) {
    if (inField === 'id') {
      const num = parseInt(keyword, 10);
      where.push('u.id = ?');
      params.push(Number.isFinite(num) ? num : -1);
    } else if (inField === 'email') {
      where.push('u.email LIKE ?');
      params.push('%' + keyword + '%');
    } else {
      where.push('u.username LIKE ?');
      params.push('%' + keyword + '%');
    }
  }
  const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';

  try {
    const [countRows] = await pool.execute('SELECT COUNT(*) AS n FROM users u' + whereSql, params);
    const offset = (page - 1) * size;
    const [rows] = await pool.query(
      'SELECT u.id, u.username, u.email, u.is_admin,'
      + " DATE_FORMAT(CONVERT_TZ(u.created_at, '+00:00', '+08:00'), '%Y-%m-%d %H:%i') AS created_at,"
      + " DATE_FORMAT(CONVERT_TZ(u.last_login, '+00:00', '+08:00'), '%Y-%m-%d %H:%i') AS last_login,"
      + ' (SELECT COUNT(*) FROM favorites f WHERE f.user_id = u.id) AS favs'
      + ' FROM users u' + whereSql + ' ORDER BY u.id ' + orderSql
      + ' LIMIT ' + size + ' OFFSET ' + offset,
      params
    );
    res.json({
      success: true, page, page_size: size, total: countRows[0].n,
      list: rows.map((r) => ({
        id: r.id,
        username: r.username,
        // 邮箱只读展示：换绑涉及所有权验证，后台不提供编辑入口
        email: r.email || '',
        is_admin: Number(r.is_admin) === 1 ? 1 : 0,
        admin: Number(r.is_admin) === 1,
        created_at: r.created_at,
        last_login: r.last_login,
        favs: r.favs
      }))
    });
  } catch (err) { next(err); }
});

/** 新建用户（管理员操作） */
app.post('/api/admin/users', adminOnly, rateLimit('admin-user-new', 20, 60 * 1000), async (req, res, next) => {
  const body = req.body || {};
  const username = String(body.username || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const isAdmin = body.is_admin === true || body.is_admin === 1 || body.is_admin === '1' ? 1 : 0;

  if (!USERNAME_RE.test(username)) return bad(res, 400, '用户名需为 2-20 位中文、字母、数字或下划线');
  const ncNew = checkUsername(username);
  if (!ncNew.ok) return bad(res, 400, ncNew.message);
  // 后台建号与前台注册保持一致：邮箱必填。
  // 当前没有「用户自己补邮箱」的入口（换绑接口返回 403），建号不填就会留下无法找回的账号。
  if (!email) return bad(res, 400, '请填写邮箱');
  if (!EMAIL_RE.test(email)) return bad(res, 400, '邮箱格式不正确');
  if (password.length < 6 || password.length > 64) return bad(res, 400, '密码长度需为 6-64 位');

  try {
    const [exists] = await pool.execute('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
    if (exists.length) return bad(res, 409, '该用户名已被注册');
    const [mailTaken] = await pool.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
    if (mailTaken.length) return bad(res, 409, '该邮箱已被注册');
    const hash = await bcrypt.hash(password, 10);

    // id 由 insertNewUser 统一分配（id_seq 单调递增），与注册接口共用同一套逻辑
    const result = await insertNewUser(username, email || null, hash, isAdmin);

    console.log('[admin] %s 新建用户 %s（id=%s, admin=%d）', req.user.username, username, result.insertId, isAdmin);
    res.status(201).json({
      success: true,
      user: { id: result.insertId, username, admin: !!isAdmin }
    });
  } catch (err) { next(err); }
});

/** 修改用户：用户名 / 邮箱 / 权限 / 重置密码（站长账号只能改用户名） */
app.post('/api/admin/users/:id', adminOnly, rateLimit('admin-user-edit', 40, 60 * 1000), async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return bad(res, 400, 'id 不合法');

  const body = req.body || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const sets = [];
  const params = [];

  if (has('username')) {
    const v = String(body.username || '').trim();
    if (!USERNAME_RE.test(v)) return bad(res, 400, '用户名需为 2-20 位中文、字母、数字或下划线');
    const ncEdit = checkUsername(v);
    if (!ncEdit.ok) return bad(res, 400, ncEdit.message);
    sets.push('username = ?'); params.push(v);
  }
  if (has('email')) {
    const v = String(body.email || '').trim().toLowerCase();
    if (!v) return bad(res, 400, '邮箱不能为空');
    if (!EMAIL_RE.test(v)) return bad(res, 400, '邮箱格式不正确');
    sets.push('email = ?'); params.push(v);
  }

  let nextAdmin = null;
  if (has('is_admin')) {
    nextAdmin = body.is_admin === true || body.is_admin === 1 || body.is_admin === '1' ? 1 : 0;
    sets.push('is_admin = ?'); params.push(nextAdmin);
  }
  if (has('password')) {
    const pw = String(body.password || '');
    if (pw.length < 6 || pw.length > 64) return bad(res, 400, '密码长度需为 6-64 位');
    sets.push('password = ?'); params.push(await bcrypt.hash(pw, 10));
  }
  if (!sets.length) return bad(res, 400, '没有需要修改的字段');

  try {
    const [target] = await pool.execute('SELECT id, username, is_admin FROM users WHERE id = ? LIMIT 1', [id]);
    if (!target.length) return bad(res, 404, '用户不存在');

    // 站长账号（id=1）是超级管理员：永远是管理员，不能降权、不能删、不能改密码，只能改用户名
    const isRoot = id === 1;
    if (isRoot && nextAdmin === 0) return bad(res, 400, '站长账号不能取消管理员权限');
    if (isRoot && has('password')) return bad(res, 400, '站长账号不能在此修改密码');
    // 站长邮箱是找回账号的最后凭据，界面已禁用，服务端再拦一次
    if (isRoot && has('email')) return bad(res, 400, '站长账号的邮箱不能修改');

    // 两道保护：不能把自己降级；不能把最后一个管理员降级
    if (nextAdmin === 0) {
      if (id === req.user.id) return bad(res, 400, '不能取消自己的管理员权限');
      const [adminRows] = await pool.execute('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1');
      if (Number(target[0].is_admin) === 1 && adminRows[0].n <= 1) {
        return bad(res, 400, '至少要保留一个管理员');
      }
    }

    await pool.execute('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', params.concat([id]));
    console.log('[admin] %s 修改用户 #%d（%s）', req.user.username, id, sets.join(', '));
    res.json({ success: true });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      const m = String(err.message || '');
      if (/email/i.test(m)) return bad(res, 409, '该邮箱已被占用');
      return bad(res, 409, '该用户名已被占用');
    }
    next(err);
  }
});

/** 删除用户（收藏由外键 ON DELETE CASCADE 一起清掉） */
app.delete('/api/admin/users/:id', adminOnly, rateLimit('admin-user-del', 20, 60 * 1000), async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return bad(res, 400, 'id 不合法');
  if (id === 1) return bad(res, 400, '站长账号不能删除');
  if (id === req.user.id) return bad(res, 400, '不能删除当前登录的账号');

  try {
    const [target] = await pool.execute('SELECT id, username, is_admin FROM users WHERE id = ? LIMIT 1', [id]);
    if (!target.length) return bad(res, 404, '用户不存在');

    if (Number(target[0].is_admin) === 1) {
      const [adminRows] = await pool.execute('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1');
      if (adminRows[0].n <= 1) return bad(res, 400, '至少要保留一个管理员');
    }
    const [result] = await pool.execute('DELETE FROM users WHERE id = ?', [id]);
    console.log('[admin] %s 删除用户 %s(#%d)', req.user.username, target[0].username, id);
    res.json({ success: true, removed: result.affectedRows });
  } catch (err) { next(err); }
});

/** 手动触发静态数据重建 */
app.post('/api/admin/rebuild', adminOnly, rateLimit('admin-rebuild', 10, 60 * 1000), (req, res) => {
  scheduleRebuild();
  console.log('[admin] %s 手动触发静态数据重建', req.user.username);
  res.json({ success: true, rebuild: 'scheduled' });
});

app.get('/api/admin/favorites', adminOnly, async (_req, res, next) => {
  try {
    const [totalRows] = await pool.query(
      'SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS users FROM favorites'
    );
    const [top] = await pool.query(
      'SELECT f.comic_id AS id, COUNT(*) AS n, c.title, c.status, c.cover FROM favorites f'
      + ' LEFT JOIN comics c ON c.id = f.comic_id'
      + ' GROUP BY f.comic_id, c.title, c.status, c.cover ORDER BY n DESC LIMIT 20'
    );
    res.json({ success: true, total: totalRows[0].n, users: totalRows[0].users, top });
  } catch (err) { next(err); }
});

/* 系统状态里「数据库 / 数据接口 / 三项计数」开销大：
   一次连库 + 一次本机 HTTP + 三个 COUNT。后台页面 2 秒轮询一次，
   会把 FastAPI 的 api-out.log 刷成每分钟 30 条 /api/health（一天 4MB）。
   所以这三项做 30 秒缓存；进程内存、运行时长、服务器时间仍然每次实时读，
   轮询看起来照样是「活的」。 */
let sysProbeCache = { at: 0, db: null, api: null, counts: null };
const SYS_PROBE_TTL = 30 * 1000;

app.get('/api/admin/system', adminOnly, async (_req, res, next) => {
  const mem = process.memoryUsage();
  const now = Date.now();

  let { db, api, counts } = sysProbeCache;
  if (!db || now - sysProbeCache.at > SYS_PROBE_TTL) {
    db = { status: 'down', version: '' };
    try {
      const [rows] = await pool.query('SELECT VERSION() AS v');
      db = { status: 'up', version: rows[0].v };
    } catch (_) { /* 保持 down */ }

    api = null;
    try {
      api = await callApi('GET', '/api/health');
    } catch (err) {
      api = { success: false, error: err.message };
    }

    counts = {};
    try {
      const [rows] = await pool.query(
        'SELECT (SELECT COUNT(*) FROM comics) AS comics,'
        + ' (SELECT COUNT(*) FROM users) AS users,'
        + ' (SELECT COUNT(*) FROM favorites) AS favorites'
      );
      counts = rows[0];
    } catch (_) { /* 忽略 */ }

    sysProbeCache = { at: now, db, api, counts };
  }

  res.json({
    success: true,
    node: {
      version: process.version,
      uptime: Math.round(process.uptime()),
      rss_mb: Math.round((mem.rss / 1048576) * 10) / 10
    },
    db, api, counts,
    // 缓存命中时告诉前端这份状态数据多旧，避免误读
    probe_age: Math.round((now - sysProbeCache.at) / 1000),
    // 统一输出北京时间（服务器系统时区是 UTC，且中国无夏令时，直接 +8h）
    time: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
  });
});

// 日志模块：读取 logs/ 目录，返回日志文件列表与内容
// 每天 04:30 的每日更新会往 logs/update-YYYY-MM-DD.log 写详细进程
app.get('/api/admin/logs', adminOnly, async (req, res, next) => {
  const LOG_DIR = path.join(__dirname, 'logs');
  const file = req.query.file;
  try {
    // 指定了文件名 → 返回该文件内容（带行数上限，避免超大文件撑爆响应）
    if (file) {
      const name = String(file).replace(/[\\/]/g, ''); // 只取文件名，防止目录穿越
      const full = path.join(LOG_DIR, name);
      if (!fs.existsSync(full)) return bad(res, 404, '日志不存在');
      const raw = fs.readFileSync(full, 'utf8');
      const lines = raw.split(/\r?\n/);
      const maxLines = 4000;
      const truncated = lines.length > maxLines;
      // 只返回末尾（最新）部分，最新进程在最下面
      const tail = lines.slice(-maxLines).join('\n');
      const st = fs.statSync(full);
      return res.json({
        success: true,
        name,
        size: st.size,
        mtime: st.mtimeMs,
        lines: lines.length,
        truncated,
        content: tail
      });
    }
    // 否则列出日志目录下的所有文件（按修改时间倒序）
    // 每日更新日志只保留最近 7 天：更早的由 tools/archive_logs.js 并入 update-history.log。
    // 这里再挡一次，避免归档脚本没跑时下拉被历史文件撑长。
    const keepFrom = new Date();
    keepFrom.setHours(0, 0, 0, 0);
    keepFrom.setDate(keepFrom.getDate() - 6);      // 含今天共 7 天

    let names = [];
    if (fs.existsSync(LOG_DIR)) {
      names = fs.readdirSync(LOG_DIR)
        .filter((n) => /\.log$/.test(n))
        .filter((n) => {
          const m = /^update-(\d{4})-(\d{2})-(\d{2})\.log$/.exec(n);
          if (!m) return true;                     // 归档文件与 PM2 日志不受限制
          const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
          return day >= keepFrom;
        })
        .map((n) => {
          const st = fs.statSync(path.join(LOG_DIR, n));
          return { name: n, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
    }
    res.json({ success: true, list: names });
  } catch (err) { next(err); }
});

// 任务列表（导入页展示最近 10 条）
app.get('/api/admin/tasks', adminOnly, async (_req, res, next) => {
  try {
    const data = await callApi('GET', '/api/ops/tasks?limit=10');
    // FastAPI 直接返回数组；统一包成 { success, list } 方便前端处理
    res.json({ success: true, list: Array.isArray(data) ? data : (data.list || []) });
  } catch (err) { next(err); }
});

/* ---------------- 全站数据更新控制 ----------------
 * 两个文件：
 *   data/update-control.json  { "auto": false }   定时任务（cron）先读它，false/缺失一律跳过
 *   data/update-run.json      最近一次手动触发的进程信息，用于后台显示进度
 * 手动执行走 tools/server_daily_update.sh，环境变量 YY_MANUAL_UPDATE=1 跳过自动开关。
 */
const UPDATE_SCRIPT = path.join(__dirname, 'tools', 'server_daily_update.sh');
const UPDATE_CONTROL_FILE = path.join(__dirname, 'data', 'update-control.json');
const UPDATE_RUN_FILE = path.join(__dirname, 'data', 'update-run.json');
const UPDATE_LOG_DIR = path.join(__dirname, 'logs');

function shanghaiDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function readUpdateControl() {
  try {
    const raw = JSON.parse(fs.readFileSync(UPDATE_CONTROL_FILE, 'utf8'));
    return {
      auto: raw && raw.auto === true,
      changedAt: (raw && raw.changedAt) || '',
      changedBy: (raw && raw.changedBy) || ''
    };
  } catch (e) {
    return { auto: false, changedAt: '', changedBy: '' };   // 默认暂停，fail-safe
  }
}

function writeUpdateControl(auto, by) {
  fs.mkdirSync(path.dirname(UPDATE_CONTROL_FILE), { recursive: true });
  const data = {
    auto: !!auto,
    changedAt: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' '),
    changedBy: by || ''
  };
  const tmp = UPDATE_CONTROL_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, UPDATE_CONTROL_FILE);
  return data;
}

function readUpdateRun() {
  try { return JSON.parse(fs.readFileSync(UPDATE_RUN_FILE, 'utf8')) || null; }
  catch (e) { return null; }
}

function writeUpdateRun(run) {
  try {
    fs.mkdirSync(path.dirname(UPDATE_RUN_FILE), { recursive: true });
    fs.writeFileSync(UPDATE_RUN_FILE, JSON.stringify(run, null, 2) + '\n');
  } catch (e) { console.warn('[update] 写运行状态失败：' + e.message); }
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}

function tailFile(file, maxLines) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split(/\r?\n/);
    const tail = lines.slice(-maxLines).join('\n');
    return tail.length > 12000 ? tail.slice(-12000) : tail;
  } catch (e) { return ''; }
}

function updateStatusPayload() {
  const control = readUpdateControl();
  const run = readUpdateRun();
  const running = !!(run && pidAlive(run.pid));
  const logName = (run && run.logFile) || ('update-' + shanghaiDate() + '.log');
  return {
    success: true,
    auto: control.auto,
    changedAt: control.changedAt,
    changedBy: control.changedBy,
    running,
    mode: run ? run.mode : '',
    startedAt: run ? run.startedAt : '',
    startedBy: run ? run.startedBy : '',
    finishedAt: run && !running ? (run.finishedAt || '') : '',
    exitCode: run && !running && typeof run.exitCode === 'number' ? run.exitCode : null,
    logFile: logName,
    tail: tailFile(path.join(UPDATE_LOG_DIR, logName), 80),
    canRun: process.platform !== 'win32' && fs.existsSync(UPDATE_SCRIPT)
  };
}

app.get('/api/admin/update/status', adminOnly, (_req, res) => {
  res.json(updateStatusPayload());
});

app.post('/api/admin/update/settings', adminOnly, rateLimit('admin-update-settings', 30, 60 * 1000), (req, res, next) => {
  const auto = req.body && req.body.auto;
  if (typeof auto !== 'boolean') return bad(res, 400, 'auto 必须是 true 或 false');
  try {
    const saved = writeUpdateControl(auto, req.user.username);
    console.log('[update] %s 将自动更新设为 %s', req.user.username, auto ? '开启' : '暂停');
    res.json({ success: true, auto: saved.auto, changedAt: saved.changedAt, changedBy: saved.changedBy });
  } catch (err) { next(err); }
});

app.post('/api/admin/update/run', adminOnly, rateLimit('admin-update-run', 6, 60 * 1000), (req, res, next) => {
  const mode = req.body && req.body.mode === 'full' ? 'full' : 'incremental';
  if (req.body && req.body.mode && req.body.mode !== 'incremental' && req.body.mode !== 'full') {
    return bad(res, 400, 'mode 只能是 incremental 或 full');
  }
  if (mode === 'full' && !(req.body && req.body.confirm === true)) {
    return bad(res, 400, '全量回刷需要二次确认（confirm=true）');
  }
  if (process.platform === 'win32' || !fs.existsSync(UPDATE_SCRIPT)) {
    return bad(res, 503, '当前环境不是 Linux 服务器部署，无法执行更新脚本');
  }
  const current = readUpdateRun();
  if (current && pidAlive(current.pid)) {
    return bad(res, 409, '已有更新任务在执行，请等待结束（或到更新日志查看进度）');
  }

  try {
    fs.mkdirSync(UPDATE_LOG_DIR, { recursive: true });
    const logFile = 'update-' + shanghaiDate() + '.log';
    const child = spawn('bash', [UPDATE_SCRIPT, mode], {
      cwd: __dirname,
      env: Object.assign({}, process.env, { YY_MANUAL_UPDATE: '1' }),
      detached: true,
      stdio: 'ignore'
    });
    child.on('error', (err) => {
      console.error('[update] 启动更新失败：' + err.message);
      writeUpdateRun({
        pid: 0, mode, startedAt: '', startedBy: req.user.username, logFile,
        finishedAt: new Date().toISOString(), error: err.message
      });
    });
    child.unref();

    const startedAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const run = {
      pid: child.pid, mode, startedAt, startedBy: req.user.username, logFile
    };
    writeUpdateRun(run);
    child.on('exit', (code) => {
      const cur = readUpdateRun();
      // 只更新仍属于本进程的记录，避免覆盖新的任务
      if (cur && cur.pid === child.pid) {
        cur.finishedAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
        cur.exitCode = typeof code === 'number' ? code : -1;
        writeUpdateRun(cur);
      }
    });

    console.log('[update] %s 触发%s更新（pid=%d）', req.user.username,
      mode === 'full' ? '全量' : '增量', child.pid);
    res.json({ success: true, message: (mode === 'full' ? '全量回刷' : '增量更新') + '已启动', run });
  } catch (err) { next(err); }
});

/* ---------------- 兜底 ---------------- */
app.use('/api', (_req, res) => bad(res, 404, '接口不存在'));

// 页面找不到时给一个可点的 404 页；图片/脚本等静态资源仍按原样返回状态码
app.use((req, res, next) => {
  if (req.method !== 'GET' || !req.accepts('html')) return next();
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

app.use((err, _req, res, _next) => {
  console.error('[error]', err.code || '', err.message);
  if (err.code === 'ER_NO_SUCH_TABLE') {
    return bad(res, 500, '数据表不存在，请先执行建表语句');
  }
  if (err.code === 'ECONNREFUSED' || err.code === 'PROTOCOL_CONNECTION_LOST') {
    return bad(res, 503, '数据库不可用，请检查 MySQL 是否启动');
  }
  return bad(res, 500, '服务器内部错误');
});

const server = app.listen(PORT, () => {
  console.log(`服务已启动：http://localhost:${PORT}`);
  console.log(`静态站点目录：${path.join(__dirname, 'public')}`);
});

['SIGINT', 'SIGTERM'].forEach((sig) => {
  process.on(sig, () => {
    console.log('\n正在关闭服务…');
    server.close(() => pool.end().finally(() => process.exit(0)));
  });
});
