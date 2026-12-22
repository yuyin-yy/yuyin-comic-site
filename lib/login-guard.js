/**
 * 登录失败退避（内存版）。
 *
 * 分两层计数：账号（规范化用户名/邮箱）与来源 IP。
 *  - 单账号 15 分钟内累计 5 次失败：锁 60 秒；累计 8 次：锁 15 分钟。
 *  - 单 IP 15 分钟内累计 20 次失败：锁 10 分钟（挡住换账号撞库）。
 *  - 登录成功立即清零。
 *
 * 为什么放内存：站点单进程部署，重启清空可以接受；
 * 真正的兜底仍是每 IP 每分钟 10 次的 rateLimit 与图形验证码。
 * 结构：key -> { count, firstAt, lockedUntil }；每分钟清理过期记录。
 */
'use strict';

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_LONG_MS = 15 * 60 * 1000;
const ACCOUNT_RULES = [
  { fails: 8, lockMs: LOCK_LONG_MS },
  { fails: 5, lockMs: 60 * 1000 }
];
const IP_FAILS = 20;
const IP_LOCK_MS = 10 * 60 * 1000;

const RECORDS = new Map();

function normAccount(account) {
  return String(account || '').trim().toLowerCase().slice(0, 120);
}

function normIp(ip) {
  return String(ip || '').trim().slice(0, 64) || 'unknown';
}

function getRecord(key, now) {
  let rec = RECORDS.get(key);
  if (!rec || now - rec.firstAt > WINDOW_MS) {
    rec = { count: 0, firstAt: now, lockedUntil: 0 };
    RECORDS.set(key, rec);
  }
  return rec;
}

/** 检查是否处于锁定期；返回 { blocked, retryAfter } */
function check(account, ip) {
  const now = Date.now();
  const keys = ['a|' + normAccount(account), 'i|' + normIp(ip)];
  let until = 0;
  for (const key of keys) {
    const rec = RECORDS.get(key);
    if (rec && rec.lockedUntil > now) until = Math.max(until, rec.lockedUntil);
  }
  if (until > now) {
    return { blocked: true, retryAfter: Math.max(1, Math.ceil((until - now) / 1000)) };
  }
  return { blocked: false, retryAfter: 0 };
}

/** 记一次失败；返回 { locked, retryAfter } */
function fail(account, ip) {
  const now = Date.now();
  let lockedUntil = 0;

  const aKey = 'a|' + normAccount(account);
  const aRec = getRecord(aKey, now);
  aRec.count += 1;
  for (const rule of ACCOUNT_RULES) {
    if (aRec.count >= rule.fails) {
      aRec.lockedUntil = Math.max(aRec.lockedUntil, now + rule.lockMs);
    }
  }
  if (aRec.lockedUntil > now) lockedUntil = Math.max(lockedUntil, aRec.lockedUntil);

  const iKey = 'i|' + normIp(ip);
  const iRec = getRecord(iKey, now);
  iRec.count += 1;
  if (iRec.count >= IP_FAILS) {
    iRec.lockedUntil = Math.max(iRec.lockedUntil, now + IP_LOCK_MS);
  }
  if (iRec.lockedUntil > now) lockedUntil = Math.max(lockedUntil, iRec.lockedUntil);

  return {
    locked: lockedUntil > now,
    retryAfter: lockedUntil > now ? Math.max(1, Math.ceil((lockedUntil - now) / 1000)) : 0,
    fails: aRec.count
  };
}

/** 登录成功：清掉该账号与来源 IP 的计数 */
function reset(account, ip) {
  RECORDS.delete('a|' + normAccount(account));
  RECORDS.delete('i|' + normIp(ip));
}

setInterval(() => {
  const now = Date.now();
  for (const [k, rec] of RECORDS) {
    if (now - rec.firstAt > WINDOW_MS && rec.lockedUntil <= now) RECORDS.delete(k);
  }
}, 5 * 60 * 1000).unref();

module.exports = { check, fail, reset, WINDOW_MS };
