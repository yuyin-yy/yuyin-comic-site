/* ==========================================================================
   gate-particles.js · 罗生门 · 门顶的黑洞（three.js）
   --------------------------------------------------------------------------
   门顶坐着一个黑洞，门里的东西被它扯出来：

     · 视界 —— 一颗近乎全黑的球，贴着边缘一圈被引力弯折的暖光（光子环），
               下侧更亮，因为门里的光是从下面打上去的；
     · 吸积环 —— 一层斜着绕球心的碎光，速度快、拖得开，说明这东西在转；
     · 喷流 —— 门顶的粒子往外、往下散开，越远淡得越快，像一把倒扣的光伞；
               每一颗都在往下掉的同时绕门轴旋转，所以整片是立体的，不是一层贴纸；
     · 落尘 —— 少量从外圈螺旋掉回视界的火星，给这把伞一个「在吞」的方向。

   为什么这一层要用 three.js（而门外的浮尘仍然留在 gate-fx.js 的 Canvas 2D）：
   喷流有真实的深度 —— 粒子会绕到门前、门后，透视下近大远小、近亮远暗。
   2D 逐个投影算得出来，但这一层有一千多颗，而且每颗都要跟着门的位置重排；
   放到 GPU 上，位置只是 age（0→1）的函数，顶点着色器里现算，
   CPU 每帧只写一个 uTime，手机上也能稳在 60 帧。

   依赖：同目录 vendor/three.min.js（r157，UMD）
   对外：window.GateParticles
         .setDoor(rect)  门在视口里的矩形（CSS 像素），gate.js 的 layout 里传进来
         .burst()        推门那一下：光子环爆亮、喷流被吹开一点
         .stop()
         .debug()
   ========================================================================== */
(function () {
  'use strict';

  var canvas = document.getElementById('gateParticles');
  if (!canvas) return;

  var media = window.matchMedia('(prefers-reduced-motion: reduce)');

  /** 关了动效 / 手动关掉 / 没有 three.js，都退回「没有这一层」的页面 */
  function bail() {
    canvas.style.display = 'none';
    window.GateParticles = null;
  }
  if (media.matches) { bail(); return; }
  if (/(?:^|[?&])fx=0(?:&|$)/.test(location.search)) { bail(); return; }
  if (!window.THREE) { bail(); return; }

  var TAU = Math.PI * 2;
  var FOV = 46;                 // 透视越窄，前后的大小差越含蓄
  var MAX_DPR = 2;

  var rnd = function (a, b) { return a + Math.random() * (b - a); };

  /* ----------------------------- 基础三件套 ----------------------------- */

  var renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance'
    });
  } catch (e) {
    bail();
    return;
  }
  if (!renderer) { bail(); return; }

  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;

  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(FOV, 1, 1, 20000);

  var W = 0, H = 0, DPR = 1;
  var door = null;

  /* 视口尺寸（CSS 像素）→ 世界单位 1:1 对应像素。
     相机放在 z = dist 上，dist 让 z=0 平面正好铺满视口高度。 */
  function camDist() {
    return (H / 2) / Math.tan(FOV * Math.PI / 360);
  }

  var U = {
    uTime: { value: 0 },
    uBurst: { value: 0 },
    uDist: { value: 1000 },
    uPx: { value: 1 },
    uR: { value: 48 },
    uScale: { value: 1 },
    uCore: { value: new THREE.Vector3(0, 0, 0) }
  };

  /** 两层共用一套时间 / 尺寸 uniform，各自只多两个倍率：
   *   · 尘 —— 正常混合的小实点，白芯 + 蓝边，亮背景上也看得见；
   *   · 辉 —— 加光混合的大柔光，只负责亮，不负责形状。 */
  function layerUniforms(sizeMul, alphaMul, mode, lag) {
    return {
      uTime: U.uTime,
      uBurst: U.uBurst,
      uDist: U.uDist,
      uPx: U.uPx,
      uR: U.uR,
      uScale: U.uScale,
      uCore: U.uCore,
      uSizeMul: { value: sizeMul },
      uAlphaMul: { value: alphaMul },
      uMode: { value: mode },
      uLag: { value: lag || 0 }
    };
  }

  /* ----------------------------- 贴图 ----------------------------- */

  /** 视界贴图：光晕 → 黑球 → 贴着边的光子环 → 环外一圈细亮弧。
   *  512 只建一次；屏幕上也就一百多像素，足够锐。 */
  function makeCoreTexture() {
    var S = 512;
    var c = document.createElement('canvas');
    c.width = c.height = S;
    var g = c.getContext('2d');
    var cx = S / 2, cy = S / 2, R = S * 0.335;
    var i;

    // 被引力拉长的外光：暖白在最里面，往外很快转冷，才不会变成一颗黄球
    var halo = g.createRadialGradient(cx, cy, R * 0.92, cx, cy, S * 0.5);
    halo.addColorStop(0, 'rgba(255, 238, 202, 0.46)');
    halo.addColorStop(0.22, 'rgba(255, 226, 184, 0.22)');
    halo.addColorStop(0.55, 'rgba(186, 214, 255, 0.1)');
    halo.addColorStop(1, 'rgba(150, 190, 255, 0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, S, S);

    // 暗核：压暗门后方的空间，不能画成一个实心黑饼。
    // 之前 0~0.7R 的 alpha 都是 1，再叠 NormalBlending + renderOrder 6，
    // 结果就是门顶上贴了一颗硬边黑球（非常像渲染错误）。
    // 现在峰值只到 0.55，且从 0.35R 就开始收，边缘完全化开。
    var core = g.createRadialGradient(cx, cy - R * 0.08, R * 0.06, cx, cy, R * 1.06);
    core.addColorStop(0, 'rgba(3, 6, 13, 0.5)');
    core.addColorStop(0.35, 'rgba(3, 6, 13, 0.55)');
    core.addColorStop(0.62, 'rgba(5, 9, 18, 0.34)');
    core.addColorStop(0.85, 'rgba(7, 12, 24, 0.12)');
    core.addColorStop(1, 'rgba(8, 14, 26, 0)');
    g.fillStyle = core;
    g.beginPath();
    g.arc(cx, cy, R, 0, TAU);
    g.fill();

    // 光子环：三道由细到粗的描边，叠出一圈有厚度的亮边
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (i = 0; i < 3; i++) {
      g.lineWidth = R * (0.011 + i * 0.011);
      g.strokeStyle = i === 0
        ? 'rgba(255, 250, 236, 0.92)'
        : 'rgba(255, 230, 186, 0.26)';
      g.shadowColor = 'rgba(255, 222, 172, 0.85)';
      g.shadowBlur = R * 0.16;
      g.beginPath();
      g.arc(cx, cy, R * (1.012 + i * 0.014), 0, TAU);
      g.stroke();
    }

    // 下侧弧更亮：门里的光是从下面打上来的
    g.lineWidth = R * 0.028;
    g.strokeStyle = 'rgba(255, 248, 228, 0.55)';
    g.shadowBlur = R * 0.24;
    g.beginPath();
    g.arc(cx, cy, R * 1.02, Math.PI * 0.16, Math.PI * 0.84);
    g.stroke();

    // 上侧一道更淡、更远的弧：被引力折到球背面的那半圈盘面
    g.lineWidth = R * 0.013;
    g.strokeStyle = 'rgba(255, 206, 150, 0.42)';
    g.shadowColor = 'rgba(255, 186, 112, 0.6)';
    g.shadowBlur = R * 0.14;
    g.beginPath();
    g.arc(cx, cy, R * 1.17, Math.PI * 1.1, Math.PI * 1.9);
    g.stroke();

    // 环上撒一把极细的尘，破掉「一圈干净的渐变」
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(255, 246, 224, 1)';
    for (i = 0; i < 90; i++) {
      var a = Math.random() * TAU;
      var rr = R * rnd(1.015, 1.24);
      g.globalAlpha = rnd(0.12, 0.5);
      g.beginPath();
      g.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, R * rnd(0.005, 0.016), 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;

    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  /** 吸积盘贴图：一圈斜看的亮环，中间空出来给黑球。
   *  真正的三维盘在屏幕上是「一条压扁的椭圆」，所以直接把它画进贴图，
   *  比用几千颗粒子去堆更干净，也不会在亮背景上糊成一团噪点。 */
  function makeDiskTexture() {
    var S = 512;
    var c = document.createElement('canvas');
    c.width = c.height = S;
    var g = c.getContext('2d');
    var cx = S / 2, cy = S / 2;
    var i;

    g.save();
    g.translate(cx, cy);
    g.scale(1, 0.46);          // 压成椭圆：盘面斜着朝我们
    g.globalCompositeOperation = 'lighter';

    // 盘面本身：极淡的一层，真正的亮度交给两条边
    var grd = g.createRadialGradient(0, 0, S * 0.3, 0, 0, S * 0.48);
    grd.addColorStop(0, 'rgba(255, 224, 172, 0.07)');
    grd.addColorStop(0.3, 'rgba(255, 206, 146, 0.08)');
    grd.addColorStop(0.62, 'rgba(206, 224, 255, 0.04)');
    grd.addColorStop(0.86, 'rgba(178, 206, 255, 0.015)');
    grd.addColorStop(1, 'rgba(178, 206, 255, 0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(0, 0, S * 0.48, 0, TAU);
    g.fill();

    // 内缘：一圈细而亮的暖边，是「物质在这里转得最快」的那条线。
    // 半径 0.345S 落在黑球（半径约 0.33S）外面一点，不会被视界吃掉。
    // 不用一整笔连续描边，而是分四十来段、每段粗细和明暗都不一样：
    // 一笔画完的圆环太像塑料圈，分段才像被拉成丝的发光物质。
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(255, 196, 128, 0.85)';
    g.shadowColor = 'rgba(255, 170, 90, 0.9)';
    g.shadowBlur = 18;
    var seg = 42;
    for (i = 0; i < seg; i++) {
      if (Math.random() < 0.12) continue;
      g.globalAlpha = rnd(0.3, 1);
      g.lineWidth = rnd(4.2, 7.6);
      g.beginPath();
      g.arc(0, 0, S * 0.345, i / seg * TAU, (i + 1.28) / seg * TAU);
      g.stroke();
    }
    g.globalAlpha = 1;

    // 盘面上的细纹：长短、明暗都抖一点，看起来是物质在流，不是一圈塑料环
    g.shadowBlur = 0;
    for (i = 0; i < 190; i++) {
      var a0 = Math.random() * TAU;
      var rr = S * rnd(0.32, 0.46);
      var span = rnd(0.02, 0.14);
      g.lineWidth = rnd(0.6, 1.8);
      g.strokeStyle = 'rgba(255, 206, 150, ' + rnd(0.06, 0.2).toFixed(2) + ')';
      g.beginPath();
      g.arc(0, 0, rr, a0, a0 + span);
      g.stroke();
    }

    g.restore();

    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  /** 包住视界的一团极淡的暖光，给黑洞一点体积，也让它在浅色天空上不孤零零 */
  function makeGlowTexture() {
    var S = 256;
    var c = document.createElement('canvas');
    c.width = c.height = S;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    grd.addColorStop(0, 'rgba(255, 240, 208, 0.5)');
    grd.addColorStop(0.3, 'rgba(255, 226, 178, 0.18)');
    grd.addColorStop(0.62, 'rgba(196, 220, 255, 0.07)');
    grd.addColorStop(1, 'rgba(170, 200, 255, 0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, S, S);

    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  /* ----------------------------- 视界 ----------------------------- */

  var glowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: makeGlowTexture(),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.34
    })
  );
  glowMesh.renderOrder = 0;
  glowMesh.frustumCulled = false;
  scene.add(glowMesh);

  var diskMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: makeDiskTexture(),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 1
    })
  );
  diskMesh.renderOrder = 1;
  diskMesh.frustumCulled = false;
  scene.add(diskMesh);

  var coreMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: makeCoreTexture(),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending
    })
  );
  coreMesh.renderOrder = 6;
  coreMesh.frustumCulled = false;
  scene.add(coreMesh);

  /* ----------------------------- 着色器 ----------------------------- */

  var SPRAY_VS = [
    'attribute float aAngle;',
    'attribute float aR0;',
    'attribute float aR1;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aPhase;',
    'attribute float aTint;',
    'attribute float aSpin;',
    'attribute float aSoft;',
    '',
    'uniform float uTime;',
    'uniform float uBurst;',
    'uniform float uDist;',
    'uniform float uPx;',
    'uniform float uR;',
    'uniform float uScale;',
    'uniform float uSizeMul;',
    'uniform float uAlphaMul;',
    'uniform float uLag;',
    'uniform vec3 uCore;',
    '',
    'varying float vAlpha;',
    'varying float vTint;',
    'varying float vSoft;',
    'varying float vAge;',
    '',
    'void main() {',
    '  // 每颗粒子只是 age 的函数：GPU 现算，不需要 CPU 积分',
    '  float age = fract(uTime / aLife + aPhase - uLag);',
    '',
    '  // 半径：刚被甩出门顶时扩得快，越远越慢',
    '  float grow = 1.0 - pow(1.0 - age, 2.2);',
    '  float r = mix(aR0, aR1, grow) * uR * (1.0 + uBurst * 0.22);',
    '',
    '  // 绕门轴旋转：越往下转得越多，散开时自然拉出螺旋',
    '  float ang = aAngle + aSpin * (age * age * 2.4 + age * 0.6);',
    '  float x = uCore.x + cos(ang) * r;',
    '  float z = sin(ang) * r * 0.55;',
    '',
    '  // 往下掉：越老落得越快，落幅跟它飞出去的远近成正比',
    '  float fall = pow(age, 1.5) * (aR1 * 1.45 + 2.0) * uR;',
    '  float y = uCore.y - fall;',
    '',
    '  // 一点点不规则，让伞面不是一块几何面',
    '  x += sin(age * 7.0 + aPhase * 37.0) * 5.0 * uScale * age;',
    '  z += cos(age * 5.0 + aPhase * 23.0) * 7.0 * uScale * age;',
    '',
    '  float persp = uDist / max(1.0, uDist - z);',
    '  vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '',
    '  float sz = aSize * uScale * persp * uPx * (0.72 + 0.7 * age) * uSizeMul;',
    '  gl_PointSize = clamp(sz, 1.0, 260.0);',
    '',
    '  // 出生 5% 内亮起，走完一半开始散掉；雾点整体压得很淡',
    '  float a = smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.52, 1.0, age));',
    '  a *= mix(1.0, 0.16, aSoft);',
    '  a *= 0.55 + 0.45 * persp;',
    '  a *= 0.86 + 0.14 * sin(uTime * 2.3 + aPhase * 41.0);',
    '  vAlpha = a * (1.0 + uBurst * 1.5) * uAlphaMul;',
    '  vTint = aTint;',
    '  vSoft = aSoft;',
    '  vAge = age;',
    '}'
  ].join('\n');

  var SPRAY_FS = [
    'precision highp float;',
    'varying float vAlpha;',
    'varying float vTint;',
    'varying float vSoft;',
    'varying float vAge;',
    'uniform float uMode;',
    '',
    'void main() {',
    '  vec2 d = gl_PointCoord - 0.5;',
    '  float rr = length(d) * 2.0;',
    '  if (rr > 1.0) discard;',
    '',
    '  float k = max(0.0, 1.0 - rr);',
    '',
    '  // 刚离开门口的偏暖（门里透出来的光），越往外越冷',
    '  float warm = mix(1.0, 0.12, smoothstep(0.05, 0.78, vAge));',
    '  warm = clamp(warm + (vTint - 0.5) * 0.45, 0.0, 1.0);',
    '',
    '  vec3 col;',
    '  float a;',
    '  if (uMode < 0.5) {',
    '    // 尘：心是暖白，边是饱和的冷蓝 —— 落在浅色天空和门板上也能看出轮廓',
    '    vec3 hot = mix(vec3(0.78, 0.88, 1.0), vec3(1.0, 0.86, 0.66), warm);',
    '    col = mix(vec3(0.24, 0.48, 0.98), hot, smoothstep(0.1, 0.8, k));',
    '    a = pow(k, mix(1.7, 1.3, vSoft)) * vAlpha;',
    '  } else {',
    '    // 辉：一层纯加光，叠出空气里的亮',
    '    col = mix(vec3(0.36, 0.62, 1.0), vec3(1.0, 0.82, 0.56), warm * 0.85);',
    '    a = pow(k, 2.9) * vAlpha;',
    '  }',
    '',
    '  gl_FragColor = vec4(col, a);',
    '}'
  ].join('\n');

  var RING_VS = [
    'attribute float aAngle;',
    'attribute float aRad;',
    'attribute float aSpd;',
    'attribute float aSize;',
    'attribute float aTint;',
    '',
    'uniform float uTime;',
    'uniform float uBurst;',
    'uniform float uDist;',
    'uniform float uPx;',
    'uniform float uR;',
    'uniform float uScale;',
    'uniform vec3 uCore;',
    '',
    'varying float vAlpha;',
    'varying float vTint;',
    '',
    'void main() {',
    '  float ang = aAngle + uTime * aSpd * (1.0 + uBurst * 1.8);',
    '  float r = aRad * uR * (1.0 + uBurst * 0.3);',
    '',
    '  // 斜着的一个圆：x 是圆面，y/z 是透视压扁后的那两个方向',
    '  float x = uCore.x + cos(ang) * r;',
    '  float y = uCore.y + sin(ang) * r * 0.46;',
    '  float z = sin(ang) * r * 0.89;',
    '',
    '  float persp = uDist / max(1.0, uDist - z);',
    '  vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '',
    '  gl_PointSize = clamp(aSize * uScale * persp * uPx, 1.0, 64.0);',
    '',
    '  // 转到前面（z 大）的那半圈更亮：环在转，不是一圈静态的点',
    '  float near = smoothstep(-1.0, 1.0, sin(ang));',
    '  vAlpha = (0.3 + 0.7 * near) * persp * (1.0 + uBurst * 1.6);',
    '  vTint = aTint;',
    '}'
  ].join('\n');

  var RING_FS = [
    'precision highp float;',
    'varying float vAlpha;',
    'varying float vTint;',
    '',
    'void main() {',
    '  vec2 d = gl_PointCoord - 0.5;',
    '  float rr = length(d) * 2.0;',
    '  if (rr > 1.0) discard;',
    '  float core = pow(max(0.0, 1.0 - rr), 2.4);',
    '  vec3 warm = vec3(1.0, 0.94, 0.80);',
    '  vec3 cool = vec3(0.72, 0.89, 1.0);',
    '  gl_FragColor = vec4(mix(cool, warm, vTint), core * vAlpha);',
    '}'
  ].join('\n');

  var INFALL_VS = [
    'attribute float aAngle;',
    'attribute float aRad;',
    'attribute float aSpd;',
    'attribute float aSize;',
    'attribute float aLife;',
    'attribute float aPhase;',
    '',
    'uniform float uTime;',
    'uniform float uBurst;',
    'uniform float uDist;',
    'uniform float uPx;',
    'uniform float uR;',
    'uniform float uScale;',
    'uniform vec3 uCore;',
    '',
    'varying float vAlpha;',
    '',
    'void main() {',
    '  float age = fract(uTime / aLife + aPhase);',
    '',
    '  // 从外圈螺旋掉回视界，越靠近转得越快',
    '  float r = mix(aRad, 1.06, pow(age, 0.72)) * uR;',
    '  float ang = aAngle + aSpd * (age * age * 2.6 + age * 0.8);',
    '',
    '  float x = uCore.x + cos(ang) * r;',
    '  float y = uCore.y + sin(ang) * r * 0.46;',
    '  float z = sin(ang) * r * 0.89;',
    '',
    '  float persp = uDist / max(1.0, uDist - z);',
    '  vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '',
    '  gl_PointSize = clamp(aSize * uScale * persp * uPx, 1.0, 64.0);',
    '',
    '  float a = smoothstep(0.0, 0.18, age) * (1.0 - smoothstep(0.86, 1.0, age));',
    '  vAlpha = a * 0.85 * (1.0 + uBurst * 1.2);',
    '}'
  ].join('\n');

  var INFALL_FS = [
    'precision highp float;',
    'varying float vAlpha;',
    '',
    'void main() {',
    '  vec2 d = gl_PointCoord - 0.5;',
    '  float rr = length(d) * 2.0;',
    '  if (rr > 1.0) discard;',
    '  float core = pow(max(0.0, 1.0 - rr), 2.6);',
    '  gl_FragColor = vec4(vec3(0.86, 0.93, 1.0), core * vAlpha);',
    '}'
  ].join('\n');

  var sprayDustMat = new THREE.ShaderMaterial({
    uniforms: layerUniforms(1, 0.95, 0, 0),
    vertexShader: SPRAY_VS,
    fragmentShader: SPRAY_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NormalBlending
  });

  var sprayGlowMat = new THREE.ShaderMaterial({
    uniforms: layerUniforms(2.1, 0.24, 1, 0),
    vertexShader: SPRAY_VS,
    fragmentShader: SPRAY_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  /** 迟滞一层：把同一颗粒子画在「0.06 秒前」的位置上，稍微放大、调暗。
   *  它不像细线那样把画面刮出一道道白丝，但能让每一颗都有一个柔和的拖头，
   *  整片看起来才是「在流」而不是「在闪」。 */
  var sprayTrailMat = new THREE.ShaderMaterial({
    uniforms: layerUniforms(1.5, 0.5, 1, 0.045),
    vertexShader: SPRAY_VS,
    fragmentShader: SPRAY_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  var ringMat = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: RING_VS,
    fragmentShader: RING_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  var infallMat = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: INFALL_VS,
    fragmentShader: INFALL_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  /* ----------------------------- 几何 ----------------------------- */

  function emptyPosition(n) {
    return new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  }

  /** 喷流：一颗颗从门顶甩出去的光。
   *  七成粒子按「喷口」分组：同一组的初始方位、旋转速度、飞多远都很接近，
   *  相位错开铺满，于是同一组连成一条往下掉的螺旋光带；剩下三成自由散开，
   *  把光带之间的空隙填成雾。没有这一步，所有粒子各转各的，
   *  画面上就只剩一层均匀的白点，像雪。 */
  function buildSpray(n) {
    var geo = new THREE.BufferGeometry();
    var angle = new Float32Array(n);
    var r0 = new Float32Array(n);
    var r1 = new Float32Array(n);
    var size = new Float32Array(n);
    var life = new Float32Array(n);
    var phase = new Float32Array(n);
    var tint = new Float32Array(n);
    var spin = new Float32Array(n);
    var soft = new Float32Array(n);

    // 每个喷口的脾气：转多快、甩多远。黑洞周围不是均匀的一圈风。
    // 八个方向里正好有正下方两股：门顶正中那一道光会顺着门板大量往下落。
    var JETS = 8;
    var jetSpin = [];
    var jetReach = [];
    for (var j = 0; j < JETS; j++) {
      jetSpin.push(rnd(1.0, 1.9));
      jetReach.push(j === 2 || j === 6 ? rnd(3.2, 5.6) : rnd(2.6, 6.4));
    }

    for (var i = 0; i < n; i++) {
      var haze = Math.random() < 0.12;
      var clustered = (i % 5) !== 4;
      var jet = i % JETS;

      if (clustered) {
        angle[i] = jet / JETS * TAU + rnd(-0.18, 0.18);
        spin[i] = jetSpin[jet] + rnd(-0.05, 0.05);
        r1[i] = Math.max(2.1, jetReach[jet] + rnd(-0.45, 0.45));
      } else {
        angle[i] = Math.random() * TAU;
        r1[i] = 2.4 + Math.pow(Math.random(), 0.78) * 4.6;
        spin[i] = rnd(0.8, 2.2);
      }

      r0[i] = rnd(1.05, 1.35);
      size[i] = haze ? rnd(20, 70) : rnd(2.2, 6.0);
      life[i] = haze ? rnd(8, 12.5) : rnd(5.2, 9.6);
      phase[i] = Math.random();
      tint[i] = Math.random() < 0.3 ? rnd(0.55, 1) : rnd(0, 0.28);
      soft[i] = haze ? 1 : 0;
    }

    geo.setAttribute('position', emptyPosition(n));
    geo.setAttribute('aAngle', new THREE.BufferAttribute(angle, 1));
    geo.setAttribute('aR0', new THREE.BufferAttribute(r0, 1));
    geo.setAttribute('aR1', new THREE.BufferAttribute(r1, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    geo.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
    geo.setAttribute('aSpin', new THREE.BufferAttribute(spin, 1));
    geo.setAttribute('aSoft', new THREE.BufferAttribute(soft, 1));
    return geo;
  }

  /** 吸积环：贴着视界转的一圈碎光 */
  function buildRing(n) {
    var geo = new THREE.BufferGeometry();
    var angle = new Float32Array(n);
    var rad = new Float32Array(n);
    var spd = new Float32Array(n);
    var size = new Float32Array(n);
    var tint = new Float32Array(n);

    for (var i = 0; i < n; i++) {
      angle[i] = Math.random() * TAU;
      rad[i] = rnd(1.13, 1.62);
      spd[i] = rnd(0.65, 1.9);
      size[i] = rnd(2.0, 4.8);
      tint[i] = Math.random() < 0.7 ? rnd(0.6, 1) : rnd(0, 0.3);
    }

    geo.setAttribute('position', emptyPosition(n));
    geo.setAttribute('aAngle', new THREE.BufferAttribute(angle, 1));
    geo.setAttribute('aRad', new THREE.BufferAttribute(rad, 1));
    geo.setAttribute('aSpd', new THREE.BufferAttribute(spd, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
    return geo;
  }

  /** 落尘：从环外掉回视界的少量火星 */
  function buildInfall(n) {
    var geo = new THREE.BufferGeometry();
    var angle = new Float32Array(n);
    var rad = new Float32Array(n);
    var spd = new Float32Array(n);
    var size = new Float32Array(n);
    var life = new Float32Array(n);
    var phase = new Float32Array(n);

    for (var i = 0; i < n; i++) {
      angle[i] = Math.random() * TAU;
      rad[i] = rnd(2.6, 4.4);
      spd[i] = (Math.random() < 0.5 ? -1 : 1) * rnd(0.9, 1.8);
      size[i] = rnd(1.4, 3.2);
      life[i] = rnd(5, 9);
      phase[i] = Math.random();
    }

    geo.setAttribute('position', emptyPosition(n));
    geo.setAttribute('aAngle', new THREE.BufferAttribute(angle, 1));
    geo.setAttribute('aRad', new THREE.BufferAttribute(rad, 1));
    geo.setAttribute('aSpd', new THREE.BufferAttribute(spd, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    return geo;
  }

  var lite = window.innerWidth <= 720;
  var sprayGeo = null;
  var sprayDust = null;
  var sprayGlow = null;
  var sprayTrail = null;
  var ringPts = null;
  var infallPts = null;

  function buildAll() {
    if (sprayGeo) {
      scene.remove(sprayDust, sprayGlow, sprayTrail, ringPts, infallPts);
      sprayGeo.dispose();
      ringPts.geometry.dispose();
      infallPts.geometry.dispose();
    }

    // 尘 / 辉 / 拖尾共用同一份几何：位置都是着色器现算的，
    // 多画几遍只是换混合方式和时间偏移
    sprayGeo = buildSpray(lite ? 2200 : 4800);
    sprayDust = new THREE.Points(sprayGeo, sprayDustMat);
    sprayGlow = new THREE.Points(sprayGeo, sprayGlowMat);
    sprayTrail = new THREE.Points(sprayGeo, sprayTrailMat);
    ringPts = new THREE.Points(buildRing(lite ? 150 : 300), ringMat);
    infallPts = new THREE.Points(buildInfall(lite ? 34 : 64), infallMat);

    sprayDust.renderOrder = 5;
    sprayTrail.renderOrder = 4;
    sprayGlow.renderOrder = 3;
    ringPts.renderOrder = 2;
    infallPts.renderOrder = 2;

    sprayTrail.frustumCulled = false;
    sprayDust.frustumCulled = false;
    sprayGlow.frustumCulled = false;
    ringPts.frustumCulled = false;
    infallPts.frustumCulled = false;

    scene.add(ringPts, infallPts, sprayGlow, sprayTrail, sprayDust);
  }

  /* ----------------------------- 尺寸 / 门 ----------------------------- */

  function sizeCanvas() {
    var root = document.getElementById('gate') || canvas.parentNode;
    var w = (root && root.clientWidth) || window.innerWidth;
    var h = (root && root.clientHeight) || window.innerHeight;
    if (!w || !h) return false;

    var dpr = Math.min(window.devicePixelRatio || 1, w <= 720 ? 1.6 : MAX_DPR);
    if (w === W && h === H && dpr === DPR) return false;

    W = w;
    H = h;
    DPR = dpr;

    renderer.setPixelRatio(DPR);
    renderer.setSize(W, H, false);

    camera.aspect = W / H;
    camera.position.set(0, 0, camDist());
    camera.updateProjectionMatrix();

    U.uDist.value = camDist();
    U.uPx.value = DPR;

    // 跨过断点时换一档密度：先建起来，门还没到也能先跑
    var nextLite = W <= 720;
    if (nextLite !== lite) {
      lite = nextLite;
      buildAll();
    }
    applyDoor();
    return true;
  }

  /** 把门矩形换算成世界坐标，并把黑洞挂在门顶正中 */
  function applyDoor() {
    if (!door || !W || !H) return;

    var cx = door.x + door.w * 0.5 - W / 2;
    var top = H / 2 - door.y;

    U.uCore.value.set(cx, top, 0);
    // 视界直径约门宽的一半：再大就把门洞整个吃掉，再小就压不住画面
    U.uR.value = Math.max(18, door.w * 0.26);
    U.uScale.value = U.uR.value / 48;

    coreMesh.position.set(cx, top, 0);
    coreMesh.scale.setScalar(U.uR.value * 3.05);

    // 吸积盘比黑球大一圈，斜着铺开；它才是「这是个黑洞」最直接的信号
    diskMesh.position.set(cx, top, -1);
    diskMesh.scale.setScalar(U.uR.value * 5.6);

    glowMesh.position.set(cx, top, -2);
    glowMesh.scale.setScalar(U.uR.value * 6);
  }

  /* ----------------------------- 循环 ----------------------------- */

  var time = 0, last = 0, raf = 0;
  var alive = false;
  var burst = 0;
  var started = false;

  function frame(t) {
    if (!alive) return;
    raf = requestAnimationFrame(frame);

    if (!last) last = t;
    var dt = (t - last) / 1000;
    last = t;
    if (dt > 0.06) dt = 0.06;
    time = (time + dt) % 3600;

    if (burst > 0) burst = Math.max(0, burst - dt * 0.9);

    U.uTime.value = time;
    U.uBurst.value = burst;

    // 视界极慢地呼吸一下，别让那一圈亮边像一张静图
    var pulse = 1 + Math.sin(time * 0.8) * 0.015;
    coreMesh.scale.setScalar(U.uR.value * 3.05 * pulse);
    glowMesh.material.opacity = 0.34 + Math.sin(time * 0.55) * 0.05 + burst * 0.3;
    diskMesh.material.opacity = 0.9 + Math.sin(time * 0.7 + 1.2) * 0.06 + burst * 0.3;

    renderer.render(scene, camera);
    if (!started) { started = true; canvas.classList.add('is-on'); }
  }

  function start() {
    if (alive) return;
    alive = true;
    last = 0;
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    alive = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  /* ----------------------------- 对外 ----------------------------- */

  function setDoor(rect) {
    var resized = sizeCanvas();
    if (!rect) return;
    door = rect;
    applyDoor();
    if (!alive) start();
    else if (resized) { /* 相机已经重算，下一帧自然是新的位置 */ }
  }

  function burstOnce() {
    burst = 1;
  }

  function init() {
    buildAll();
    sizeCanvas();
    // 还没拿到门：先按窗口中心跑起来，gate.js 一 layout 就会把门传进来
    if (!door) applyDoor();
    start();

    // gate.js 万一比本文件先跑完，那一次 setDoor 会落空：补一次，
    // 直接从 DOM 上量门框，别让整层停在屏幕中央
    function needDoor() {
      if (door) return;
      var el = document.getElementById('gateDoor');
      if (!el) return;
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setDoor({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }
    setTimeout(needDoor, 250);
    setTimeout(needDoor, 900);

    var resizeTimer = 0;
    function onResize() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (sizeCanvas()) applyDoor();
      }, 120);
    }
    window.addEventListener('resize', onResize, { passive: true });
    if (window.ResizeObserver) {
      var root = document.getElementById('gate');
      if (root) new ResizeObserver(onResize).observe(root);
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stop(); else start();
    });

    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      bail();
    }, false);

    // 等样式表生效再量一次：首帧可能拿到的是 canvas 的内在尺寸
    setTimeout(function () {
      if (sizeCanvas()) applyDoor();
    }, 200);
  }

  window.GateParticles = {
    setDoor: setDoor,
    burst: burstOnce,
    stop: stop,
    debug: function () {
      return {
        W: W, H: H, dpr: DPR, door: door, lite: lite,
        core: [U.uCore.value.x, U.uCore.value.y], r: U.uR.value,
        n: (sprayGeo ? sprayGeo.attributes.aAngle.count : 0) +
           (ringPts ? ringPts.geometry.attributes.aAngle.count : 0) +
           (infallPts ? infallPts.geometry.attributes.aAngle.count : 0),
        time: +time.toFixed(2)
      };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
