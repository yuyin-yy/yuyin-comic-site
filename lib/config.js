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

if (!process.env.JWT_SECRET) {
  console.warn('[warn] 未配置 JWT_SECRET，正在使用开发默认值，请勿用于生产环境');
}

module.exports = { PORT, JWT_SECRET, JWT_EXPIRES, ADMIN_USERS };
