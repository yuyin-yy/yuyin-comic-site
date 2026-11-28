/* ==========================================================================
 * store.js · 数据源（接口优先，静态回退）
 * --------------------------------------------------------------------------
 * 目标：把「页面读 data.js」改成「页面读 /api/comics/bootstrap」，
 *       这样后台导入新数据后，刷新页面即可看到更新，不需要重新发布静态文件。
 *
 * 机制：
 *   1. 启动时请求 /api/comics/bootstrap（一次拿列表 + 详情，gzip 后约 150KB）
 *   2. 成功后用 YY.setData() 原地替换 YY.data 与详情表，页面模块无需改动
 *   3. 失败（接口挂了/断网）自动回退到页面上已引入的 data.js，站点不会白屏
 *   4. URL 加 ?src=static 可强制使用静态数据，方便对照排查
 *
 * 依赖：core.js（YY.setData / YY.api）
 * 暴露：YY.store.load()
 * ========================================================================== */
(function (YY) {
  'use strict';

  YY.store = {
    mode: 'static',
    loaded: false,

    load: function () {
      if (!window.fetch || !YY.setData) return Promise.resolve(false);

      var query = new URLSearchParams(location.search);
      if (query.get('src') === 'static') {
        document.documentElement.setAttribute('data-source', 'static');
        return Promise.resolve(false);
      }

      var url = YY.api + '/api/comics/bootstrap';

      return fetch(url, { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function (d) {
          if (!d || !d.success || !d.list || !d.list.length) throw new Error('接口返回空数据');
          YY.setData(d.list, d.details || {});
          YY.store.mode = 'api';
          YY.store.loaded = true;
          document.documentElement.setAttribute('data-source', 'api');
          console.info('[store] 接口数据已加载：' + d.count + ' 部，生成于 ' + (d.generated_at || ''));
          return true;
        })
        .catch(function (err) {
          console.warn('[store] 接口不可用，回退静态 data.js：' + err.message);
          document.documentElement.setAttribute('data-source', 'static');
          return false;
        });
    }
  };
})(window.YY);
