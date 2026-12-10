/**
 * 内容审核：用户名与个性签名共用一套词表。
 *
 * 词表放在 data/name-filter.json，Node 与 FastAPI（api/app/core/moderation.py）
 * 读的是同一份文件 —— 两边各写一套数组，迟早会漂移。
 *
 * 设计取舍：
 *   - 只做**明确的**违规词，不做拼音/谐音模糊匹配：误杀一个正常用户，
 *     比漏掉一个擦边名字更糟。
 *   - 归一化后比对（全角转半角、小写、去零宽字符与分隔符），
 *     所以 `管_理_员`、`ＡＤＭＩＮ`、`约 炮` 都能拦住。
 *   - 命中时不回显具体是哪个词，避免被用来试探词表边界。
 *   - 词表文件读不到时退回到内置兜底，宁可多拦也不漏（fail-secure）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const FILTER_JSON = path.join(__dirname, '..', 'data', 'name-filter.json');

/* 兜底词表：文件缺失/损坏时仍然生效，内容与 data/name-filter.json 保持一致。
   改词表请改 JSON，这里只在极端情况下起作用。 */
const FALLBACK = {
  deny: [
    '约炮', '一夜情', '裸聊', '成人片', '黄片', '做爱', 'av女', '嫖娼', '卖淫', '援交',
    '傻逼', '煞笔', '操你', '草泥马', '你妈死', '死全家', '脑残', '贱人',
    '代开发票', '办证', '刷单', '博彩', '赌球', '时时彩', '加微信领', '免费领彩金',
    '卖号', '枪支', '毒品', '冰毒', '迷药',
    '法轮功', '台独', '藏独', '疆独', '反共'
  ],
  reserved: [
    'admin', 'administrator', 'root', 'system', 'sysadmin', 'support',
    'official', 'moderator', 'mod', 'owner',
    '管理员', '管理員', '官方', '客服', '站长', '站長', '系统', '系統', '版主'
  ],
  link_patterns: ['http://', 'https://', 'www.', '加微信', '加QQ', 'vx：', 'vx:', '威信', '薇信']
};

let cache = null;

/** 归一化（用于违规词比对）：全角转半角、小写、去零宽与分隔符 */
function normalize(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g, '')
    .replace(/[\s_\-·.•|\\/]+/g, '');
}

/** 轻归一化（用于链接/引流词）：保留符号，否则 www. 与 http:// 会被抹掉 */
function lightNormalize(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g, '');
}

function loadWords() {
  if (cache) return cache;

  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(FILTER_JSON, 'utf8'));
  } catch (e) {
    data = null;
  }

  const deny = Array.isArray(data && data.deny) ? data.deny : FALLBACK.deny;
  const reserved = Array.isArray(data && data.reserved) ? data.reserved : FALLBACK.reserved;
  const links = Array.isArray(data && data.link_patterns) ? data.link_patterns : FALLBACK.link_patterns;

  cache = {
    // 词表本身也归一化：写词的人可能随手加了分隔符或大写
    deny: deny.map(normalize).filter(Boolean),
    reserved: reserved.map(normalize).filter(Boolean),
    links: links.map(function (x) { return lightNormalize(x); }).filter(Boolean)
  };
  return cache;
}

/** 仅供测试或改词后热更新：下次检查会重新读文件 */
function reload() {
  cache = null;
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

  const w = loadWords();
  if (w.reserved.indexOf(norm) > -1) {
    return { ok: false, message: '这个名字属于站点保留名，请换一个' };
  }
  for (let i = 0; i < w.deny.length; i += 1) {
    if (norm.indexOf(w.deny[i]) > -1) {
      return { ok: false, message: '用户名包含不适宜的词语，请换一个' };
    }
  }
  return { ok: true };
}

/**
 * 检查一段自由文本（个性签名 / 简介）。
 * 与用户名的区别：不查保留名（「客服」出现在简介里是正常的），
 * 但额外拦截网址与引流联系方式 —— 简介是最容易变成广告位的地方。
 *
 * @param {string} text
 * @param {{allowLinks?: boolean}} [opts]
 * @returns {{ok: boolean, message?: string}}
 */
function checkText(text, opts) {
  const raw = String(text || '').trim();
  if (!raw) return { ok: true };            // 空简介合法

  const w = loadWords();

  const norm = normalize(raw);
  for (let i = 0; i < w.deny.length; i += 1) {
    if (w.deny[i] && norm.indexOf(w.deny[i]) > -1) {
      return { ok: false, message: '内容包含不适宜的词语，请修改' };
    }
  }

  if (!(opts && opts.allowLinks)) {
    const light = lightNormalize(raw);
    for (let j = 0; j < w.links.length; j += 1) {
      if (w.links[j] && light.indexOf(w.links[j]) > -1) {
        return { ok: false, message: '简介不能包含网址或引流联系方式' };
      }
    }
  }

  return { ok: true };
}

module.exports = { checkUsername, checkText, normalize, lightNormalize, reload };
