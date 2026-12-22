/**
 * 鉴权：JWT 签发与校验、会话 Cookie、管理员判定。
 * 三层门禁：公开 → auth（登录即可）→ adminOnly（管理员）。
 *
 * 登录态只放 HttpOnly Cookie：
 *   - 前端 JS 读不到 token，XSS 无法把登录态导出；
 *   - 仍兼容 Authorization: Bearer（本地脚本 / 旧客户端 / 测试）。
 */
'use strict';

const jwt = require('jsonwebtoken');
const pool = require('./db');
const {
  JWT_SECRET, JWT_EXPIRES, ADMIN_USERS,
  COOKIE_NAME, COOKIE_SECURE, COOKIE_SAMESITE
} = require('./config');
const { bad } = require('./http');

/** 签发 token。载荷只放 id 与 username，其余资料一律回库读 */
function signToken(id, username) {
  return jwt.sign({ id, username }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

/** 把 JWT_EXPIRES（如 2h / 7d）换算成秒，用于 Cookie Max-Age */
function expiresSeconds() {
  const m = /^(\d+)\s*([smhd]?)$/i.exec(String(JWT_EXPIRES).trim());
  if (!m) return 2 * 3600;
  const n = Number(m[1]);
  const unit = (m[2] || 's').toLowerCase();
  return n * ({ s: 1, m: 60, h: 3600, d: 86400 }[unit] || 1);
}

/** 解析 Cookie 请求头为对象（不引 cookie-parser，单值足够用） */
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const key = part.slice(0, i).trim();
    if (!key) return;
    let val = part.slice(i + 1).trim();
    try { val = decodeURIComponent(val); } catch (e) { /* 原样保留 */ }
    if (!(key in out)) out[key] = val;
  });
  return out;
}

function readCookie(req, name) {
  return parseCookies(req.headers && req.headers.cookie)[name] || '';
}

function setSessionCookie(req, res, token) {
  const secureMode = COOKIE_SECURE === 'auto' ? req.secure : /^(1|true|yes)$/i.test(COOKIE_SECURE);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${COOKIE_SAMESITE}`,
    `Max-Age=${expiresSeconds()}`
  ];
  if (secureMode) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const secureMode = COOKIE_SECURE === 'auto' ? req.secure : /^(1|true|yes)$/i.test(COOKIE_SECURE);
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    `SameSite=${COOKIE_SAMESITE}`,
    'Max-Age=0'
  ];
  if (secureMode) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

/** 校验 Cookie 或 Authorization: Bearer，通过后把载荷挂到 req.user */
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const token = readCookie(req, COOKIE_NAME) || bearer;
  if (!token) return bad(res, 401, '缺少登录凭证');

  jwt.verify(token, JWT_SECRET, (err, payload) => {
    if (err) return bad(res, 403, '登录已失效，请重新登录');
    req.user = payload;
    next();
  });
}

/**
 * 是否管理员：以数据库 is_admin 为准，读不到时退回 ADMIN_USERS 环境变量。
 * 为什么不把 is_admin 写进 token：撤权后旧 token 还能用 2 小时，那是个真实的缺口。
 */
async function isAdminUser(user) {
  if (!user) return false;
  try {
    const [rows] = await pool.execute('SELECT is_admin FROM users WHERE id = ? LIMIT 1', [user.id]);
    if (rows.length && Number(rows[0].is_admin) === 1) return true;
  } catch (err) {
    console.warn('[admin] 读取 is_admin 失败，改用 ADMIN_USERS：' + err.message);
  }
  return ADMIN_USERS.includes(user.username);
}

/** 先验 token，再验是不是管理员 */
function adminOnly(req, res, next) {
  auth(req, res, () => {
    isAdminUser(req.user).then((ok) => {
      if (!ok) {
        console.warn('[admin] 拒绝：%s 不是管理员', req.user.username);
        return bad(res, 403, '没有管理权限');
      }
      next();
    }).catch(next);
  });
}

module.exports = {
  signToken, auth, isAdminUser, adminOnly,
  readCookie, setSessionCookie, clearSessionCookie, parseCookies
};
