/**
 * 个人资料：改简介/用户名、改密码、邮箱换绑（占位）。
 * 只做「能安全改的」——邮箱换绑涉及所有权验证，暂时关闭。
 */
'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const multer = require('multer');

const pool = require('../lib/db');
const imageMeta = require('../lib/imageMeta');
const { bad } = require('../lib/http');
const rateLimit = require('../lib/rate-limit');
const { signToken, auth, setSessionCookie, clearSessionCookie } = require('../lib/security');
const { loadProfile } = require('../lib/users');
const { USERNAME_RE } = require('../lib/validate');
const { checkUsername, checkText } = require('../lib/moderation');
const account = require('../lib/account');

const router = express.Router();

/* 头像文件放 storage/avatars，不进 public：
   1) public 是构建产物目录，混进用户上传会越攒越乱；
   2) 独立目录更方便单独备份、单独设缓存头；
   3) 静态托管由 server.js 挂 /avatars 前缀。 */
const AVATAR_DIR = path.join(__dirname, '..', 'storage', 'avatars');
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

/* 内存接收：先在内存里验文件头，合格才落盘。
   直接存盘再验的话，目录里会留下一堆被拒绝的垃圾文件。 */
const uploadAvatar = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: AVATAR_MAX_BYTES, files: 1 }
  // 刻意不写 fileFilter：Content-Type 由客户端决定，既可能伪造、
  // 也可能因为浏览器/手机文件管理器不标准而把合法图片标成 octet-stream。
  // 是否真是图片，统一由 imageMeta 读文件头判断。
});

/** 从 /avatars/xxx 反推出磁盘路径；不是本目录的返回 null（防目录穿越） */
function avatarPath(url) {
  const m = /^\/avatars\/([A-Za-z0-9._-]{6,80})$/.exec(String(url || ''));
  if (!m) return null;
  return path.join(AVATAR_DIR, m[1]);
}

/* ---------------- 修改个人资料 ----------------
   用户名改动会重签 token —— 旧 token 里带着旧名字，不换的话界面会一直显示旧值到过期。 */
router.post('/api/profile', auth, rateLimit('profile', 30, 60 * 1000), async (req, res, next) => {
  const body = req.body || {};
  const sets = [];
  const params = [];
  let newUsername = null;

  if (Object.prototype.hasOwnProperty.call(body, 'bio')) {
    const bio = String(body.bio || '').trim();
    if (bio.length > 50) return bad(res, 400, '简介最多 50 个字');
    // 简介是唯一可自由填写的公开展示文本，词表与引流链接都要过一遍
    const textCheck = checkText(bio);
    if (!textCheck.ok) return bad(res, 400, textCheck.message);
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

    const nameCheck = checkUsername(username);
    if (!nameCheck.ok) return bad(res, 400, nameCheck.message);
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

    // 改了用户名：旧 Cookie 里的 username 是旧值，直接签发新 Cookie 覆盖
    if (newUsername) setSessionCookie(req, res, signToken(req.user.id, newUsername));

    const user = await loadProfile(req.user.id);
    console.log('[profile] %s 更新资料：%s', req.user.username, sets.join(' / '));
    res.json({ success: true, user: await account.attachSecurity(user) });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') return bad(res, 409, '该用户名已被使用');
    next(err);
  }
});

/* ---------------- 上传头像 ----------------
   接受 multipart 单文件字段 avatar。
   只放行 JPEG/PNG/WebP，按文件头判断，不信扩展名与 Content-Type。
   图片内容不做审核（产品决定），只拦「不是图片」与「尺寸不合适」。 */
router.post('/api/profile/avatar', auth, rateLimit('avatar', 15, 60 * 1000), (req, res, next) => {
  uploadAvatar.single('avatar')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return bad(res, 413, '图片不能超过 2MB');
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        return bad(res, 400, '一次只能上传一张图片');
      }
      return bad(res, 400, '上传失败：' + (err.message || '请换一张图片'));
    }
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return bad(res, 400, '没有收到图片文件');
    }

    const meta = imageMeta.inspect(req.file.buffer);
    if (!meta.ok) return bad(res, 400, meta.message);

    // 名字里带用户 id 便于排查，随机后缀防止猜地址
    const name = 'u' + req.user.id + '-' + crypto.randomBytes(8).toString('hex') + meta.ext;
    const full = path.join(AVATAR_DIR, name);

    try {
      const before = await loadProfile(req.user.id);
      if (!before) return bad(res, 401, '账户不存在');

      await fsp.mkdir(AVATAR_DIR, { recursive: true });
      await fsp.writeFile(full, req.file.buffer);

      try {
        await pool.execute('UPDATE users SET avatar = ? WHERE id = ?', ['/avatars/' + name, req.user.id]);
      } catch (dbErr) {
        // 更新失败就把刚写的文件删掉，别留孤儿文件
        fsp.unlink(full).catch(() => {});
        throw dbErr;
      }

      // 旧头像只删本目录内的文件（默认头像、外部地址都不动）
      const old = avatarPath(before.avatar);
      if (old && old !== full) fsp.unlink(old).catch(() => {});

      const user = await loadProfile(req.user.id);
      console.log('[profile] %s 更新头像 %s（%dx%d %s）',
        req.user.username, name, meta.width, meta.height, meta.kind);
      res.json({ success: true, message: '头像已更新', user });
    } catch (e) {
      next(e);
    }
  });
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
    // 清掉本机 Cookie：改完密码要求重新登录一次
    clearSessionCookie(req, res);

    console.log('[profile] %s 修改了登录密码', req.user.username);
    res.json({ success: true, message: '密码已修改，请重新登录' });
  } catch (err) { next(err); }
});

/* 邮箱换绑：接口留位，暂不开放（需要验证码/邮件确认才算安全） */
router.post('/api/profile/email', auth, (_req, res) => {
  return bad(res, 403, '邮箱换绑功能尚未开放');
});

module.exports = router;
