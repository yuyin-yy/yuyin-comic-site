/* ==========================================================================
 * store.js · 数据源（静态优先渲染，接口后台静默刷新）
 * --------------------------------------------------------------------------
 * 目标：既保留「刷新页面就能拿到最新数据」，又消除每次进页面 0.5~1s 的白屏等待。
 *
 * 机制（相比旧版的关键变化：不再等接口回来才渲染）：
 *   1. 页面自带的 data.js（同步脚本）一加载就有数据，页面可以立刻画出来；
 *   2. 之后后台请求 /api/comics/bootstrap，成功则用 YY.setData() 原地替换；
 *   3. 请求带 If-None-Match，数据没变时服务端回 304，几乎零流量零等待；
 *   4. 同一次会话里已经加载过接口数据，就存在 sessionStorage，
 *      返回同一页时直接读缓存、秒开，同时后台再校验一次是否有新版本；
 *   5. 接口挂了/断网就保持静态 data.js，站点照常可用。
 *
 * 依赖：core.js（YY.setData / YY.api）
 * 暴露：YY.store.load()
 * ========================================================================== */
(function (YY) {
  'use strict';

  var CACHE_KEY = 'yy:data:v1';

  /** 读 sessionStorage 里的接口数据缓存（本标签页会话内有效） */
  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (!d || !d.list || !d.list.length) return null;
      return d;
    } catch (e) { return null; }
  }

  function writeCache(d) {
    try {
      // 只存真正需要的部分，避免塞爆 5MB 配额
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({
        version: d.version || '',
        list: d.list,
        details: d.details || {}
      }));
    } catch (e) { /* 配额满/隐私模式，忽略即可，下次直接走接口 */ }
  }

  YY.store = {
    mode: 'static',
    loaded: false,
    version: '',

    load: function () {
      var query = new URLSearchParams(location.search);
      if (query.get('src') === 'static') {
        document.documentElement.setAttribute('data-source', 'static');
        return Promise.resolve(false);
      }
      if (!window.fetch || !YY.setData) return Promise.resolve(false);

      // ① 会话内已有缓存：立刻用缓存渲染（秒开），再后台校验
      var cached = readCache();
      if (cached) {
        YY.setData(cached.list, cached.details);
        YY.store.mode = 'api';
        YY.store.version = cached.version || '';
        document.documentElement.setAttribute('data-source', 'api-cache');
      } else {
        // ② 没有缓存：页面此刻已经用静态 data.js 渲染好了，这里不阻塞，继续后台拉接口
        document.documentElement.setAttribute('data-source', 'static');
      }

      // 后台请求接口：带 ETag 校验；数据没变时服务端 304，几乎零成本
      var url = YY.api + '/api/comics/bootstrap';
      var headers = {};
      if (cached && cached.version) headers['If-None-Match'] = '"' + cached.version + '"';

      return fetch(url, { headers: headers })
        .then(function (res) {
          if (res.status === 304) {
            document.documentElement.setAttribute('data-source', 'api-cache');
            YY.store.loaded = true;
            return { fresh: false };
          }
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json().then(function (d) { return { fresh: true, data: d }; });
        })
        .then(function (r) {
          if (r.fresh) {
            var d = r.data;
            if (!d || !d.success || !d.list || !d.list.length) throw new Error('接口返回空数据');
            YY.setData(d.list, d.details || {});
            YY.store.mode = 'api';
            YY.store.version = d.version || '';
            YY.store.loaded = true;
            writeCache(d);
            document.documentElement.setAttribute('data-source', 'api');
            console.info('[store] 接口数据已加载：' + d.count + ' 部');
            // 通知页面：数据有更新，已经渲染过的区块需要重画一遍
            document.dispatchEvent(new CustomEvent('yy:data', { detail: { count: d.count } }));
          }
          return true;
        })
        .catch(function (err) {
          // 接口不可用：静态 data.js 已经在渲染了，站点不受影响
          console.warn('[store] 接口不可用，保持静态 data.js：' + err.message);
          return false;
        });
    }
  };
})(window.YY);
