/* ==========================================================================
 * app.js · 启动器
 * --------------------------------------------------------------------------
 * 按 <body data-page="..."> 决定加载哪个页面模块，并统一初始化
 * 全站公共部分（导航、页脚、卡片事件、滚动进场、站娘）。
 *
 * 页面标识：home | category | rank | updates | detail | auth | my
 * 新增页面只需：加一个 pages/xxx.js 并在下面 ROUTES 里登记。
 * ========================================================================== */
(function (YY) {
  'use strict';

  /** 路由表：data-page → 页面模块名 + 导航高亮键 */
  var ROUTES = {
    home: { page: 'home', nav: 'home' },
    category: { page: 'category', nav: 'category' },
    rank: { page: 'rank', nav: 'rank' },
    updates: { page: 'updates', nav: 'fresh' },
    detail: { page: 'detail', nav: 'category' },
    auth: { page: 'auth', nav: '' },
    my: { page: 'my', nav: 'mine' },
    profile: { page: 'profile', nav: 'mine' },
    verify: { page: 'accountVerify', nav: '' },
    reset: { page: 'accountReset', nav: '' }
  };

  function start() {
    var key = document.body.getAttribute('data-page') || '';
    var route = ROUTES[key];

    // 按页面裁剪过依赖的页面（如登录页只有 core + auth + mascot）会缺模块，
    // 这里逐个判断，缺了就跳过，不让一个未引入的模块把整页启动流程打断。
    if (YY.nav) YY.nav.render(route ? route.nav : '');
    if (YY.footer) YY.footer.render();
    if (YY.card) {
      YY.card.bindFav();
      YY.card.reveal();
    }
    if (YY.mascot) YY.mascot.init();
    // 诗句背景的动态层（发随风动 + 浮光）要在诗句之前启动，进度才能一帧不丢
    if (YY.poemFx && YY.poemFx.init) YY.poemFx.init();
    // 尾屏诗句：只有「我的追漫」有这一段，其余页面取不到节点会直接返回
    if (YY.poem) YY.poem.init();

    if (route && YY.pages[route.page]) {
      YY.pages[route.page].init();
    }

    // 首屏背景动态层：只首页有，内部自己判断 WebGL / 减少动效 / ?fx=0
    if (key === 'home' && YY.heroFx) {
      YY.heroFx.init();
    }
  }

  /**
   * 启动：先用页面自带的静态 data.js 立即渲染（data.js 是同步脚本，此时已有数据），
   * 再后台请求接口静默刷新——数据到了就原地替换，没到也不影响已经画出来的内容。
   *
   * 这样每个页面都是「秒开」，不会再等接口 0.5~1s 才渲染；同一次会话里
   * 第二次进入同一页还会命中 sessionStorage 缓存，更快。
   */
  function boot() {
    start();                       // ① 立即用静态数据渲染
    if (YY.store && YY.store.load) {
      YY.store.load();             // ② 后台拉接口，回来再 setData 刷新
    }
  }

  /* 接口数据到达后，把当前页面重画一遍。
     store.js 会把 YY.data 原地替换掉并派发 yy:data，但此前没有任何页面监听，
     导致「接口刷新」实际上不生效——用户必须手动刷新页面才能看到新数据。
     这里统一转给页面的 repaint()（只重画内容，不重复绑定事件）；
     没有实现 repaint 的页面（updates / detail / my）会被自动跳过。 */
  document.addEventListener('yy:data', function () {
    var route = ROUTES[document.body.getAttribute('data-page') || ''];
    if (!route) return;
    var mod = YY.pages[route.page];
    if (mod && typeof mod.repaint === 'function') {
      try {
        mod.repaint();
      } catch (err) {
        // 重画失败不应该影响已经渲染好的静态内容
        console.warn('[app] 页面重画失败：' + err.message);
      }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window.YY);
