/**
 * 邮件发送（nodemailer）。由环境变量开关：
 *   SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / MAIL_FROM
 * 未配齐时 enabled() 为 false，上层接口统一返回 MAIL_DISABLED，不影响注册登录。
 */
'use strict';

const nodemailer = require('nodemailer');
const {
  MAIL_ENABLED, SMTP_HOST, SMTP_PORT, SMTP_SECURE,
  SMTP_USER, SMTP_PASS, MAIL_FROM
} = require('./config');

let transport = null;

function enabled() {
  return MAIL_ENABLED;
}

function getTransport() {
  if (!MAIL_ENABLED) return null;
  if (!transport) {
    const opts = {
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: { user: SMTP_USER, pass: SMTP_PASS }
    };
    // 587 常见组合：必须走 STARTTLS，否则 QQ / 163 会拒发
    if (!SMTP_SECURE) opts.requireTLS = true;
    transport = nodemailer.createTransport(opts);
  }
  return transport;
}

/**
 * 发送一封纯文本邮件（带简单 HTML 版本）。
 * 调用方负责兜底异常，不把 SMTP 细节直接回显给用户。
 */
async function sendMail({ to, subject, text, html }) {
  if (!MAIL_ENABLED) {
    const err = new Error('邮箱服务未启用');
    err.code = 'MAIL_DISABLED';
    throw err;
  }
  const t = getTransport();
  await t.sendMail({
    from: MAIL_FROM,
    to,
    subject,
    text,
    html: html || undefined
  });
}

module.exports = { enabled, sendMail };
