/**
 * 个人资料：改简介/用户名、改密码、邮箱换绑（占位）。
 * 只做「能安全改的」——邮箱换绑涉及所有权验证，暂时关闭。
 */
'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');

const pool = require('../lib/db');
const { bad } = require('../lib/http');
const rateLimit = require('../lib/rate-limit');
const { signToken, auth } = require('../lib/security');
const { loadProfile } = require('../lib/users');
const { USERNAME_RE } = require('../lib/validate');

const router = express.Router();

/* ---------------- 修改个人资料 ----------------
   用户名改动会重签 token —— 旧 token 里带着旧名字，不换的话界面会一直显示旧值到过期。 */
router.post('/api/profile', auth, rateLimit('profile', 30, 60 * 1000), async (req, res, next) => {
  const body = req.body || {};
  const sets = [];
  const params = [];
  let newUsername = null;

  if (Object.prototype.hasOwnProperty.call(body, 'bio')) {
    const bio = String(body.bio || '').trim();
    if (bio.length > 160) return bad(res, 400, '简介最多 160 个字');
    sets.push('bio = ?');
    params.push(bio || null);
  }

  if (Object.prototype.hasOwnProperty.call(body, 'birthday')) {
    const birthday = String(body.birthday || '').trim();
    if (!birthday) {
      // 空字符串表示清除生日，写 NULL 而不是空串（DATE 列不接受 ''）
      sets.push('birthday = NULL');
    } else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday)) {
        return bad(res, 400, '生日格式需为 YYYY-MM-DD');
      }
      // 反向格式化比对，挡掉 2026-02-31 这种会被 Date 自动进位的假日期
      const d = new Date(birthday + 'T00:00:00Z');
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== birthday) {
        return bad(res, 400, '生日不是有效日期');
      }
      const year = Number(birthday.slice(0, 4));
      const today = new Date().toISOString().slice(0, 10);
      if (year < 1900 || birthday > today) {
        return bad(res, 400, '生日需在 1900 年之后且不能晚于今天');
      }
      sets.push('birthday = ?');
      params.push(birthday);
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'username')) {
    const username = String(body.username || '').trim();
    if (!USERNAME_RE.test(username)) {
      return bad(res, 400, '用户名需为 2-20 位中文、字母、数字或下划线');
    }
    // 只在「换成了别人的名字」时报错；改成自己原本的名字应该放行
    const [taken] = await pool.execute(
      'SELECT id FROM users WHERE username = ? AND id <> ? LIMIT 1',
      [username, req.user.id]
    );
    if (taken.length) return bad(res, 409, '该用户名已被使用');
    sets.push('username = ?');
    params.push(username);
    newUsername = username;
  }

  if (!sets.length) return bad(res, 400, '没有要修改的内容');

  try {
    await pool.execute(
      'UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?',
      params.concat([req.user.id])
    );

    let token;
    if (newUsername) token = signToken(req.user.id, newUsername);

    const user = await loadProfile(req.user.id);
    console.log('[profile] %s 更新资料：%s', req.user.username, sets.join(' / '));
    res.json({ success: true, user, token });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') return bad(res, 409, '该用户名已被使用');
    next(err);
  }
});

/* ---------------- 修改密码 ----------------
   只验「当前密码」，不发邮件 —— 已登录状态下的标准做法。
   其他设备上的旧 token 会自然过期；要做到「立即踢下线」需要 token 版本号机制，
   对当前规模不值得。 */
router.post('/api/profile/password', auth, rateLimit('pwd-change', 10, 60 * 1000), async (req, res, next) => {
  const body = req.body || {};
  const oldPwd = String(body.oldPassword || '');
  const newPwd = String(body.newPassword || '');

  if (!oldPwd || !newPwd) return bad(res, 400, '请填写当前密码与新密码');
  if (newPwd.length < 6 || newPwd.length > 64) return bad(res, 400, '新密码长度需为 6-64 位');
  if (oldPwd === newPwd) return bad(res, 400, '新密码不能与当前密码相同');

  try {
    const [rows] = await pool.execute('SELECT password FROM users WHERE id = ? LIMIT 1', [req.user.id]);
    if (!rows.length) return bad(res, 401, '账户不存在');

    const valid = await bcrypt.compare(oldPwd, rows[0].password);
    if (!valid) return bad(res, 400, '当前密码不正确');

    const hash = await bcrypt.hash(newPwd, 10);
    await pool.execute('UPDATE users SET password = ? WHERE id = ?', [hash, req.user.id]);

    console.log('[profile] %s 修改了登录密码', req.user.username);
    res.json({ success: true, message: '密码已修改，请重新登录' });
  } catch (err) { next(err); }
});

/* 邮箱换绑：接口留位，暂不开放（需要验证码/邮件确认才算安全） */
router.post('/api/profile/email', auth, (_req, res) => {
  return bad(res, 403, '邮箱换绑功能尚未开放');
});

module.exports = router;
