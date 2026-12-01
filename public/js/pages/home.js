/* ==========================================================================
 * pages/home.js · 首页
 * --------------------------------------------------------------------------
 * 1. Hero 区搜索与统计数字
 * 2. 「人气推荐」网格 + 综合/国漫/日漫/恋爱 四个切换
 * 3. 侧栏：今日排行榜、最近更新
 * 4. 底部「最近更新」封面球（拖动旋转 / 滚轮摊平成网格）
 *
 * 依赖：YY、YY.card、YY.nav
 * 暴露：YY.pages.home.init() / .repaint()
 *
 * 为什么要分 init 和 repaint：
 *   store.js 在接口数据到达后会把 YY.data 原地替换掉，此时页面已经画完了。
 *   如果直接再调一次 init()，所有 addEventListener 会重复绑定（点一次触发两次）。
 *   所以把「画内容」抽成 render()，init 只负责绑事件并调一次 render，
 *   数据更新时由 app.js 调 repaint() —— 只重画，不重复绑事件。
 * ========================================================================== */
(function (YY) {
  'use strict';

  var $ = YY.$, esc = YY.esc, icons = YY.icons;

  /** 按更新时间倒序 */
  function byFresh(a, b) {
    return new Date(b.updated || 0) - new Date(a.updated || 0);
  }

  var render = null;   // init 时赋值为内部的 render()，供 repaint 调用

  function init() {
    /* ------------------------- 网格结构 ------------------------- */
    // 一屏 5 列 × 4 行：比原来多一行，右侧栏不再孤零零地多出一大块空白
    var HOME_COUNT = 20;
    var gridHost = $('#homeGrid');
    var activeGroup = 'all';

    /** 当前网格列数，与 css 断点保持一致（1080 → 4 列，720 → 3 列，460 → 2 列） */
    function cols() {
      return YY.card.cols();
    }

    /** 手机端只放 12 部（3 列 4 行 / 2 列 6 行），整页更短。
        末行零头由 YY.card.grid 统一裁掉，这里只负责数量上限。 */
    function fit(list) {
      return cols() <= 3 ? list.slice(0, 12) : list;
    }

    function paint(list) {
      if (!list.length) {
        gridHost.innerHTML = '<div class="empty">' + icons.empty +
          '<b>这个分类暂时没有作品</b><p>换一个标签看看，或去分类页按条件筛选</p></div>';
        return;
      }
      YY.card.grid(gridHost, fit(list));
    }

    // 切换分组：综合 / 国漫 / 日漫 / 恋爱
    // 地区用的是数据里的真实值（国漫 / 日韩 / 欧美 / 港台），
    // 之前写成「日漫」导致切过去一片空白
    var groups = {
      all: function () { return YY.data.slice(0, HOME_COUNT); },
      guo: function () {
        return YY.data.filter(function (x) { return x.region === '国漫'; }).slice(0, HOME_COUNT);
      },
      ri: function () {
        return YY.data.filter(function (x) {
          return x.region === '日韩' || x.region === '日漫' || x.region === '韩漫';
        }).slice(0, HOME_COUNT);
      },
      love: function () {
        return YY.data.filter(function (x) {
          return (x.tags || []).indexOf('恋爱') > -1;
        }).slice(0, HOME_COUNT);
      }
    };

    /* ------------------------- 渲染：只画内容，可重复调用 ------------------------- */
    function doRender() {
      var data = YY.data;

      /* 首屏统计 */
      $('#statCount').textContent = data.length;
      $('#statOngoing').textContent = data.filter(function (x) {
        return x.status === '连载中';
      }).length;
      var tagSet = {};
      data.forEach(function (x) {
        (x.tags || []).forEach(function (t) { tagSet[t] = 1; });
      });
      $('#statTag').textContent = Object.keys(tagSet).length;

      /* 人气推荐网格（保持当前选中的分组） */
      paint(groups[activeGroup]());

      /* 侧栏：今日排行榜 */
      YY.card.rank($('#homeRank'), data.slice(0, 8));

      /* 侧栏：最近更新 */
      var latest = data.slice().sort(byFresh).slice(0, 6);
      $('#homeUpdates').innerHTML = latest.map(function (x) {
        return '<a class="update-item" href="index02.html?id=' + x.id + '">' +
          '<span class="u-title">' + esc(x.title) + '</span>' +
          '<span class="u-time">' + YY.daysAgo(x.updated) + '</span></a>';
      }).join('');
    }

    /* ------------------------- 事件绑定：整个生命周期只执行一次 ------------------------- */
    var tabs = YY.$$('#homeTabs button');
    tabs.forEach(function (t) {
      t.addEventListener('click', function () {
        tabs.forEach(function (o) { o.setAttribute('aria-selected', 'false'); });
        t.setAttribute('aria-selected', 'true');
        activeGroup = t.getAttribute('data-group');
        paint(groups[activeGroup]());
      });
    });

    // 横竖屏切换会改变列数：条目数与末行零头都要重算
    YY.card.watchCols(function () {
      paint(groups[activeGroup]());
      if (orb) orb.relayout();
    });

    /* ------------------------- 底部封面球 ------------------------- */
    // 最近更新 40 部：默认是一颗可拖动的球，滚轮或右侧分段按钮摊平成网格。
    // 封面带 loading="lazy"，滚到附近才取图；这里只管数据、列数与按钮联动。
    var latestHost = $('#homeLatest');
    var orb = null;
    if (latestHost && YY.orb) {
      orb = YY.orb.create(latestHost, {
        items: YY.data.slice().sort(byFresh).slice(0, 40),
        cols: YY.card.cols,
        onMode: function (mode) {
          YY.$$('#orbSwitch button').forEach(function (b) {
            b.setAttribute('aria-selected', String(b.getAttribute('data-mode') === mode));
          });
        }
      });
      YY.$$('#orbSwitch button').forEach(function (b) {
        b.addEventListener('click', function () {
          if (orb) orb.setMode(b.getAttribute('data-mode'));
        });
      });
    }

    /* ------------------------- Hero 搜索 ------------------------- */
    var input = $('#heroSearch');
    var go = function () {
      var q = (input.value || '').trim();
      location.href = 'category.html' + (q ? '?q=' + encodeURIComponent(q) : '');
    };
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') go();
      });
    }
    var btn = $('#heroSearchBtn');
    if (btn) btn.addEventListener('click', go);

    /* ------------------------- 首次渲染 ------------------------- */
    doRender();
    render = doRender;
  }

  YY.pages = YY.pages || {};
  YY.pages.home = {
    init: init,
    /** 接口数据到达后调用：只重画内容，不重新绑定事件 */
    repaint: function () { if (render) render(); }
  };
})(window.YY);
