/**
 * 账号安全相关数据：邮箱验证状态、一次性令牌（验证 / 重置密码）。
 *
 * 不改 users 表结构（线上老库没有迁移脚本也能跑）：
 *   新建 user_security 表记录 email_verified；
 *   新建 account_tokens 表存 token 的 SHA-256 摘要（不落明文）；
 *   首次访问时自动 CREATE TABLE IF NOT EXISTS，低风险、幂等。
 */
'use strict';

const crypto = require('crypto');
const pool = require('./db');
const { APP_BASE_URL, MAIL_ENABLED } = require('./config');
const mailer = require('./mailer');

let schemaReady = null;

async function schemaUsable() {
  await pool.query('SELECT 1 FROM user_security LIMIT 1');
  await pool.query('SELECT 1 FROM account_tokens LIMIT 1');
}

async function createSchema() {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS user_security ('
    + ' user_id INT UNSIGNED NOT NULL PRIMARY KEY,'
    + ' email_verified TINYINT(1) NOT NULL DEFAULT 0,'
    + ' email_verified_at DATETIME NULL DEFAULT NULL'
    + ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci'
  );
  await pool.query(
    'CREATE TABLE IF NOT EXISTS account_tokens ('
    + ' id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,'
    + ' user_id INT UNSIGNED NOT NULL,'
    + ' kind VARCHAR(16) NOT NULL,'
    + ' token_hash CHAR(64) NOT NULL,'
    + ' expires_at DATETIME NOT NULL,'
    + ' used_at DATETIME NULL DEFAULT NULL,'
    + ' created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,'
    + ' UNIQUE KEY uk_token_hash (token_hash),'
    + ' KEY idx_user_kind (user_id, kind)'
    + ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci'
  );
}

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await createSchema();
      } catch (err) {
        // 线上数据库账号常只有 SELECT/INSERT/UPDATE（没有 CREATE）；
        // 表已由管理员提前建好时直接放行，避免每次请求都去建表被拒。
        const noPriv = err && (err.errno === 1142 || err.errno === 1044
          || /CREATE command denied|command denied/i.test(err.message || ''));
        if (!noPriv) throw err;
        await schemaUsable();   // 表不存在会抛错，仍按失败处理
      }
    })().catch((err) => {
      schemaReady = null;   // 下次调用重试
      throw err;
    });
  }
  return schemaReady;
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

/** 读取验证状态；表还没建好或数据库异常时按「未验证」处理 */
async function securityInfo(userId) {
  let verified = false;
  try {
    await ensureSchema();
    const [rows] = await pool.execute(
      'SELECT email_verified FROM user_security WHERE user_id = ? LIMIT 1', [userId]
    );
    verified = !!(rows.length && Number(rows[0].email_verified) === 1);
  } catch (err) {
    console.warn('[account] 读取邮箱验证状态失败：' + err.message);
  }
  return { emailVerified: verified, mailEnabled: MAIL_ENABLED };
}

/** 给接口响应里的 user 补上验证状态字段（失败不阻塞主流程） */
async function attachSecurity(user) {
  if (!user) return user;
  const info = await securityInfo(user.id);
  return Object.assign({}, user, info);
}

/** 标记邮箱已验证；顺带清理该用户其它未用的验证令牌 */
async function markVerified(userId) {
  await ensureSchema();
  await pool.execute(
    'INSERT INTO user_security (user_id, email_verified, email_verified_at)'
    + ' VALUES (?, 1, NOW())'
    + ' ON DUPLICATE KEY UPDATE email_verified = 1, email_verified_at = NOW()',
    [userId]
  );
}

/**
 * 生成一次性令牌（返回明文，库里只存 hash）。
 * 同用户同类型旧的未用令牌作废，避免反复点发送后旧链接还能用。
 */
async function createToken(userId, kind, ttlMs) {
  await ensureSchema();
  const raw = crypto.randomBytes(32).toString('hex');
  const hash = sha256(raw);
  await pool.execute(
    'UPDATE account_tokens SET used_at = NOW() WHERE user_id = ? AND kind = ? AND used_at IS NULL',
    [userId, kind]
  );
  await pool.execute(
    'INSERT INTO account_tokens (user_id, kind, token_hash, expires_at)'
    + ' VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))',
    [userId, kind, hash, Math.floor(ttlMs / 1000)]
  );
  return raw;
}

/** 校验并消费令牌：成功返回 user_id，无效/过期/已用返回 0 */
async function consumeToken(kind, rawToken) {
  const token = String(rawToken || '').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) return 0;
  await ensureSchema();
  const hash = sha256(token);
  const [res] = await pool.execute(
    'UPDATE account_tokens SET used_at = NOW()'
    + ' WHERE kind = ? AND token_hash = ? AND used_at IS NULL AND expires_at > NOW()',
    [kind, hash]
  );
  if (!res.affectedRows) return 0;
  const [rows] = await pool.execute(
    'SELECT user_id FROM account_tokens WHERE token_hash = ? LIMIT 1', [hash]
  );
  return rows.length ? Number(rows[0].user_id) : 0;
}

/** 清掉某用户某类型的所有令牌（改密码 / 注销后） */
async function purgeTokens(userId, kind) {
  try {
    await ensureSchema();
    if (kind) {
      await pool.execute('DELETE FROM account_tokens WHERE user_id = ? AND kind = ?', [userId, kind]);
    } else {
      await pool.execute('DELETE FROM account_tokens WHERE user_id = ?', [userId]);
      await pool.execute('DELETE FROM user_security WHERE user_id = ?', [userId]);
    }
  } catch (err) {
    console.warn('[account] 清理令牌失败：' + err.message);
  }
}

function baseUrl(req) {
  if (APP_BASE_URL) return APP_BASE_URL;
  return (req.protocol || 'http') + '://' + (req.get ? req.get('host') : 'localhost');
}

async function sendVerification(req, user) {
  const token = await createToken(user.id, 'verify', 24 * 3600 * 1000);
  const link = baseUrl(req) + '/verify-email.html?token=' + encodeURIComponent(token);
  await mailer.sendMail({
    to: user.email,
    subject: '验证你的邮箱 · 余音的小破站',
    text: '你好，' + user.username + '：\n\n请打开下面的链接完成邮箱验证（24 小时内有效）：\n'
      + link + '\n\n如果不是你本人操作，忽略这封邮件即可。',
    html: '<p>你好，' + escapeHtml(user.username) + '：</p>'
      + '<p>请点击下面的链接完成邮箱验证（24 小时内有效）：</p>'
      + '<p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p>'
      + '<p>如果不是你本人操作，忽略这封邮件即可。</p>'
  });
}

async function sendPasswordReset(req, user) {
  const token = await createToken(user.id, 'reset', 30 * 60 * 1000);
  const link = baseUrl(req) + '/reset.html?token=' + encodeURIComponent(token);
  await mailer.sendMail({
    to: user.email,
    subject: '重置密码 · 余音的小破站',
    text: '你好，' + user.username + '：\n\n你正在重置密码，请打开下面的链接（30 分钟内有效）：\n'
      + link + '\n\n如果不是你本人操作，请忽略这封邮件，你的密码不会被修改。',
    html: '<p>你好，' + escapeHtml(user.username) + '：</p>'
      + '<p>你正在重置密码，请点击下面的链接（30 分钟内有效）：</p>'
      + '<p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p>'
      + '<p>如果不是你本人操作，请忽略这封邮件，你的密码不会被修改。</p>'
  });
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

module.exports = {
  ensureSchema,
  securityInfo,
  attachSecurity,
  markVerified,
  createToken,
  consumeToken,
  purgeTokens,
  sendVerification,
  sendPasswordReset,
  baseUrl
};
