/** 输入格式规则，注册与资料修改共用，避免两处正则不一致。 */
'use strict';

const USERNAME_RE = /^[\w\u4e00-\u9fa5]{2,20}$/;
// 邮箱只做基础格式校验：不允许空白、必须有 @ 和带点的域名。
// 不做 DNS 验证，也不发验证邮件 —— 现阶段邮箱只用于唯一标识与后续找回。
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

module.exports = { USERNAME_RE, EMAIL_RE };
