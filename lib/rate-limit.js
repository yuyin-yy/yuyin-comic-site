/**
 * 简易限流（内存版，单进程够用）。
 *
 * 说明：
 *  - 用 req.socket.remoteAddress 而非 X-Forwarded-For，避免伪造请求头绕过；
 *    以后若在前面加反代，需要改为读取受信任的代理头。
 *  - 固定窗口计数，每分钟清理一次过期记录，Map 不会无限增长。
 */
'use strict';

const RATE = new Map();

function rateLimit(bucket, limit, windowMs) {
  return (req, res, next) => {
    const ip = req.socket.remoteAddress || 'unknown';
    const key = bucket + '|' + ip;
    const now = Date.now();
    let rec = RATE.get(key);
    if (!rec || rec.resetAt <= now) rec = { count: 0, resetAt: now + windowMs };
    rec.count += 1;
    RATE.set(key, rec);
    if (rec.count > limit) {
      res.setHeader('Retry-After', String(Math.ceil((rec.resetAt - now) / 1000)));
      return res.status(429).json({ success: false, message: '请求过于频繁，请稍后再试' });
    }
    return next();
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of RATE) if (v.resetAt <= now) RATE.delete(k);
}, 60 * 1000).unref();

module.exports = rateLimit;
