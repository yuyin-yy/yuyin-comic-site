/**
 * 用户名审核：本地词表，挡住明显违规、冒充与广告。
 *
 * 为什么需要：
 *   用户名是公开展示的名字，而且「先到先得、全局唯一」——
 *   一旦被人注册成辱骂词或「官方客服」，站点就没有替换余地了。
 *   图片内容不做审核（用户已确认），但名字必须过一道。
 *
 * 设计取舍：
 *   - 只做**明确的**违规词，不做拼音/谐音模糊匹配：误杀一个正常用户，
 *     比漏掉一个擦边名字更糟。词表可以随时增删。
 *   - 归一化后再比对：全角转半角、转小写、去掉零宽字符与分隔符，
 *     防止用 `管_理_员`、`ＡＤＭＩＮ` 这种写法绕过。
 *   - 命中时不告诉用户具体是哪个词，避免被用来试探词表边界。
 *
 * 维护：直接改 DENY / RESERVED 两个数组，重启即生效。
 */
'use strict';

// 违规词：色情、辱骂、诈骗广告、违法交易。按需增删。
const DENY = [
  // 色情低俗
  '约炮', '一夜情', '裸聊', '成人片', '黄片', '做爱', 'av女', '嫖娼', '卖淫', '援交',
  // 辱骂攻击
  '傻逼', '煞笔', '操你', '草泥马', '你妈死', '死全家', '脑残', '贱人',
  // 诈骗与广告
  '代开发票', '办证', '刷单', '博彩', '赌球', '时时彩', '加微信领', '免费领彩金',
  // 违法交易
  '卖号', '枪支', '毒品', '冰毒', '迷药',
  // 明确的政治违规组合（单个字不拦，避免误伤正常名字）
  '法轮功', '台独', '藏独', '疆独', '反共'
];

// 保留词：避免冒充站点或管理员
const RESERVED = [
  'admin', 'administrator', 'root', 'system', 'sysadmin', 'support',
  'official', 'moderator', 'mod', 'owner',
  '管理员', '管理員', '官方', '客服', '站长', '站長', '系统', '系統', '版主'
];

/** 归一化：全角转半角、转小写、去零宽字符与分隔符 */
function normalize(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g, '')
    .replace(/[\s_\-·.•|\\/]+/g, '');
}

/**
 * 检查用户名。
 * @returns {{ok: boolean, message?: string}}
 */
function checkUsername(name) {
  const raw = String(name || '').trim();
  if (!raw) return { ok: false, message: '请输入用户名' };

  const norm = normalize(raw);
  if (!norm) return { ok: false, message: '用户名不能只由符号组成' };

  if (RESERVED.indexOf(norm) > -1) {
    return { ok: false, message: '这个名字属于站点保留名，请换一个' };
  }

  for (let i = 0; i < DENY.length; i += 1) {
    if (norm.indexOf(DENY[i]) > -1) {
      // 不回显命中的词：避免被用来试探词表
      return { ok: false, message: '用户名包含不适宜的词语，请换一个' };
    }
  }

  return { ok: true };
}

module.exports = { checkUsername, normalize, DENY, RESERVED };
