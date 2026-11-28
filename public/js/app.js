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
    my: { page: 'my', nav: 'mine' }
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
   * 启动：先让 store 取接口数据（失败自动回退静态 data.js），
   * 数据就绪后再初始化页面，避免页面渲染到空列表。
   */
  function boot() {
    if (YY.store && YY.store.load) {
      YY.store.load().then(start, start);
    } else {
      start();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window.YY);
