/**
 * 图片元信息：只认文件头，不信扩展名，也不信客户端给的 MIME。
 *
 * 为什么必须这么做：
 *   把 .php / .svg / .html 改名成 .jpg 再上传，只看扩展名是拦不住的。
 *   SVG 更危险 —— 它允许内嵌 <script>，一旦被当作图片直出就是 XSS。
 *   所以头像白名单只有 JPEG / PNG / WebP 三种位图格式。
 */
'use strict';

const TYPES = {
  jpeg: { mime: 'image/jpeg', ext: '.jpg' },
  png: { mime: 'image/png', ext: '.png' },
  webp: { mime: 'image/webp', ext: '.webp' }
};

/** 通过前 12 字节判断真实格式；不认识的一律 null。 */
function sniff(buf) {
  if (!buf || buf.length < 16) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** PNG：IHDR 紧跟 8 字节签名 + 4 字节长度 + 4 字节类型，宽高在 16..24。 */
function pngSize(buf) {
  if (buf.length < 24) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** JPEG：逐段扫到 SOF0/SOF1/SOF2（C0-CF，排除 C4/C8/CC），高在前、宽在后。 */
function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
    if (marker === 0xda) break;                       // 进入压缩数据，后面没有尺寸段
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** WebP 有三种帧：VP8（有损）/ VP8L（无损）/ VP8X（扩展）。 */
function webpSize(buf) {
  if (buf.length < 30) return null;
  const fourcc = buf.toString('ascii', 12, 16);
  if (fourcc === 'VP8 ') {
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    return { width: w, height: h };
  }
  if (fourcc === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1
    };
  }
  if (fourcc === 'VP8X') {
    return {
      width: buf.readUIntLE(24, 3) + 1,
      height: buf.readUIntLE(27, 3) + 1
    };
  }
  return null;
}

/**
 * 检查一段 Buffer 是不是合格的头像图。
 * 返回 { ok, kind, ext, width, height, message }，不抛异常。
 */
function inspect(buf, opts) {
  const o = opts || {};
  const minSide = o.minSide || 64;       // 小于这个尺寸放到 96px 头像框里会糊
  const maxSide = o.maxSide || 4096;     // 再大对头像没有意义，还占内存

  const kind = sniff(buf);
  if (!kind) {
    return { ok: false, message: '只支持 JPG、PNG、WebP 三种图片格式' };
  }

  let size = null;
  try {
    if (kind === 'png') size = pngSize(buf);
    else if (kind === 'jpeg') size = jpegSize(buf);
    else size = webpSize(buf);
  } catch (e) {
    size = null;
  }

  // 尺寸解析失败按「图片损坏」处理：宁可拒绝，也不把破图存进去
  if (!size || !size.width || !size.height) {
    return { ok: false, message: '图片已损坏或无法解析，请换一张' };
  }
  if (size.width < minSide || size.height < minSide) {
    return { ok: false, message: '图片太小，请选择至少 ' + minSide + '×' + minSide + ' 的图片' };
  }
  if (size.width > maxSide || size.height > maxSide) {
    return { ok: false, message: '图片太大，最长边请控制在 ' + maxSide + ' 像素以内' };
  }

  return {
    ok: true,
    kind: kind,
    ext: TYPES[kind].ext,
    mime: TYPES[kind].mime,
    width: size.width,
    height: size.height
  };
}

module.exports = { inspect, sniff, TYPES };
