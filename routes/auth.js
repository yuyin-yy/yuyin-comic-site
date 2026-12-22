/**
 * 认证路由：验证码、重名检查、注册、登录、当前用户。
 * 原本都在 server.js 里，抽出来之后主文件只剩「启动与静态托管」。
 */
'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');

const pool = require('../lib/db');
const { bad } = require('../lib/http');
const rateLimit = require('../lib/rate-limit');
const { signToken, auth, setSessionCookie, clearSessionCookie } = require('../lib/security');
const loginGuard = require('../lib/login-guard');
const { makeCaptcha, captchaSvg, verifyCaptcha, CAPTCHA_TTL } = require('../lib/captcha');
const { insertNewUser, loadProfile } = require('../lib/users');
const { USERNAME_RE, EMAIL_RE } = require('../lib/validate');
const { checkUsername } = require('../lib/moderation');
const accountSvc = require('../lib/account');
const mailer = require('../lib/mailer');

const router = express.Router();

/* ---------------- 图形验证码 ----------------
   返回 {id, image}，image 是 data:image/svg+xml;base64，不额外开图片路由。
   放内存：单进程、5 分钟过期、一次性消费，够用且不引入依赖。 */
router.get('/api/captcha', rateLimit('captcha', 60, 60 * 1000), (_req, res) => {
  const c = makeCaptcha();
  res.json({ success: true, id: c.id, image: captchaSvg(c.code), ttl: CAPTCHA_TTL / 1000 });
});

/* ---------------- 注册前置校验 ----------------
   注册页在输入时就查一次重名，避免填完整张表才被打回。
   这两个接口是公开的（注册前不可能有 token），所以限流给得紧，防止被当成枚举工具。 */
router.get('/api/check-username', rateLimit('check-username', 60, 60 * 1000), async (req, res, next) => {
  const username = String(req.query.username || '').trim();
  if (!USERNAME_RE.test(username)) {
    return res.json({
      success: true, available: false, reason: 'invalid',
      message: '用户名需为 2-20 位中文、字母、数字或下划线'
    });
  }

  // 词表命中时直接告诉前端「不可用」，失焦查重就能提示，不用等提交才被打回
  const nameCheck = checkUsername(username);
  if (!nameCheck.ok) {
    return res.json({
      success: true, available: false, reason: 'blocked',
      message: nameCheck.message
    });
  }
  try {
    const [rows] = await pool.execute('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
    return res.json({
      success: true,
      available: !rows.length,
      reason: rows.length ? 'taken' : 'ok',
      message: rows.length ? '该用户名已被使用' : ''
    });
  } catch (err) { next(err); }
});

router.get('/api/check-email', rateLimit('check-email', 60, 60 * 1000), async (req, res, next) => {
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return res.json({
      success: true, available: false, reason: 'invalid',
      message: '邮箱格式不正确'
    });
  }
  try {
    const [rows] = await pool.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
    return res.json({
      success: true,
      available: !rows.length,
      reason: rows.length ? 'taken' : 'ok',
      message: rows.length ? '该邮箱已被注册' : ''
    });
  } catch (err) { next(err); }
});

/* ---------------- 注册 ---------------- */
router.post('/api/register', rateLimit('register', 10, 60 * 1000), async (req, res, next) => {
  const username = String((req.body && req.body.username) || '').trim();
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');

  if (!USERNAME_RE.test(username)) {
    return bad(res, 400, '用户名需为 2-20 位中文、字母、数字或下划线');
  }

  const nameCheck = checkUsername(username);
  if (!nameCheck.ok) return bad(res, 400, nameCheck.message);
  if (!EMAIL_RE.test(email)) {
    return bad(res, 400, '邮箱格式不正确');
  }
  if (password.length < 6 || password.length > 64) {
    return bad(res, 400, '密码长度需为 6-64 位');
  }

  try {
    // 用户名与邮箱分别判定，提示要能区分开，否则用户不知道该改哪个
    const [sameUser] = await pool.execute(
      'SELECT id FROM users WHERE username = ? LIMIT 1', [username]
    );
    if (sameUser.length) return bad(res, 409, '该用户名已被注册');

    const [sameMail] = await pool.execute(
      'SELECT id FROM users WHERE email = ? LIMIT 1', [email]
    );
    if (sameMail.length) return bad(res, 409, '该邮箱已被注册');

    const hashed = await bcrypt.hash(password, 10);
    const created = await insertNewUser(username, email, hashed, 0);

    // 配了 SMTP 就顺手发一封验证邮件（失败只记日志，不影响注册结果）
    let mailSent = false;
    if (mailer.enabled()) {
      try {
        await accountSvc.sendVerification(req, { id: created.insertId, username, email });
        mailSent = true;
      } catch (mailErr) {
        console.warn('[register] 发送验证邮件失败：' + mailErr.message);
      }
    }

    console.log('[register] 新用户：%s <%s>（id=%s）', username, email, created.insertId);
    return res.status(201).json({
      success: true,
      mailSent,
      message: mailSent ? '注册成功，验证邮件已发送，请查收邮箱' : '注册成功'
    });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      const m = String(err.message || '');
      if (/email/i.test(m)) return bad(res, 409, '该邮箱已被注册');
      if (/username/i.test(m)) return bad(res, 409, '该用户名已被注册');
    }
    return next(err);
  }
});

/* ---------------- 登录 ---------------- */
router.post('/api/login', rateLimit('login', 10, 60 * 1000), async (req, res, next) => {
  // 前端字段仍叫 username，但内容可以是用户名，也可以是邮箱 —— 两者都唯一
  const account = String((req.body && (req.body.username || req.body.account)) || '').trim();
  const password = String((req.body && req.body.password) || '');

  if (!account || !password) return bad(res, 400, '账号和密码不能为空');

  // 失败退避：先看账号 / IP 是否还在锁定期，避免继续消耗验证码与数据库
  const guard = loginGuard.check(account, req.ip);
  if (guard.blocked) {
    res.setHeader('Retry-After', String(guard.retryAfter));
    return res.status(429).json({
      success: false,
      code: 'LOGIN_LOCKED',
      message: '尝试次数过多，请 ' + guard.retryAfter + ' 秒后再试'
    });
  }

  // 先过验证码：拦掉脚本撞库，也避免把「账户是否存在」直接喂给机器
  if (!verifyCaptcha(req.body && req.body.captchaId, req.body && req.body.captchaCode)) {
    return res.status(400).json({
      success: false,
      code: 'CAPTCHA_INVALID',
      message: '验证码错误或已过期，请点击图片换一张'
    });
  }

  /** 记一次失败并返回统一的失败响应（达到阈值直接 429 + Retry-After） */
  function failLogin(code, message) {
    const state = loginGuard.fail(account, req.ip);
    if (state.locked) {
      res.setHeader('Retry-After', String(state.retryAfter));
      return res.status(429).json({
        success: false,
        code: 'LOGIN_LOCKED',
        message: '尝试次数过多，请 ' + state.retryAfter + ' 秒后再试'
      });
    }
    return res.status(401).json({ success: false, code, message });
  }

  try {
    const [rows] = await pool.execute(
      "SELECT id, username, email, avatar, bio,"
      + " DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday, password, is_admin FROM users"
      + ' WHERE username = ? OR email = ? LIMIT 1',
      [account, account.toLowerCase()]
    );
    // 按站长要求区分「账户不存在 / 密码错误」。
    // 代价是能被用来枚举用户名——已有验证码 + 每分钟 10 次限流兜底。
    if (!rows.length) return failLogin('USER_NOT_FOUND', '账户不存在');

    const valid = await bcrypt.compare(password, rows[0].password);
    if (!valid) return failLogin('WRONG_PASSWORD', '密码错误');

    loginGuard.reset(account, req.ip);

    // 记录最后登录时间：失败不影响登录本身（老库里可能没有这一列）
    pool.execute('UPDATE users SET last_login = NOW() WHERE id = ?', [rows[0].id])
      .catch((e) => console.warn('[login] last_login 更新失败：' + e.message));

    // 会话写进 HttpOnly Cookie（不再把 token 返给前端脚本）
    setSessionCookie(req, res, signToken(rows[0].id, rows[0].username));
    const u = rows[0];
    return res.json({
      success: true,
      message: '登录成功',
      user: await accountSvc.attachSecurity({
        id: u.id,
        username: u.username,
        email: u.email || '',
        avatar: u.avatar || '',
        bio: u.bio || '',
        birthday: u.birthday || '',
        admin: !!u.is_admin
      })
    });
  } catch (err) {
    return next(err);
  }
});

/* ---------------- 退出登录 ----------------
   只负责清掉本机会话 Cookie；退出后旧 token 在有效期内仍能被 Bearer 使用，
   若要彻底失效需要服务端黑名单，这里保持轻量。 */
router.post('/api/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ success: true, message: '已退出登录' });
});

/* ---------------- 当前用户 ---------------- */
router.get('/api/me', auth, async (req, res, next) => {
  try {
    const user = await loadProfile(req.user.id);
    if (!user) return bad(res, 401, '账户不存在');
    res.json({ success: true, user: await accountSvc.attachSecurity(user) });
  } catch (err) { next(err); }
});

// 兼容旧版前端调用的受保护路由
router.get('/api/protected', auth, (req, res) => {
  res.json({ success: true, message: '您已成功访问受保护的资源', user: req.user.username });
});

module.exports = router;
