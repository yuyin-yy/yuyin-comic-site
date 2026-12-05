/**
 * 每日更新日志归档：只留最近 7 天的独立文件，更早的并入一个历史文件。
 *
 * 为什么需要：
 *   每天 04:30 生成 logs/update-YYYY-MM-DD.log，一年就是 365 个文件，
 *   后台日志下拉会越堆越长，找当天的记录反而困难。
 *
 * 规则：
 *   - 保留日期在今天（含）之前 6 天内的文件，即「最近 7 天」；
 *   - 更早的按文件名顺序追加到 logs/update-history.log，带分隔标题；
 *   - **先写入归档，成功后再删原文件**，中途失败不会丢数据；
 *   - 归档文件里已有同名分隔标题的，跳过写入（脚本可重复执行）。
 *
 * 用法：node tools/archive_logs.js [--keep 7] [--dry]
 */
'use strict';

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '..', 'logs');
const ARCHIVE = path.join(LOG_DIR, 'update-history.log');

const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const KEEP_DAYS = Math.max(1, parseInt(arg('keep', '7'), 10));
const DRY = process.argv.includes('--dry');

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** 保留窗口的起点：今天往前 (KEEP_DAYS - 1) 天 */
function cutoffDate() {
  const today = startOfDay(new Date());
  return new Date(today.getTime() - (KEEP_DAYS - 1) * 86400000);
}

function stamp(d) {
  const p = (n) => (n < 10 ? '0' + n : String(n));
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function main() {
  if (!fs.existsSync(LOG_DIR)) {
    console.log('[archive] 日志目录不存在：' + LOG_DIR);
    return;
  }

  const cutoff = cutoffDate();
  const all = fs.readdirSync(LOG_DIR);
  const dated = [];
  for (const name of all) {
    const m = /^update-(\d{4})-(\d{2})-(\d{2})\.log$/.exec(name);
    if (!m) continue;
    const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(day.getTime())) continue;
    if (day < cutoff) dated.push({ name, day });
  }

  // 按日期从旧到新追加，归档文件里保持时间顺序
  dated.sort((a, b) => a.day - b.day);

  if (!dated.length) {
    console.log('[archive] 最近 ' + KEEP_DAYS + ' 天内的日志无需归档（保留 ' + stamp(cutoff) + ' 起）');
    return;
  }

  let archived = 0;
  let skipped = 0;
  let existing = fs.existsSync(ARCHIVE) ? fs.readFileSync(ARCHIVE, 'utf8') : '';

  for (const item of dated) {
    const header = '===== ' + item.name + ' =====';
    const body = fs.readFileSync(path.join(LOG_DIR, item.name), 'utf8');
    const chunk = (existing && !existing.endsWith('\n') ? '\n' : '')
      + '\n' + header + '\n' + body.replace(/\s+$/, '') + '\n';

    if (DRY) {
      console.log('[archive] 将归档 ' + item.name + '（' + body.split('\n').length + ' 行）');
      continue;
    }

    if (existing.indexOf(header) > -1) {
      // 已经归档过，只删原文件，避免重复追加
      fs.unlinkSync(path.join(LOG_DIR, item.name));
      skipped += 1;
      continue;
    }

    fs.appendFileSync(ARCHIVE, chunk, 'utf8');
    existing += chunk;
    fs.unlinkSync(path.join(LOG_DIR, item.name));
    archived += 1;
    console.log('[archive] 已并入 ' + item.name + '（' + body.split('\n').length + ' 行）');
  }

  if (DRY) return;
  console.log('[archive] 完成：归档 ' + archived + ' 个，跳过重复 ' + skipped
    + ' 个；保留最近 ' + KEEP_DAYS + ' 天（' + stamp(cutoff) + ' 起）');
  if (archived || skipped) console.log('[archive] 归档文件：' + ARCHIVE);
}

main();
