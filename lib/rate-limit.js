/**
 * 简易限流（内存版，单进程够用）。
 *
 * 说明：
 *  - 取 req.ip。Express 在 server.js 里设了 trust proxy = 'loopback'：
 *      · 直连（NAT 46974 → 3000）来自公网 IP，不信任任何 XFF，无法伪造；
 *      · 走 Cloudflare Tunnel 时连接来自本机 127.0.0.1，才信任 XFF，
 *        拿到真实访客 IP。若不这样做，所有用户会共用 127.0.0.1 这一个桶。
 *  - 固定窗口计数，每分钟清理一次过期记录，Map 不会无限增长。
 */
'use strict';

const RATE = new Map();

function rateLimit(bucket, limit, windowMs) {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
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
