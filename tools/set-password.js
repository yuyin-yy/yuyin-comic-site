#!/usr/bin/env node
/**
 * 修改任意用户的登录密码（命令行）。
 *
 * 为什么需要这个脚本：
 *   后台「用户 → 编辑」对 id=1 的站长账号做了硬保护 —— 密码框禁用，
 *   服务端也会拒绝（`站长账号不能在此修改密码`）。这是为了防止误操作
 *   把唯一的登入凭据改坏、把自己锁在门外。
 *   真要改站长密码时，用这个脚本。
 *
 * 用法（在项目根目录执行）：
 *   node tools/set-password.js <用户名> <新密码>
 *   node tools/set-password.js yuyin 'MyStr0ngPass!'
 *
 * 说明：
 *   - 密码以 bcrypt(10) 存储，与注册/登录完全一致，改完立刻生效，无需重启服务。
 *   - 已有 token 不会被立即吊销（JWT 是无状态的），最长 2 小时后自然失效。
 *   - 配置从项目根目录的 sql.env 读取（与 server.js 同一份），
 *     没有则退回 .env，再没有则用环境变量。
 */
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');

// 与 server.js 保持一致：优先 sql.env
for (const f of ['sql.env', '.env']) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p)) {
    require('dotenv').config({ path: p });
    break;
  }
}

const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');

const username = (process.argv[2] || '').trim();
const password = process.argv[3] || '';

if (!username || !password) {
  console.error('用法：node tools/set-password.js <用户名> <新密码>');
  process.exit(1);
}
if (password.length < 6 || password.length > 64) {
  console.error('密码长度需为 6-64 位');
  process.exit(1);
}

(async () => {
  let conn;
  try {
    conn = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'test',
      charset: 'utf8mb4_general_ci'
    });

    const [rows] = await conn.execute(
      'SELECT id, username FROM users WHERE username = ? LIMIT 1',
      [username]
    );
    if (!rows.length) {
      console.error('用户不存在：' + username);
      process.exit(2);
    }

    const hash = await bcrypt.hash(password, 10);
    await conn.execute('UPDATE users SET password = ? WHERE id = ?', [hash, rows[0].id]);

    console.log('已修改 #' + rows[0].id + ' ' + rows[0].username + ' 的密码');
    console.log('提示：已登录的旧会话最长 2 小时后失效，若要立刻踢下线可重启服务。');
  } catch (err) {
    console.error('修改失败：' + err.message);
    process.exit(3);
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
})();
