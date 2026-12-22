/* ==========================================================================
 * core.js · 核心层
 * --------------------------------------------------------------------------
 * 全站唯一的基础设施：DOM 查询、转义、路由参数、存储、收藏、登录态、Toast、图标。
 * 其余模块通过全局命名空间 `YY` 访问，不直接互相引用，便于单独调试。
 *
 * 依赖：data.js（需先加载，提供 window.COMICS）
 * 暴露：window.YY
 * ========================================================================== */
window.YY = (function () {
  'use strict';

  /* ------------------------------ 常量 ------------------------------ */
  var FAV_KEY = 'yy-favs';       // 追漫清单（localStorage，存作品 id 数组）
  // 登录态已迁到 HttpOnly Cookie（yy_token），前端脚本读不到令牌。
  // 这里只用两个本地缓存：AUTH_KEY（是否可能已登录）与 PROFILE_KEY（显示用的资料）。
  var AUTH_KEY = 'yy-auth';
  var LEGACY_TOKEN_KEY = 'yy-token';   // 旧版存在本地的 JWT，启动时清掉
  // 后端地址：只要是通过 http(s) 打开（本地 3000 / 本地 8000 / 线上 IP:端口），
  // 一律走同源相对路径 /api/*；只有直接双击 HTML（file://）预览时才回落到本地 3000。
  // 这样同一份代码在 Node 与 FastAPI 两种后端下都能直接工作。
  var API_BASE = location.protocol === 'file:' ? 'http://localhost:3000' : '';

  var data = window.COMICS || [];
  // 简介与章节目录单独打包（data-detail.js），只有详情页会引：
  // 列表页拿到的 YY.data 里没有 desc / chs，别在别处读这两个字段。
  var detailMap = window.COMIC_DETAIL || {};

  /**
   * 整体替换数据（供 store.js 在接口数据到达后调用）。
   * 原地清空再填充，保证 YY.data 的数组引用不变——已经渲染过的模块
   * 不需要重新绑定，byId/tagStats 等读取函数也会立刻看到新数据。
   */
  function replaceData(list, details) {
    if (Array.isArray(list)) {
      data.length = 0;
      for (var i = 0; i < list.length; i++) data.push(list[i]);
      window.COMICS = data;
    }
    if (details && typeof details === 'object') {
      detailMap = details;
      window.COMIC_DETAIL = detailMap;
    }
  }

  /** 1x1 透明 GIF：懒加载图片先占位，有 src 才不会渲染 alt 文字与破图图标 */
  var BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  /* ------------------------------ DOM ------------------------------ */
  /** 查询单个元素 */
  function $(sel, root) { return (root || document).querySelector(sel); }
  /** 查询元素集合，返回真数组（可使用 forEach/filter） */
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  /** HTML 转义：所有拼接进模板的用户/抓取数据都必须过一遍，避免 XSS 与破版 */
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ------------------------------ 数据 ------------------------------ */
  /** 按 id 取作品（id 以字符串比较，兼容 URL 参数） */
  function byId(id) {
    for (var i = 0; i < data.length; i++) {
      if (String(data[i].id) === String(id)) return data[i];
    }
    return null;
  }

  /** 取详情补充数据 { desc, chs }；没引 data-detail.js 的页面返回 null */
  function detailOf(id) {
    return detailMap[String(id)] || null;
  }

  /** 读取地址栏参数，如 ?id=12 */
  function param(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
  }

  /** 相对时间：今天 / 昨天 / N 天前 / MM/DD */
  function daysAgo(dateStr) {
    var d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return '';
    var diff = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (diff <= 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff < 30) return diff + ' 天前';
    return dateStr.slice(5).replace('-', '/');
  }

  /** 从「第 236 话」里取出 236；没有则返回 0 */
  function chapterNo(item) {
    var m = /第(\d+)话/.exec(item.chapter || '');
    return m ? parseInt(m[1], 10) : 0;
  }

  /** 统计各题材数量，返回按数量倒序的 [{tag, count}] */
  function tagStats(exclude) {
    var counts = {};
    data.forEach(function (x) {
      (x.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return Object.keys(counts)
      .filter(function (t) { return t !== '漫画' && (exclude || []).indexOf(t) === -1; })
      .map(function (t) { return { tag: t, count: counts[t] }; })
      .sort(function (a, b) { return b.count - a.count; });
  }

  /** 热度格式化：1608900 -> 160.89万，便于榜单对齐 */
  function fmtHeat(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(2) + '亿';
    if (n >= 10000) return (n / 10000).toFixed(2).replace(/\.?0+$/, '') + '万';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.?0+$/, '') + 'k';
    return n > 0 ? String(n) : '—';
  }

  /* ------------------------------ 收藏 ------------------------------ */
  // 未登录：清单存 localStorage（FAV_KEY），行为和以前一致。
  // 登录后：以服务器 favorites 表为准，本地只留一份镜像（FAV_CACHE_KEY）
  // 供首屏渲染，避免爱心图标闪烁或误显示。
  var FAV_CACHE_KEY = 'yy-favs-cache';

  function readJSON(key) {
    try {
      var raw = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(raw) ? raw.map(String) : [];
    } catch (e) { return []; }
  }

  /** 带会话 Cookie 的接口请求（收藏同步专用；同源请求自动携带 Cookie） */
  function favRequest(method, path, body) {
    var headers = { 'Content-Type': 'application/json' };
    return fetch(API_BASE + path, {
      method: method,
      headers: headers,
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || data.success === false) throw new Error(data.message || '请求失败');
        return data;
      });
    });
  }

  var favs = {
    ready: false,   // 登录态下，服务器清单是否已拉到
    server: [],     // 登录态下的服务器清单（内存）

    /** 读取追漫 id 列表 */
    list: function () {
      if (user.isLogged()) {
        return favs.ready ? favs.server.slice() : readJSON(FAV_CACHE_KEY);
      }
      return readJSON(FAV_KEY);
    },

    has: function (id) { return favs.list().indexOf(String(id)) > -1; },

    /** 整体写入清单：未登录写本地；已登录算差异后同步服务器 */
    save: function (list) {
      if (!user.isLogged()) {
        localStorage.setItem(FAV_KEY, JSON.stringify(list));
        favs._emit(list);
        return;
      }
      var next = list.map(String);
      var prev = favs.list();
      var add = next.filter(function (x) { return prev.indexOf(x) === -1; });
      var del = prev.filter(function (x) { return next.indexOf(x) === -1; });

      favs.server = next;
      favs.ready = true;
      localStorage.setItem(FAV_CACHE_KEY, JSON.stringify(next));
      favs._emit(next);
      favs._sync(add, del);
    },

    /** 收藏/取消收藏，返回操作后是否已收藏 */
    toggle: function (id) {
      var list = favs.list();
      var key = String(id);
      var i = list.indexOf(key);
      var item = byId(id);
      var name = item ? '《' + item.title + '》' : '';
      if (i > -1) {
        list.splice(i, 1);
        toast('已取消追漫' + name);
        favs.save(list);
        return false;
      }
      list.unshift(key);
      toast('已加入追漫' + name);
      favs.save(list);
      return true;
    },

    _emit: function (list) {
      // 通知其他页面区块刷新（如「我的追漫」列表）
      document.dispatchEvent(new CustomEvent('yy:favs', { detail: list }));
    },

    _apply: function (list) {
      favs.server = (list || []).map(String);
      favs.ready = true;
      localStorage.setItem(FAV_CACHE_KEY, JSON.stringify(favs.server));
      favs._emit(favs.server);
    },

    _sync: function (add, del) {
      if (!add.length && !del.length) return Promise.resolve();
      return favRequest('POST', '/api/favs/sync', { add: add, remove: del })
        .then(function (data) { favs._apply(data.list || []); })
        .catch(function () {
          toast('清单同步失败，请检查网络');
          favs.refresh();
        });
    },

    /** 从服务器拉取账号清单（页面启动时调用） */
    refresh: function () {
      if (!user.isLogged()) return Promise.resolve([]);
      return favRequest('GET', '/api/favs')
        .then(function (data) { favs._apply(data.list || []); return favs.server; })
        .catch(function () { return favs.list(); });
    },

    /** 登录成功：把本地匿名清单并入账号，随后清空本地，避免污染其他账号 */
    onLogin: function () {
      var local = readJSON(FAV_KEY);
      favs.ready = false;
      var p = local.length
        ? favRequest('POST', '/api/favs/sync', { add: local, remove: [] })
            .then(function (data) {
              localStorage.removeItem(FAV_KEY);
              favs._apply(data.list || []);
            })
        : favs.refresh();
      return p.catch(function () { /* 合并失败不挡登录，下次刷新会自动纠正 */ });
    },

    /** 退出登录：回到本地清单视角 */
    onLogout: function () {
      favs.ready = false;
      favs.server = [];
      localStorage.removeItem(FAV_CACHE_KEY);
      favs._emit(readJSON(FAV_KEY));
    }
  };

  /* ------------------------------ 登录态 ------------------------------ */
  var PROFILE_KEY = 'yy-profile';
  var DEFAULT_AVATAR = 'imgs/offen/blblfmj.webp';

  // 清掉旧版遗留在 localStorage 的 JWT（现在会话只在 HttpOnly Cookie 里）
  try { localStorage.removeItem(LEGACY_TOKEN_KEY); } catch (e) { /* 忽略 */ }

  var user = {
    /** 是否「可能已登录」：真实有效性由服务端 Cookie 决定，进页面后以 /api/me 校正 */
    isLogged: function () { return localStorage.getItem(AUTH_KEY) === '1'; },

    /**
     * 显示用用户名：来自资料缓存（登录、改资料时写入）。
     * 令牌已在 HttpOnly Cookie 中，脚本不再解析 JWT。
     */
    name: function () {
      var p = user.profile();
      return (p && p.username) || '';
    },

    /** 完整资料缓存（用户名/头像/简介/邮箱/验证状态）；读不到时用缓存兜底 */
    profile: function () {
      try {
        return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      } catch (e) { return null; }
    },
    saveProfile: function (p) {
      if (!p) return;
      try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (e) { /* 配额满，忽略 */ }
    },
    displayName: function () { return user.name() || '已登录'; },
    avatar: function () {
      var p = user.profile();
      return (p && p.avatar) || DEFAULT_AVATAR;
    },
    loginName: function () { return user.name(); },

    /** 登录成功后调用：标记已登录并写入资料缓存 */
    save: function (profile) {
      localStorage.setItem(AUTH_KEY, '1');
      if (profile) user.saveProfile(profile);
    },
    clear: function () {
      localStorage.removeItem(AUTH_KEY);
      localStorage.removeItem(PROFILE_KEY);
    },

    /** 向服务端确认当前 Cookie 是否有效；失效时清掉本地缓存 */
    refresh: function () {
      if (!user.isLogged()) return Promise.resolve(null);
      return fetch(API_BASE + '/api/me', { credentials: 'same-origin' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (d) {
          if (d && d.user) {
            user.saveProfile(d.user);
            return d.user;
          }
          user.clear();
          return null;
        })
        .catch(function () { return user.profile(); });
    },

    /** 退出登录：通知服务端清 Cookie，并清掉本地缓存与追漫缓存 */
    logout: function () {
      return fetch(API_BASE + '/api/logout', { method: 'POST', credentials: 'same-origin' })
        .catch(function () { /* 网络失败也清本地 */ })
        .then(function () {
          user.clear();
          favs.onLogout();
        });
    }
  };

  /* ------------------------------ Toast ------------------------------ */
  /**
   * 轻提示，2 秒后自动消失；同一位置可堆叠。
   * @param {string} msg  提示文字（按纯文本写入，不会解析 HTML）
   * @param {'ok'|'err'} [kind]  带图标：ok 打勾、err 打叉。不传则只有文字。
   */
  function toast(msg, kind) {
    var wrap = $('.toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'toast-wrap';
      document.body.appendChild(wrap);
    }
    var el = document.createElement('div');
    el.className = 'toast' + (kind === 'ok' || kind === 'err' ? ' toast-' + kind : '');

    var mark = kind === 'ok'
      ? '<svg class="toast-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.6l3.1 3.1L13 5.4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : kind === 'err'
        ? '<svg class="toast-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>'
        : '';

    if (mark) {
      // 图标走 innerHTML，文字仍用 textContent 单独写入，避免把消息里的尖括号当标签
      el.innerHTML = mark + '<span></span>';
      el.lastChild.textContent = String(msg == null ? '' : msg);
    } else {
      el.textContent = msg;
    }

    wrap.appendChild(el);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { el.remove(); }, 260);
    }, kind === 'err' ? 3200 : 1900);   // 失败信息留久一点，够看清原因
  }

  /* ------------------------------ 图标 ------------------------------ */
  /** 统一的内联 SVG，避免额外图标字体请求 */
  var icons = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4 6.2 20.5l1.1-6.5L2.6 9.4l6.5-.9L12 2.6z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 20s-7.5-4.6-9.3-9A5.2 5.2 0 0 1 12 6.5 5.2 5.2 0 0 1 21.3 11c-1.8 4.4-9.3 9-9.3 9z"/></svg>',
    heartSolid: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 20.5S3.6 15.4 1.7 10.6A5.7 5.7 0 0 1 12 6.1a5.7 5.7 0 0 1 10.3 4.5C20.4 15.4 12 20.5 12 20.5z"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5-11-6.5z"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></svg>',
    fire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3s5 4 5 8a5 5 0 0 1-10 0c0-2 1-3 1-3s0 3 2 3c1.5 0 1.5-1.6 1.5-3C11.5 6.4 12 3 12 3z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    dice: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="8.5" cy="8.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="8.5" cy="15.5" r="1.3" fill="currentColor" stroke="none"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 4.5h12v16l-6-4.2-6 4.2v-16z"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-9z"/><path d="M4 10h16M9 14h6"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'
  };

  // 已登录时启动即拉取账号清单与资料（异步，不阻塞首屏；失效会自动清缓存）
  if (user.isLogged()) {
    favs.refresh();
    user.refresh();
  }

  return {
    data: data,
    setData: replaceData,
    blank: BLANK,
    api: API_BASE,
    $: $, $$: $$, esc: esc,
    byId: byId, detailOf: detailOf, param: param, daysAgo: daysAgo, chapterNo: chapterNo, tagStats: tagStats,
    fmtHeat: fmtHeat,
    favs: favs,
    user: user,
    toast: toast,
    icons: icons
  };
})();
