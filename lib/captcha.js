/**
 * 图形验证码：内存存储、5 分钟过期、一次性消费。
 * 为什么不上 Redis/数据库：单进程 + 单个站点，内存足够，且不引入额外依赖。
 */
'use strict';

const crypto = require('crypto');

const CAPTCHAS = new Map();
const CAPTCHA_TTL = 5 * 60 * 1000;
// 去掉容易混淆的 I/O/0/1，减少「明明是对的却总错」
const CAPTCHA_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function cleanupCaptchas() {
  const now = Date.now();
  for (const [key, rec] of CAPTCHAS) {
    if (rec.exp < now) CAPTCHAS.delete(key);
  }
  if (CAPTCHAS.size > 5000) CAPTCHAS.clear();   // 兜底，防止被刷爆内存
}

function makeCaptcha() {
  cleanupCaptchas();
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    code += CAPTCHA_CHARS[crypto.randomInt(CAPTCHA_CHARS.length)];
  }
  const id = crypto.randomBytes(12).toString('hex');
  CAPTCHAS.set(id, { code, exp: Date.now() + CAPTCHA_TTL });
  return { id, code };
}

function captchaSvg(code) {
  const w = 120;
  const h = 44;
  const palette = ['#2b303b', '#8a4b2f', '#2f5d8a', '#5b3f8a'];
  let glyphs = '';
  for (let i = 0; i < code.length; i += 1) {
    const x = 17 + i * 26 + (Math.random() * 4 - 2);
    const y = 30 + (Math.random() * 4 - 2);
    const rot = (Math.random() * 22 - 11).toFixed(1);
    glyphs += '<text x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" fill="'
      + palette[i % palette.length] + '" font-family="Georgia,\'Times New Roman\',serif"'
      + ' font-size="25" font-weight="700" transform="rotate(' + rot + ' '
      + x.toFixed(1) + ' ' + y.toFixed(1) + ')">' + code[i] + '</text>';
  }
  let lines = '';
  for (let i = 0; i < 3; i += 1) {
    const x1 = Math.random() * w;
    const y1 = Math.random() * h;
    const x2 = Math.random() * w;
    const y2 = Math.random() * h;
    lines += '<path d="M' + x1.toFixed(0) + ' ' + y1.toFixed(0) + ' L' + x2.toFixed(0)
      + ' ' + y2.toFixed(0) + '" stroke="rgba(120,124,136,.38)" stroke-width="1"/>';
  }
  let dots = '';
  for (let i = 0; i < 14; i += 1) {
    dots += '<circle cx="' + (Math.random() * w).toFixed(0) + '" cy="'
      + (Math.random() * h).toFixed(0) + '" r="1" fill="rgba(120,124,136,.3)"/>';
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h
    + '" viewBox="0 0 ' + w + ' ' + h + '"><rect width="100%" height="100%" rx="10" fill="#f2efe8"/>'
    + dots + lines + glyphs + '</svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

/** 校验并立刻作废（防止同一张图重放）；不区分「过期」与「错误」提示 */
function verifyCaptcha(id, code) {
  if (!id || !code) return false;
  const rec = CAPTCHAS.get(String(id));
  if (!rec) return false;
  CAPTCHAS.delete(String(id));            // 一次性：答过就销毁
  if (rec.exp < Date.now()) return false;
  return String(rec.code).toUpperCase() === String(code).trim().toUpperCase();
}

module.exports = { makeCaptcha, captchaSvg, verifyCaptcha, CAPTCHA_TTL };
