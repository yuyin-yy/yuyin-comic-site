/**
 * 鉴权：JWT 签发与校验、管理员判定。
 * 三层门禁：公开 → auth（登录即可）→ adminOnly（管理员）。
 */
'use strict';

const jwt = require('jsonwebtoken');
const pool = require('./db');
const { JWT_SECRET, JWT_EXPIRES, ADMIN_USERS } = require('./config');
const { bad } = require('./http');

/** 签发 token。载荷只放 id 与 username，其余资料一律回库读 */
function signToken(id, username) {
  return jwt.sign({ id, username }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

/** 校验 Authorization: Bearer <token>，通过后把载荷挂到 req.user */
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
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

module.exports = { signToken, auth, isAdminUser, adminOnly };
