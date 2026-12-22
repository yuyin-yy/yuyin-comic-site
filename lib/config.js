/**
 * 运行配置：环境变量与全局常量。
 * 必须最先加载 —— 其它模块依赖这里读到的 env（尤其是数据库口令与 JWT 密钥）。
 */
'use strict';

const path = require('path');

// 优先 .env，其次项目根目录的 sql.env（数据库口令单独存放的约定）
require('dotenv').config();
require('dotenv').config({ path: path.join(__dirname, '..', 'sql.env') });

const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'yy-dev-secret-change-me';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '2h';

// 数据管理后台允许的用户名（逗号分隔），作为数据库 is_admin 读不到时的兜底
const ADMIN_USERS = (process.env.ADMIN_USERS || 'yuyin')
  .split(',').map((s) => s.trim()).filter(Boolean);

// 登录态 Cookie：JWT 只放 HttpOnly Cookie，前端脚本读不到。
// COOKIE_SECURE=auto（默认）时跟随请求协议；本地 HTTP 调试能登录，HTTPS 下自动带 Secure。
const COOKIE_NAME = process.env.SESSION_COOKIE || 'yy_token';
const COOKIE_SECURE = (process.env.COOKIE_SECURE || 'auto').toLowerCase();
const COOKIE_SAMESITE = (process.env.COOKIE_SAMESITE || 'Lax');

// 站点对外地址（用于邮件里的验证 / 重置链接，不带末尾斜杠）
const APP_BASE_URL = (process.env.APP_BASE_URL || '').replace(/\/+$/, '');

// SMTP：三项都配齐才算启用，否则注册/找回里的邮件功能降级为「未启用」提示
const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_SECURE = process.env.SMTP_SECURE ? /^(1|true|yes)$/i.test(process.env.SMTP_SECURE) : SMTP_PORT === 465;
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const MAIL_FROM = process.env.MAIL_FROM || (SMTP_USER ? `余音的小破站 <${SMTP_USER}>` : '');
const MAIL_ENABLED = !!(SMTP_HOST && SMTP_USER && SMTP_PASS && MAIL_FROM);

if (!process.env.JWT_SECRET) {
  console.warn('[warn] 未配置 JWT_SECRET，正在使用开发默认值，请勿用于生产环境');
}

module.exports = {
  PORT, JWT_SECRET, JWT_EXPIRES, ADMIN_USERS,
  COOKIE_NAME, COOKIE_SECURE, COOKIE_SAMESITE, APP_BASE_URL,
  SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM, MAIL_ENABLED
};
