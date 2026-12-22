/**
 * 账号安全路由：邮箱验证、找回密码、注销账号。
 *
 * 设计：
 *   - 邮箱验证 / 找回密码需要一个可用 SMTP（环境变量配置）；未配置时返回 503 MAIL_DISABLED，
 *     页面会提示「邮箱服务未启用」，不影响注册登录与收藏。
 *   - 所有发送类接口都有限流 + 冷却，避免被当成邮件轰炸机。
 *   - 找回密码无论邮箱是否存在都回同一句提示，避免借此枚举账号。
 *   - 注销账号需要登录 + 输入当前密码；站长账号（id=1）与最后一位管理员禁止注销。
 */
'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const fsp = require('fs').promises;
const path = require('path');

const pool = require('../lib/db');
const { bad } = require('../lib/http');
const rateLimit = require('../lib/rate-limit');
const { auth, clearSessionCookie } = require('../lib/security');
const { EMAIL_RE } = require('../lib/validate');
const mailer = require('../lib/mailer');
const account = require('../lib/account');

const router = express.Router();

const AVATAR_DIR = path.join(__dirname, '..', 'storage', 'avatars');
const MAIL_DISABLED_MSG = '邮箱服务未启用（管理员需配置 SMTP 后才会发信），请通过页脚 QQ 联系站长';

/** 每个邮箱 60 秒内只发一封重置邮件（内存 Map，防轰炸） */
const resetCooldown = new Map();

function mailDisabled(res) {
  return res.status(503).json({
    success: false,
    code: 'MAIL_DISABLED',
    message: MAIL_DISABLED_MSG
  });
}

/* ---------------- 发送验证邮件（需登录） ---------------- */
router.post(
  '/api/email/send-verification',
  auth,
  rateLimit('email-verify-send', 5, 10 * 60 * 1000),
  async (req, res, next) => {
    if (!mailer.enabled()) return mailDisabled(res);
    try {
      const [rows] = await pool.execute(
        'SELECT id, username, email FROM users WHERE id = ? LIMIT 1', [req.user.id]
      );
      if (!rows.length) return bad(res, 401, '账户不存在');
      const user = rows[0];
      if (!user.email) return bad(res, 400, '账号未填写邮箱');
      const info = await account.securityInfo(user.id);
      if (info.emailVerified) return res.json({ success: true, alreadyVerified: true, message: '邮箱已验证' });

      await account.sendVerification(req, user);
      console.log('[account] %s 发送邮箱验证邮件到 %s', user.username, user.email);
      res.json({ success: true, message: '验证邮件已发送，请查收（含垃圾邮件箱）' });
    } catch (err) {
      console.warn('[account] 发送验证邮件失败：' + err.message);
      if (err.code === 'MAIL_DISABLED') return mailDisabled(res);
      return bad(res, 502, '邮件发送失败，请稍后再试或联系站长');
    }
  }
);

/* ---------------- 验证邮箱（点击邮件里的链接） ---------------- */
router.post(
  '/api/email/verify',
  rateLimit('email-verify', 20, 10 * 60 * 1000),
  async (req, res, next) => {
    try {
      const userId = await account.consumeToken('verify', req.body && req.body.token);
      if (!userId) return bad(res, 400, '验证链接无效或已过期，请重新发送验证邮件');
      await account.markVerified(userId);
      res.json({ success: true, message: '邮箱验证成功' });
    } catch (err) { next(err); }
  }
);

/* ---------------- 忘记密码：发送重置邮件 ---------------- */
router.post(
  '/api/password/forgot',
  rateLimit('pwd-forgot', 6, 15 * 60 * 1000),
  async (req, res, next) => {
    if (!mailer.enabled()) return mailDisabled(res);
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return bad(res, 400, '邮箱格式不正确');

    // 无论邮箱是否存在都返回同一提示；冷却只影响是否真的再发一封
    const generic = { success: true, message: '如果该邮箱已注册，我们已发送重置链接，请查收（含垃圾邮件箱）' };
    const now = Date.now();
    const last = resetCooldown.get(email) || 0;
    if (now - last < 60 * 1000) return res.json(generic);
    resetCooldown.set(email, now);

    try {
      const [rows] = await pool.execute(
        'SELECT id, username, email FROM users WHERE email = ? LIMIT 1', [email]
      );
      if (rows.length) {
        const user = rows[0];
        await account.sendPasswordReset(req, user);
        console.log('[account] 发送密码重置邮件到 %s', email);
      }
      res.json(generic);
    } catch (err) {
      // 发信失败不向匿名请求者泄露细节，只在服务端记日志
      console.warn('[account] 发送重置邮件失败：' + err.message);
      res.json(generic);
    }
  }
);

/* ---------------- 重置密码：凭邮件里的 token ---------------- */
router.post(
  '/api/password/reset',
  rateLimit('pwd-reset', 10, 15 * 60 * 1000),
  async (req, res, next) => {
    const token = String((req.body && req.body.token) || '').trim();
    const password = String((req.body && req.body.password) || '');
    if (!token) return bad(res, 400, '缺少重置令牌');
    if (password.length < 6 || password.length > 64) {
      return bad(res, 400, '新密码长度需为 6-64 位');
    }
    try {
      const userId = await account.consumeToken('reset', token);
      if (!userId) return bad(res, 400, '重置链接无效或已过期，请重新申请');

      const hash = await bcrypt.hash(password, 10);
      await pool.execute('UPDATE users SET password = ? WHERE id = ?', [hash, userId]);
      await account.purgeTokens(userId, 'reset');
      clearSessionCookie(req, res);

      // 顺手清理 7 天前已用/过期的令牌，表不会无限增长
      pool.query('DELETE FROM account_tokens WHERE expires_at < DATE_SUB(NOW(), INTERVAL 7 DAY)').catch(() => {});
      console.log('[account] 用户 #%d 通过邮件重置了密码', userId);
      res.json({ success: true, message: '密码已重置，请用新密码登录' });
    } catch (err) { next(err); }
  }
);

/* ---------------- 注销账号（需登录 + 当前密码） ---------------- */
router.post(
  '/api/account/delete',
  auth,
  rateLimit('account-delete', 5, 60 * 60 * 1000),
  async (req, res, next) => {
    const password = String((req.body && req.body.password) || '');
    if (!password) return bad(res, 400, '请输入当前密码确认身份');

    try {
      const [rows] = await pool.execute(
        'SELECT id, username, password, is_admin, avatar FROM users WHERE id = ? LIMIT 1',
        [req.user.id]
      );
      if (!rows.length) return bad(res, 401, '账户不存在');
      const user = rows[0];
      if (Number(user.id) === 1) return bad(res, 403, '站长账号不能注销');

      if (Number(user.is_admin) === 1) {
        const [admins] = await pool.execute('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1');
        if (admins[0].n <= 1) return bad(res, 403, '至少需要保留一位管理员，不能注销');
      }

      const ok = await bcrypt.compare(password, user.password);
      if (!ok) return bad(res, 400, '密码不正确');

      // 先删头像文件（只删 storage/avatars 下的本站上传文件），再删库记录
      const m = /^\/avatars\/([A-Za-z0-9._-]{6,80})$/.exec(String(user.avatar || ''));
      if (m) fsp.unlink(path.join(AVATAR_DIR, m[1])).catch(() => {});

      await pool.execute('DELETE FROM users WHERE id = ?', [user.id]);
      // favorites 由外键 ON DELETE CASCADE 清掉；这些表没有外键，显式清理
      await account.purgeTokens(user.id);
      clearSessionCookie(req, res);

      console.log('[account] 用户 %s(#%d) 已注销账号', user.username, user.id);
      res.json({ success: true, message: '账号已注销' });
    } catch (err) { next(err); }
  }
);

module.exports = router;
