/* ==========================================================================
 * admin.js · 数据管理后台（左侧导航 + 右侧内容）
 * --------------------------------------------------------------------------
 * 分工：
 *   概览   → /api/admin/overview
 *   作品   → /api/admin/comics（增删改查）
 *   用户   → /api/admin/users
 *   收藏   → /api/admin/favorites
 *   导入   → /api/admin/import + /api/admin/tasks
 *   系统   → /api/admin/system
 * 安全：所有 /api/admin/* 都要「已登录 + 用户名在 ADMIN_USERS 里」，
 *       前端的隐藏与跳转只是体验，真正的判断在服务器。
 * ========================================================================== */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  if (!YY.user.isLogged()) {
    location.replace('Login.html?next=admin.html');
    return;
  }

  var TABS = {
    overview: { title: '概览', sub: '站点与数据的整体状态' },
    comics: { title: '作品管理', sub: '搜索、编辑、删除作品；改动立即生效' },
    users: { title: '用户', sub: '注册账号与收藏数量；管理员由服务器配置决定（时间为北京时间）' },
    favorites: { title: '收藏', sub: '全站收藏排行与总量' },
    import: { title: '数据导入', sub: '全站更新开关、一键更新与导入数据库' },
    system: { title: '系统状态', sub: 'Node、MySQL、数据接口的运行情况' },
    logs: { title: '更新日志', sub: '每天 04:30 自动更新的详细进程，回看导入了哪些作品' }
  };

  var tab = 'overview';
  var comics = {
    page: 1, size: 20, q: '', status: '', in: 'title', order: 'desc',
    health: '',    // 健康度筛选：stalled / norating / nofav
    arch: '0',     // 归档视图：0 未归档 / 1 已归档 / all 全部
    total: 0, list: []
  };
  // 批量选择：id -> true。跨页保留，切筛选/翻页不清空（清空由用户点按钮）
  var picked = Object.create(null);
  // 批量模式：默认关闭，复选框列与批量条都不显示，避免常驻的视觉噪音
  var selectMode = false;
  // 图表数据一次拉齐，概览与收藏共用
  var chartsData = null;
  var users = { page: 1, size: 20, q: '', in: 'username', order: 'asc', total: 0, list: [] };
  var me = { id: 0, username: '' };   // 当前登录账号，用来禁掉「删除自己」
  var editing = null;
  var deleting = null;
  var polling = null;
  var updateState = null;
  var updatePoll = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(YY.api + path, {
      method: opts.method || 'GET',
      headers: headers,
      credentials: 'same-origin',
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var msg = data.message || data.detail || ('请求失败（HTTP ' + res.status + '）');
        if (typeof msg !== 'string') msg = JSON.stringify(msg);
        var err = new Error(msg);
        err.status = res.status;
        throw err;
      });
    });
  }

  function deny(err) {
    if (err.status === 401) {
      YY.toast('登录已失效，请重新登录', 'err');
      setTimeout(function () { location.replace('Login.html?next=admin.html'); }, 800);
      return true;
    }
    if (err.status === 403) {
      $('#adWho').textContent = '当前账号没有管理权限';
      YY.toast(err.message, 'err');
      return true;
    }
    return false;
  }

  function fmtInt(n) {
    return n == null ? '—' : Number(n).toLocaleString();
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    return String(ts).slice(0, 16);
  }

  /* ------------------------------ 标签切换 ------------------------------ */
  function switchTab(name, force) {
    if (!TABS[name]) return;
    tab = name;
    Array.prototype.forEach.call(document.querySelectorAll('#adNav button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-tab') === name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-panel]'), function (p) {
      p.hidden = p.getAttribute('data-panel') !== name;
    });
    $('#adTitle').textContent = TABS[name].title;
    $('#adSub').textContent = TABS[name].sub;
    // 系统状态要「活着」的读数：切进来开始轮询，切走立刻停，不在后台白烧请求
    if (name === 'system') startSystemPoll(); else stopSystemPoll();
    // 更新进度同理：切离导入页停掉定时器（进入时由 loadCurrent 触发一次查询）
    if (name !== 'import') stopUpdatePoll();
    // 同步到地址栏，刷新/收藏后还能回到同一页
    if (history.replaceState) history.replaceState(null, '', '#' + name);
    if (force !== true) return;
    loadCurrent();
  }

  function loadCurrent() {
    var map = {
      overview: loadOverview,
      comics: loadComics,
      users: loadUsers,
      favorites: loadFavorites,
      import: function () { loadTasks(); loadUpdateStatus(); },
      system: loadSystem,
      logs: loadLogs
    };
    if (map[tab]) map[tab]();
  }

  /* ------------------------------ 概览 ------------------------------ */
  function loadOverview() {
    return api('/api/admin/overview').then(function (d) {
      var s = d.stats || {};
      $('#stTotal').textContent = fmtInt(s.total);
      $('#stSerial').textContent = fmtInt(s.serial);
      $('#stDone').textContent = fmtInt(s.done);
      $('#stUpdated').textContent = s.last_updated || '—';

      var recent = d.recent || [];
      $('#ovRecent').innerHTML = recent.length
        ? recent.map(function (x, i) {
          return '<div class="ad-row"><span class="idx">' + (i + 1) + '</span>'
            + '<span class="ttl">' + esc(x.title) + '</span>'
            + '<span class="meta">' + esc(x.chapter || '') + '</span>'
            + '<span class="meta">' + esc(x.updated || '') + '</span></div>';
        }).join('')
        : '<div class="ad-empty">暂无数据</div>';

      var top = d.top_favorites || [];
      $('#ovTopFav').innerHTML = top.length
        ? top.map(function (x, i) {
          return '<div class="ad-row"><span class="idx">' + (i + 1) + '</span>'
            + '<span class="ttl">' + esc(x.title || ('#' + x.id)) + '</span>'
            + '<span class="meta">' + fmtInt(x.n) + ' 人</span></div>';
        }).join('')
        : '<div class="ad-empty">还没有人收藏</div>';

      return loadCharts();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('概览加载失败：' + e.message, 'err');
    });
  }

  /* ------------------------------ 图表 ------------------------------ */
  /** 拉一次图表数据，概览与收藏共用；切换 tab 时只重画不重拉 */
  function loadCharts(force) {
    if (!YY.chart) return Promise.resolve();
    if (chartsData && !force) { paintCharts(); return Promise.resolve(); }
    return api('/api/admin/charts').then(function (d) {
      chartsData = d;
      paintCharts();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('图表数据加载失败：' + e.message, 'err');
    });
  }

  /** 只画当前可见面板里的图：隐藏容器高度是 0，Chart.js 会画出 0 尺寸 */
  function paintCharts() {
    if (!chartsData || !YY.chart) return;
    var d = chartsData;
    if (tab === 'overview') {
      YY.chart.bar($('#chMonthly'), d.monthly, { emptyText: '还没有更新记录' });
      YY.chart.hbar($('#chTags'), d.tags, { emptyText: '还没有题材数据' });
      YY.chart.doughnut($('#chStatus'), d.status);
    } else if (tab === 'favorites') {
      YY.chart.hbar($('#chFavTop'), d.favTop, { emptyText: '还没有人收藏' });
      YY.chart.hbar($('#chFavTags'), d.favTags, { emptyText: '还没有收藏题材数据' });
      YY.chart.line($('#chFavWeek'), d.favWeekly, { emptyText: '近 8 周没有新增收藏' });

      // 近 7 天的新增 / 取消来自 fav_events 流水表，没数据时保持「—」而不是 0，
      // 免得被误读成「今天真的没人收藏」。
      var ev = d.favEvents;
      if (ev) {
        $('#favAdd7').textContent = ev.add;
        $('#favRemove7').textContent = ev.remove;
        $('#favSince').textContent = ev.since
          ? '流水记录自 ' + ev.since + ' 起：历史收藏已补录为「新增」，更早的「取消」无法追溯，因此取消数会偏少。'
          : '收藏 / 取消统计从今天开始记录，此前的历史数据未纳入。';
      }
    }
  }

  /* ------------------------------ 作品 ------------------------------ */
  function loadComics() {
    var qs = '?page=' + comics.page + '&page_size=' + comics.size
      + '&in=' + comics.in + '&order=' + comics.order
      + '&archived=' + comics.arch
      + (comics.q ? '&q=' + encodeURIComponent(comics.q) : '')
      + (comics.status ? '&status=' + encodeURIComponent(comics.status) : '')
      + (comics.health ? '&health=' + encodeURIComponent(comics.health) : '');
    $('#adBody').innerHTML = '<tr><td colspan="9" class="ad-empty">加载中…</td></tr>';

    return api('/api/admin/comics' + qs).then(function (d) {
      comics.list = d.list || [];
      comics.total = d.total || 0;
      renderComics(d);
    }).catch(function (e) {
      if (!deny(e)) $('#adBody').innerHTML = '<tr><td colspan="9" class="ad-empty">' + esc(e.message) + '</td></tr>';
    });
  }

  function renderComics(d) {
    if (!comics.list.length) {
      $('#adBody').innerHTML = '<tr><td colspan="9" class="ad-empty">没有匹配的作品</td></tr>';
    } else {
      $('#adBody').innerHTML = comics.list.map(function (x) {
        var pill = x.status === '已完结' ? 'pill done' : 'pill live';
        var on = !!picked[x.id];
        var archTag = Number(x.archived) ? ' <span class="pill arch">已归档</span>' : '';
        return '<tr' + (on ? ' class="is-picked"' : '') + '>'
          + '<td class="ad-col-pick"><input type="checkbox" class="ad-pick" data-id="' + x.id + '"'
          + (on ? ' checked' : '') + ' aria-label="选择 ' + esc(x.title) + '"></td>'
          + '<td class="num">' + x.id + '</td>'
          + '<td class="t-title"><b title="' + esc(x.title) + '">' + esc(x.title) + '</b>' + archTag + '</td>'
          + '<td class="t-chapter" title="' + esc(x.chapter || '') + '">' + esc(x.chapter || '—') + '</td>'
          + '<td><span class="' + pill + '">' + esc(x.status || '—') + '</span></td>'
          + '<td class="num">' + fmtInt(x.heat) + '</td>'
          + '<td class="num">' + (Number(x.rating) > 0 ? Number(x.rating).toFixed(1) : '—') + '</td>'
          + '<td class="num">' + esc(x.updated || '—') + '</td>'
          + '<td class="t-act">'
          + '<button type="button" class="linkbtn" data-act="edit" data-id="' + x.id + '">编辑</button>'
          + '<button type="button" class="linkbtn danger" data-act="del" data-id="' + x.id + '">删除</button>'
          + '</td></tr>';
      }).join('');
    }
    var pages = Math.max(1, Math.ceil((d.total || 0) / comics.size));
    $('#adPageInfo').textContent = '第 ' + d.page + ' / ' + pages + ' 页 · 共 ' + d.total + ' 部';
    $('#adPrev').disabled = d.page <= 1;
    $('#adNext').disabled = d.page >= pages;
    syncBatch();
  }

  /* ---------------------- 批量选择与归档 ---------------------- */

  /** 刷新批量条与「全选本页」的状态 */
  function syncBatch() {
    var n = Object.keys(picked).length;
    var table = $('#adTable');
    if (table) table.classList.toggle('is-selecting', selectMode);
    $('#adBatch').hidden = !selectMode;
    $('#adBatchN').textContent = n;

    var all = comics.list.length > 0 && comics.list.every(function (x) { return picked[x.id]; });
    var box = $('#adCheckAll');
    if (box) {
      box.checked = all;
      box.indeterminate = !all && comics.list.some(function (x) { return picked[x.id]; });
    }

    // 只显示当前视图该用的那个按钮：
    // 在「未归档」里看到「恢复所选」会让人以为勾选等于归档，语义混乱
    var inArch = comics.arch === '1';
    $('#adBatchArchive').style.display = inArch ? 'none' : '';
    $('#adBatchUnarchive').style.display = inArch ? '' : 'none';
  }

  function togglePick(id, on) {
    if (on) picked[id] = true; else delete picked[id];
    syncBatch();
  }

  /** 调用批量接口；归档前先把影响范围讲清楚 */
  function batchAction(action) {
    var ids = Object.keys(picked).map(Number);
    if (!ids.length) return;
    if (ids.length > 200) {
      YY.toast('单次最多 200 部，当前选了 ' + ids.length + ' 部，请分批操作', 'err');
      return;
    }

    var verb = action === 'archive' ? '归档' : '恢复';
    var tip = action === 'archive'
      ? '将归档 ' + ids.length + ' 部作品。\n\n归档后前台不再展示，数据完整保留，可在「已归档」里恢复。\n如果这些作品被用户收藏，追漫页会暂时看不到它们。'
      : '将恢复 ' + ids.length + ' 部作品。\n\n恢复后前台重新可见，被收藏的作品会回到用户的追漫列表。';
    if (!window.confirm(tip)) return;

    var btns = ['#adBatchArchive', '#adBatchUnarchive'];
    btns.forEach(function (s) { $(s).disabled = true; });

    api('/api/admin/comics/batch', {
      method: 'POST',
      // 注意：api() 内部会 JSON.stringify(opts.body)，这里必须传对象。
      // 之前多套了一层 JSON.stringify，服务端收到的是字符串，body.action 为 undefined，
      // 直接被 400 挡掉 —— 这就是「归档不了」的原因。
      body: { ids: ids, action: action }
    }).then(function (d) {
      YY.toast('已' + verb + ' ' + (d.affected || 0) + ' 部'
        + (d.favorited ? '，涉及 ' + d.favorited + ' 条用户收藏' : ''), 'ok');
      // 归档的条目从选择里移除，避免下次误操作
      ids.forEach(function (id) { delete picked[id]; });
      loadComics();
    }).catch(function (e) {
      if (!deny(e)) YY.toast(verb + '失败：' + e.message, 'err');
    }).then(function () {
      btns.forEach(function (s) { $(s).disabled = false; });
      syncBatch();
    });
  }

  /* ------------------------------ 用户 ------------------------------ */
  function loadUsers() {
    var qs = '?page=' + users.page + '&page_size=' + users.size
      + '&in=' + users.in + '&order=' + users.order
      + (users.q ? '&q=' + encodeURIComponent(users.q) : '');
    $('#usBody').innerHTML = '<tr><td colspan="8" class="ad-empty">加载中…</td></tr>';

    return api('/api/admin/users' + qs).then(function (d) {
      var list = d.list || [];
      users.list = list;      // 编辑/删除时按 id 回查
      users.total = d.total || 0;
      if (!list.length) {
        $('#usBody').innerHTML = '<tr><td colspan="8" class="ad-empty">没有用户</td></tr>';
      } else {
        $('#usBody').innerHTML = list.map(function (u) {
          var role = u.admin ? '<span class="pill admin">管理员</span>' : '<span class="pill">普通用户</span>';
          return '<tr>'
            + '<td class="num">' + u.id + '</td>'
            + '<td><b>' + esc(u.username) + '</b></td>'
            // 邮箱只读展示：换绑要验证所有权，后台不提供修改入口
            + '<td class="t-mail" title="' + esc(u.email || '') + '">'
            + (u.email ? esc(u.email) : '—') + '</td>'
            + '<td>' + role + '</td>'
            + '<td class="num">' + fmtInt(u.favs) + '</td>'
            + '<td class="num">' + fmtTime(u.created_at) + '</td>'
            + '<td class="num">' + fmtTime(u.last_login) + '</td>'
            + '<td class="t-act">'
            + '<button type="button" class="linkbtn" data-act="u-edit" data-id="' + u.id + '">编辑</button>'
            + ((u.id === me.id || u.id === 1)
              ? '<span class="linkbtn danger" style="opacity:.35;cursor:not-allowed" title="' + (u.id === 1 ? '站长账号不能删除' : '不能删除当前登录的账号') + '">删除</span>'
              : '<button type="button" class="linkbtn danger" data-act="u-del" data-id="' + u.id + '">删除</button>')
            + '</td></tr>';
        }).join('');
      }
      var pages = Math.max(1, Math.ceil(users.total / users.size));
      $('#usPageInfo').textContent = '第 ' + d.page + ' / ' + pages + ' 页 · 共 ' + users.total + ' 人';
      $('#usPrev').disabled = d.page <= 1;
      $('#usNext').disabled = d.page >= pages;
    }).catch(function (e) {
      if (!deny(e)) $('#usBody').innerHTML = '<tr><td colspan="8" class="ad-empty">' + esc(e.message) + '</td></tr>';
    });
  }

  /* ------------------------------ 收藏 ------------------------------ */
  function loadFavorites() {
    return api('/api/admin/favorites').then(function (d) {
      $('#favTotal').textContent = fmtInt(d.total);
      $('#favUsers').textContent = fmtInt(d.users);
      var top = d.top || [];
      $('#favBody').innerHTML = top.length
        ? top.map(function (x) {
          var pill = x.status === '已完结' ? 'pill done' : 'pill live';
          return '<tr>'
            + '<td class="num">' + esc(x.id) + '</td>'
            + '<td><b>' + esc(x.title || '（作品已删除）') + '</b></td>'
            + '<td><span class="' + pill + '">' + esc(x.status || '—') + '</span></td>'
            + '<td class="num">' + fmtInt(x.n) + '</td>'
            + '</tr>';
        }).join('')
        : '<tr><td colspan="4" class="ad-empty">还没有收藏记录</td></tr>';

      return loadCharts();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('收藏统计加载失败：' + e.message, 'err');
    });
  }

  /* ------------------------------ 全站更新 ------------------------------ */
  function stopUpdatePoll() {
    if (updatePoll) { clearTimeout(updatePoll); updatePoll = null; }
  }

  function renderUpdateStatus(d) {
    updateState = d || {};
    var running = !!d.running;
    var canRun = d.canRun !== false;
    var autoBtn = $('#adAutoBtn');
    var stateEl = $('#updState');
    var box = $('#adUpdBox');

    if (autoBtn) {
      autoBtn.disabled = false;
      autoBtn.textContent = d.auto ? '暂停自动更新' : '开启自动更新';
      autoBtn.classList.toggle('primary', !d.auto);
      autoBtn.classList.toggle('danger', !!d.auto);
    }
    if (stateEl) {
      var s = '自动更新：' + (d.auto ? '已开启（每天 04:30 定时抓取）' : '已暂停（定时任务会直接跳过）');
      if (d.changedAt) s += ' · 上次切换 ' + d.changedAt + (d.changedBy ? '（' + d.changedBy + '）' : '');
      if (!canRun) s += ' · 当前环境不支持从后台执行脚本';
      stateEl.textContent = s;
    }

    var inc = $('#adRunInc');
    var full = $('#adRunFull');
    if (inc) {
      inc.disabled = running || !canRun;
      inc.textContent = running && d.mode !== 'full' ? '增量更新执行中…' : '更新最近（增量）';
    }
    if (full) {
      full.disabled = running || !canRun;
      full.textContent = running && d.mode === 'full' ? '全量回刷执行中…' : '全量回刷';
    }

    if (box) {
      var hasRun = !!(d.startedAt || d.tail);
      box.hidden = !hasRun;
      if (hasRun) {
        var label = d.mode === 'full' ? '全量回刷' : '增量更新';
        $('#adUpdTitle').textContent = running ? (label + '执行中…') : ('最近一次' + label + (d.exitCode != null ? (d.exitCode === 0 ? '（已完成）' : '（退出码 ' + d.exitCode + '）') : ''));
        var meta = [];
        if (d.startedAt) meta.push('开始 ' + d.startedAt);
        if (d.startedBy) meta.push('触发人 ' + d.startedBy);
        if (d.logFile) meta.push('日志 ' + d.logFile);
        $('#adUpdMeta').textContent = meta.join(' · ');
        var logEl = $('#adUpdLog');
        var tail = d.tail || '(日志暂无内容，可能刚开始执行或已被跳过)';
        // 只有内容变化才重写 pre，并贴着底部显示最新进度
        if (logEl.textContent !== tail) {
          logEl.textContent = tail;
          logEl.scrollTop = logEl.scrollHeight;
        }
      }
    }
    stopUpdatePoll();
    if (running) updatePoll = setTimeout(loadUpdateStatus, 4000);
  }

  function loadUpdateStatus() {
    return api('/api/admin/update/status').then(renderUpdateStatus).catch(function (e) {
      if (deny(e)) return;
      var stateEl = $('#updState');
      if (stateEl) stateEl.textContent = '更新状态读取失败：' + e.message;
      stopUpdatePoll();
    });
  }

  function toggleAutoUpdate() {
    if (!updateState) return;
    var next = !updateState.auto;
    var btn = $('#adAutoBtn');
    btn.disabled = true;
    api('/api/admin/update/settings', { method: 'POST', body: { auto: next } }).then(function (d) {
      YY.toast(d.auto ? '已开启自动更新：定时任务会恢复抓取' : '已暂停自动更新：定时任务会跳过抓取', 'ok');
      return loadUpdateStatus();
    }).catch(function (e) {
      btn.disabled = false;
      if (!deny(e)) YY.toast('切换失败：' + e.message, 'err');
    });
  }

  function startFullUpdate() {
    return api('/api/admin/update/run', { method: 'POST', body: { mode: 'full', confirm: true } });
  }

  function startUpdate(mode) {
    var btn = mode === 'full' ? $('#adRunFull') : $('#adRunInc');
    var tip = mode === 'full'
      ? '全量回刷会补全缺失详情并扩大更新范围，可能持续数小时，期间会较频繁访问源站，可能触发风控提前收工。\n\n确定现在开始吗？'
      : '将立即抓取最近更新列表（约 50 部）并重建数据、导入数据库，通常需要几分钟。\n\n确定开始吗？';
    if (!window.confirm(tip)) return;
    if (!window.confirm('请再确认一次：' + (mode === 'full' ? '开始全量回刷。' : '开始增量更新。'))) return;

    btn.disabled = true;
    var body = mode === 'full' ? { mode: 'full', confirm: true } : { mode: 'incremental' };
    api('/api/admin/update/run', { method: 'POST', body: body }).then(function (d) {
      YY.toast((d && d.message) || '已启动，可在下方查看日志', 'ok');
      loadUpdateStatus();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('启动失败：' + e.message, 'err');
      loadUpdateStatus();
    });
  }

  /* ------------------------------ 导入任务 ------------------------------ */
  function loadTasks() {
    return api('/api/admin/tasks').then(function (d) {
      var list = (d.list || d.tasks || []);
      if (!list.length) {
        $('#taskBody').innerHTML = '<tr><td colspan="5" class="ad-empty">还没有任务</td></tr>';
        return;
      }
      var map = { running: '运行中', success: '成功', failed: '失败', pending: '排队中' };
      $('#taskBody').innerHTML = list.slice(0, 10).map(function (t) {
        var pill = t.status === 'success' ? 'pill done'
          : (t.status === 'failed' ? 'pill' : 'pill live');
        return '<tr>'
          + '<td class="num">' + esc(String(t.id || '').slice(0, 12)) + '</td>'
          + '<td>' + esc(t.name || '') + '</td>'
          + '<td><span class="' + pill + '">' + esc(map[t.status] || t.status || '') + '</span></td>'
          + '<td class="num">' + esc(fmtTime(t.started_at || t.created_at)) + '</td>'
          + '<td class="t-chapter">' + esc((t.output || t.error || '').slice(0, 60)) + '</td>'
          + '</tr>';
      }).join('');
    }).catch(function (e) {
      if (!deny(e)) $('#taskBody').innerHTML = '<tr><td colspan="5" class="ad-empty">' + esc(e.message) + '</td></tr>';
    });
  }

  /* ------------------------------ 系统 ------------------------------ */
  /* ------------------------------ 系统状态 ------------------------------ */
  // 每 2 秒自动拉一次，让进程内存、运行时长这些读数保持「活着」。
  // 接口本身很轻（一次 VERSION() + 一次本机 /api/health + 三个 COUNT），
  // 但仍做三件事省流量：切走就停、标签页隐藏就停、同一时刻只有一个定时器。
  var SYS_POLL_MS = 2000;
  var sysTimer = null;
  var sysBusy = false;

  function startSystemPoll() {
    if (sysTimer) return;
    sysTimer = setInterval(function () {
      if (tab === 'system' && !document.hidden) loadSystem();
    }, SYS_POLL_MS);
  }

  function stopSystemPoll() {
    if (!sysTimer) return;
    clearInterval(sysTimer);
    sysTimer = null;
  }

  function loadSystem() {
    // 防重入：接口正常时 2 秒一次没问题，但 FastAPI 挂掉时 callApi 要等 12 秒超时，
    // 不拦住的话定时器会堆出好几个并发请求。上一次没回来就跳过这一拍。
    if (sysBusy) return Promise.resolve();
    sysBusy = true;
    return api('/api/admin/system').then(function (d) {
      var node = d.node || {};
      var db = d.db || {};
      var ai = d.api || {};
      var counts = d.counts || {};

      $('#sysNode').textContent = node.version || '—';
      $('#sysDb').textContent = db.status === 'up' ? '正常' : '异常';
      $('#sysApi').textContent = ai && ai.success ? '正常' : '异常';

      var rows = [
        ['Node 版本', node.version || '—'],
        ['进程运行', (node.uptime || 0) + ' 秒'],
        ['进程内存', (node.rss_mb || 0) + ' MB'],
        ['数据库', db.status === 'up' ? ('正常（' + (db.version || '') + '）') : '连接失败'],
        ['数据接口', ai && ai.success ? ('正常 · db=' + (ai.db || '?') + ' · uptime=' + (ai.uptime || 0) + 's') : ('异常：' + (ai.error || '未知'))],
        ['作品 / 用户 / 收藏', (counts.comics || 0) + ' / ' + (counts.users || 0) + ' / ' + (counts.favorites || 0)],
        ['服务器时间', fmtTime(d.time || '')]
      ];
      $('#sysKv').innerHTML = rows.map(function (r) {
        return '<b>' + esc(r[0]) + '</b><span>' + esc(r[1]) + '</span>';
      }).join('');

      // 刷新时刻走本地时钟（秒级），每拉一次变一次，一眼能看出「确实在动」
      var tick = $('#sysTick');
      if (tick) {
        tick.textContent = '每 2 秒自动刷新 · 最后刷新 '
          + new Date().toLocaleTimeString('zh-CN', { hour12: false });
      }
    }).catch(function (e) {
      if (!deny(e)) YY.toast('系统状态加载失败：' + e.message, 'err');
    }).then(function () {
      sysBusy = false;
    });
  }

  /* ------------------------------ 日志 ------------------------------ */
  var logFiles = [];

  function loadLogs() {
    var sel = $('#logSelect');
    // 首次进入或下拉被重置时拉列表；之后切 tab 只刷新当前选中文件内容
    if (!logFiles.length) {
      sel.innerHTML = '<option>加载中…</option>';
    }
    return api('/api/admin/logs').then(function (d) {
      // 排序：每日更新日志（update-*.log）排前面，其余（PM2 的 out/err）排后面。
      // 用户来这个页面就是想看「昨晚导入了什么」，不该一进来先看到 PM2 的访问日志。
      // 排序：每日日志 → 历史归档 → PM2 日志。
      // update-history.log 也以 update- 开头，必须单独识别，否则会被排到最新一天前面。
      var rank = function (n) {
        if (/^update-\d{4}-\d{2}-\d{2}\.log$/.test(n)) return 0;
        if (n === 'update-history.log') return 1;
        return 2;
      };
      logFiles = (d.list || []).slice().sort(function (a, b) {
        var ra = rank(a.name);
        var rb = rank(b.name);
        if (ra !== rb) return ra - rb;
        return b.mtime - a.mtime;
      });
      if (!logFiles.length) {
        sel.innerHTML = '<option value="">暂无日志文件</option>';
        $('#logBody').textContent = 'logs/ 目录下还没有日志。每天 04:30 的自动更新会在这里生成 update-YYYY-MM-DD.log。';
        $('#logMeta').textContent = '';
        return;
      }
      // 保留上次选中的文件；若它已不存在或首次进入，默认选最新一份「每日更新」
      var prev = sel.value;
      var still = prev && logFiles.some(function (f) { return f.name === prev; });
      var cur;
      if (still) {
        cur = prev;
      } else {
        var daily = logFiles.filter(function (f) { return rank(f.name) === 0; })[0];
        cur = (daily || logFiles[0]).name;
      }
      sel.innerHTML = logFiles.map(function (f) {
        var label = f.name === 'update-history.log'
          ? f.name + '（7 天前归档）'
          : f.name;
        return '<option value="' + esc(f.name) + '">' + esc(label) + '</option>';
      }).join('');
      sel.value = cur;
      return loadLogContent(cur);
    }).catch(function (e) {
      if (!deny(e)) { $('#logBody').textContent = '日志加载失败：' + e.message; }
    });
  }

  function loadLogContent(name) {
    if (!name) return Promise.resolve();
    $('#logBody').textContent = '加载中…';
    return api('/api/admin/logs?file=' + encodeURIComponent(name)).then(function (d) {
      var meta = '共 ' + (d.lines || 0) + ' 行 · ' + fmtSize(d.size || 0)
        + ' · 更新于 ' + fmtMtime(d.mtime);
      if (d.truncated) meta += '（仅显示末尾 4000 行）';
      $('#logMeta').textContent = meta;
      $('#logBody').textContent = d.content || '（空日志）';
      $('#logBody').scrollTop = $('#logBody').scrollHeight; // 自动滚到最新
    }).catch(function (e) {
      if (!deny(e)) $('#logBody').textContent = '日志读取失败：' + e.message;
    });
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function fmtMtime(ms) {
    if (!ms) return '—';
    var d = new Date(Number(ms));
    if (isNaN(d.getTime())) return String(ms);
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    // 统一按北京时间显示（服务器日志按 TZ=Asia/Shanghai 命名与写入）
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ------------------------------ 编辑 ------------------------------ */
  function openEdit(id) {
    var item = comics.list.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!item) return;
    editing = item;
    $('#adEditId').textContent = '#' + item.id;
    $('#fTitle').value = item.title || '';
    $('#fChapter').value = item.chapter || '';
    $('#fStatus').value = item.status === '已完结' ? '已完结' : '连载中';
    $('#fHeat').value = item.heat == null ? 0 : item.heat;
    $('#fRating').value = Number(item.rating) > 0 ? Number(item.rating) : 0;
    $('#adEditDlg').showModal();
  }

  function saveEdit() {
    if (!editing) return;
    var title = $('#fTitle').value.trim();
    if (!title) { YY.toast('标题不能为空', 'err'); return; }

    var btn = $('#adSave');
    btn.disabled = true;
    btn.textContent = '保存中…';

    api('/api/admin/comics/' + editing.id, {
      method: 'POST',
      body: {
        title: title,
        chapter: $('#fChapter').value.trim(),
        status: $('#fStatus').value,
        heat: parseInt($('#fHeat').value, 10) || 0,
        rating: Number($('#fRating').value) || 0
      }
    }).then(function () {
      $('#adEditDlg').close();
      YY.toast('已保存，接口立即生效；静态数据约 1 秒后重建', 'ok');
      return loadComics();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('保存失败：' + e.message, 'err');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存';
    });
  }

  /* ------------------------------ 删除 ------------------------------ */
  function openDelete(id) {
    var item = comics.list.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!item) return;
    deleting = item;
    $('#adDelName').innerHTML = '即将删除：<b>#' + item.id + ' ' + esc(item.title) + '</b>';
    $('#adDelInput').value = '';
    $('#adDelDo').disabled = true;
    $('#adDelDlg').showModal();
  }

  function doDelete() {
    if (!deleting) return;
    var btn = $('#adDelDo');
    btn.disabled = true;
    btn.textContent = '删除中…';

    api('/api/admin/comics/' + deleting.id, { method: 'DELETE' }).then(function (d) {
      $('#adDelDlg').close();
      // 说清楚「删了什么、连带影响多少收藏」，比只说「删除成功」有用
      var favN = d.favorites || 0;
      YY.toast('已删除 #' + deleting.id + '《' + deleting.title + '》'
        + (favN ? '，连带清理 ' + favN + ' 条用户收藏' : '，没有用户收藏受影响'), 'ok');
      return loadComics();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('删除失败：' + e.message, 'err');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '确认删除';
    });
  }

  /* ------------------------------ 用户增删改 ------------------------------ */
  var userDlgMode = 'new';
  var userEditing = null;
  var userDeleting = null;

  function findUser(id) {
    return (users.list || []).filter(function (u) { return String(u.id) === String(id); })[0];
  }

  function openUserDlg(mode, user) {
    userDlgMode = mode;
    userEditing = user || null;
    var isRoot = !!(user && user.id === 1);   // 站长账号：只能改用户名
    $('#usDlgTitle').textContent = mode === 'new' ? '新增用户' : ('编辑用户 #' + user.id);
    $('#uName').value = user ? user.username : '';
    $('#uMail').value = user ? (user.email || '') : '';
    $('#uPass').value = '';
    $('#uAdmin').checked = !!(user && user.admin);
    // 站长账号：权限复选框锁定为管理员、密码栏也锁定（避免误动自己唯一的登入凭据）
    $('#uAdmin').disabled = isRoot;
    $('#uPass').disabled = isRoot;
    $('#uPass').placeholder = isRoot
      ? '站长账号不在此修改密码'
      : (mode === 'new' ? '6-64 位，必填' : '6-64 位，留空不修改');
    // 站长邮箱是找回账号的最后凭据，界面锁定（服务端也会拒绝）
    $('#uMail').disabled = isRoot;
    $('#uMail').placeholder = isRoot ? '站长邮箱不在此修改' : '用于登录与找回，必填';
    $('#usDlgHint').textContent = mode === 'new'
      ? '邮箱必填（用于登录与找回）；密码 6-64 位；勾选管理员后该账号也能进入本后台。'
      : (isRoot
        ? '站长账号始终是管理员，此处只能改用户名；密码与邮箱锁定。'
        : '密码留空表示不修改；邮箱留空表示保留原邮箱；改用户名后该账号需重新登录。');
    $('#usDlg').showModal();
  }

  function saveUser() {
    var name = $('#uName').value.trim();
    var mail = $('#uMail').value.trim();
    var pass = $('#uPass').value;
    var isAdmin = $('#uAdmin').checked;
    if (!name) { YY.toast('请输入用户名', 'err'); return; }

    var isRoot = !!(userEditing && userEditing.id === 1);

    // 站长账号的邮箱由界面锁定，前端也不再提交
    if (!isRoot) {
      if (userDlgMode === 'new' && !mail) { YY.toast('请填写邮箱', 'err'); return; }
      if (mail && !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(mail)) {
        YY.toast('邮箱格式不正确', 'err');
        return;
      }
    }

    var btn = $('#usSave');
    btn.disabled = true;
    btn.textContent = '保存中…';

    var body = { username: name };
    // 站长账号只提交用户名，不碰邮箱、权限与密码
    if (!isRoot) {
      body.is_admin = isAdmin ? 1 : 0;
      // 留空表示保留原邮箱（已有账号可能本来就没有邮箱）
      if (mail) body.email = mail;
    }
    if (pass && !isRoot) body.password = pass;
    if (userDlgMode === 'new' && !pass) {
      btn.disabled = false; btn.textContent = '保存';
      YY.toast('新用户必须设置密码', 'err');
      return;
    }

    var req = userDlgMode === 'new'
      ? api('/api/admin/users', { method: 'POST', body: body })
      : api('/api/admin/users/' + userEditing.id, { method: 'POST', body: body });

    req.then(function () {
      $('#usDlg').close();
      YY.toast(userDlgMode === 'new' ? '已创建用户' : '已保存修改', 'ok');
      return loadUsers();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('保存失败：' + e.message, 'err');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存';
    });
  }

  function openUserDel(user) {
    userDeleting = user;
    $('#usDelName').innerHTML = '即将删除：<b>' + esc(user.username) + '</b>（ID ' + user.id + '）';
    $('#usDelInput').value = '';
    $('#usDelDo').disabled = true;
    $('#usDelDlg').showModal();
  }

  function doUserDel() {
    if (!userDeleting) return;
    var btn = $('#usDelDo');
    btn.disabled = true;
    btn.textContent = '删除中…';
    api('/api/admin/users/' + userDeleting.id, { method: 'DELETE' }).then(function (d) {
      $('#usDelDlg').close();
      YY.toast('已删除用户 ' + userDeleting.username, 'ok');
      return loadUsers();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('删除失败：' + e.message, 'err');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '确认删除';
    });
  }

  /* ------------------------------ 导入 ------------------------------ */
  function pollTask(id, btn) {
    var tries = 0;
    clearInterval(polling);
    polling = setInterval(function () {
      tries += 1;
      api('/api/admin/tasks/' + encodeURIComponent(id)).then(function (t) {
        var status = t.status || 'unknown';
        btn.textContent = '导入中…（' + status + '）';
        if (status === 'success' || status === 'failed') {
          clearInterval(polling);
          btn.disabled = false;
          btn.textContent = '触发导入数据';
          YY.toast(status === 'success' ? ('导入完成：' + (t.output || '')) : ('导入失败：' + (t.error || '')), status === 'success' ? 'ok' : 'err');
          loadTasks();
        }
      }).catch(function () {
        if (tries > 40) {
          clearInterval(polling);
          btn.disabled = false;
          btn.textContent = '触发导入数据';
          YY.toast('查询任务超时，稍后刷新看看', 'err');
        }
      });
    }, 2500);
  }

  function startImport() {
    var btn = $('#adImport');
    btn.disabled = true;
    btn.textContent = '提交中…';
    api('/api/admin/import', { method: 'POST' }).then(function (d) {
      var task = d.task || {};
      if (!task.id) {
        btn.disabled = false;
        btn.textContent = '触发导入数据';
        YY.toast('已提交，但没有拿到任务号', 'err');
        return;
      }
      YY.toast('已提交导入任务，可稍后在下方任务列表查看', 'ok');
      loadTasks();
      pollTask(task.id, btn);
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = '触发导入数据';
      if (!deny(e)) YY.toast('触发失败：' + e.message, 'err');
    });
  }

  /* ------------------------------ 事件 ------------------------------ */
  $('#adNav').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-tab]');
    if (btn) switchTab(btn.getAttribute('data-tab'), true);
  });

  $('#adRefresh').addEventListener('click', function () {
    YY.toast('正在刷新…');
    loadCurrent();
  });

  document.addEventListener('click', function (e) {
    var act = e.target.closest('[data-act]');
    if (act) {
      var kind = act.getAttribute('data-act');
      var id = act.getAttribute('data-id');
      if (kind === 'edit') openEdit(id);
      else if (kind === 'del') openDelete(id);
      else if (kind === 'u-edit') openUserDlg('edit', findUser(id));
      else if (kind === 'u-del') { var u = findUser(id); if (u) openUserDel(u); }
      return;
    }
    var close = e.target.closest('[data-close]');
    if (close) {
      var dlg = document.getElementById(close.getAttribute('data-close'));
      if (dlg) dlg.close();
    }
  });

  $('#adSave').addEventListener('click', saveEdit);
  $('#adDelDo').addEventListener('click', doDelete);
  $('#adDelInput').addEventListener('input', function () {
    $('#adDelDo').disabled = !deleting || this.value.trim() !== String(deleting.id);
  });

  $('#adSearch').addEventListener('click', function () {
    comics.q = $('#adQ').value.trim();
    comics.in = $('#adIn').value;
    comics.page = 1;
    loadComics();
  });
  // 状态：选择即筛选
  $('#adStatus').addEventListener('change', function () {
    comics.status = this.value;
    comics.page = 1;
    loadComics();
  });
  // 排序：点击在正序/倒序之间切换
  $('#adOrderBtn').addEventListener('click', function () {
    comics.order = comics.order === 'asc' ? 'desc' : 'asc';
    paintOrderBtn();
    comics.page = 1;
    loadComics();
  });
  function paintOrderBtn() {
    var btn = $('#adOrderBtn');
    btn.classList.toggle('asc', comics.order === 'asc');
    btn.classList.toggle('desc', comics.order === 'desc');
    $('#adOrderLabel').textContent = comics.order === 'asc' ? '正序' : '倒序';
  }
  $('#adQ').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); $('#adSearch').click(); }
  });
  $('#adReset').addEventListener('click', function () {
    $('#adQ').value = '';
    $('#adStatus').value = '';
    $('#adIn').value = 'title';
    $('#adHealth').value = '';
    $('#adArchView').value = '0';
    comics.q = ''; comics.status = ''; comics.in = 'title'; comics.order = 'desc'; comics.page = 1;
    comics.health = ''; comics.arch = '0';
    picked = Object.create(null);   // 重置连带清空选择，避免带着看不见的旧勾选去批量操作
    if (selectMode) {
      selectMode = false;
      var modeBtn = $('#adBatchMode');
      if (modeBtn) {
        modeBtn.textContent = '批量管理';
        modeBtn.classList.remove('primary');
      }
    }
    paintOrderBtn();
    loadComics();
  });

  // 健康度：切到「疑似停更」这类视图时，页码要回到 1，否则可能落在空页
  $('#adHealth').addEventListener('change', function () {
    comics.health = this.value;
    comics.page = 1;
    loadComics();
  });
  $('#adArchView').addEventListener('change', function () {
    comics.arch = this.value;
    comics.page = 1;
    loadComics();
  });

  /* 批量选择：事件委托到 tbody，避免每次重绘都要重新绑定 */
  $('#adBody').addEventListener('change', function (e) {
    var box = e.target.closest('.ad-pick');
    if (!box) return;
    var id = parseInt(box.getAttribute('data-id'), 10);
    if (!Number.isFinite(id)) return;
    togglePick(id, box.checked);
    var tr = box.closest('tr');
    if (tr) tr.classList.toggle('is-picked', box.checked);
  });

  $('#adCheckAll').addEventListener('change', function () {
    var on = this.checked;
    comics.list.forEach(function (x) { togglePick(x.id, on); });
    // 只改当前页的 DOM，不整表重绘，省得闪
    Array.prototype.forEach.call($('#adBody').querySelectorAll('.ad-pick'), function (box) {
      box.checked = on;
      var tr = box.closest('tr');
      if (tr) tr.classList.toggle('is-picked', on);
    });
  });

  $('#adBatchClear').addEventListener('click', function () {
    picked = Object.create(null);
    Array.prototype.forEach.call($('#adBody').querySelectorAll('.ad-pick'), function (box) {
      box.checked = false;
      var tr = box.closest('tr');
      if (tr) tr.classList.remove('is-picked');
    });
    syncBatch();
  });

  // 进入/退出批量模式：退出时顺手清空选择，避免下次进来带着上次看不见的勾选
  $('#adBatchMode').addEventListener('click', function () {
    selectMode = !selectMode;
    this.textContent = selectMode ? '退出批量' : '批量管理';
    this.classList.toggle('primary', selectMode);
    if (!selectMode) {
      picked = Object.create(null);
      Array.prototype.forEach.call($('#adBody').querySelectorAll('.ad-pick'), function (box) {
        box.checked = false;
        var tr = box.closest('tr');
        if (tr) tr.classList.remove('is-picked');
      });
    }
    syncBatch();
  });
  $('#adBatchArchive').addEventListener('click', function () { batchAction('archive'); });
  $('#adBatchUnarchive').addEventListener('click', function () { batchAction('unarchive'); });

  /* ---------------- 批量删除 ----------------
     与归档分开做：删除不可恢复，走独立的弹窗 + 输入 DELETE 确认。 */
  $('#adBatchDelete').addEventListener('click', function () {
    var ids = Object.keys(picked).map(Number);
    if (!ids.length) return;
    if (ids.length > 100) {
      YY.toast('批量删除单次最多 100 部，当前选了 ' + ids.length + ' 部，请分批操作', 'err');
      return;
    }

    // 列出前 5 部让操作者确认选对了，超出部分用「等 N 部」概括
    var names = ids.slice(0, 5).map(function (id) {
      var item = comics.list.filter(function (x) { return x.id === id; })[0];
      return item ? '#' + id + '《' + item.title + '》' : '#' + id;
    });
    $('#adBatchDelInfo').innerHTML = '即将删除 <b>' + ids.length + '</b> 部：'
      + esc(names.join('、')) + (ids.length > 5 ? ' 等' : '');
    $('#adBatchDelInput').value = '';
    $('#adBatchDelDo').disabled = true;
    $('#adBatchDelDlg').showModal();
  });

  $('#adBatchDelInput').addEventListener('input', function () {
    $('#adBatchDelDo').disabled = this.value.trim() !== 'DELETE';
  });

  $('#adBatchDelDo').addEventListener('click', function () {
    var ids = Object.keys(picked).map(Number);
    if (!ids.length) return;
    var btn = this;
    btn.disabled = true;
    btn.textContent = '删除中…';

    api('/api/admin/comics/batch', {
      method: 'POST',
      body: { ids: ids, action: 'delete', confirm: 'DELETE' }
    }).then(function (d) {
      $('#adBatchDelDlg').close();
      YY.toast('已删除 ' + (d.removed || 0) + ' 部作品'
        + (d.favorites ? '，连带清理 ' + d.favorites + ' 条用户收藏' : '，没有用户收藏受影响'), 'ok');
      ids.forEach(function (id) { delete picked[id]; });
      loadComics();
    }).catch(function (e) {
      if (!deny(e)) YY.toast('批量删除失败：' + e.message, 'err');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '确认删除';
    });
  });
  // 手机端「筛选」开关：桌面端这个按钮是隐藏的，点不到也不影响
  var filterBtn = $('#adFilterToggle');
  if (filterBtn) {
    filterBtn.addEventListener('click', function () {
      var open = this.closest('.ad-bar').classList.toggle('is-open');
      this.classList.toggle('primary', open);
      this.textContent = open ? '收起' : '筛选';
    });
  }

  $('#adPrev').addEventListener('click', function () {
    if (comics.page > 1) { comics.page -= 1; loadComics(); }
  });
  $('#adNext').addEventListener('click', function () {
    comics.page += 1; loadComics();
  });

  $('#usSearch').addEventListener('click', function () {
    users.q = $('#usQ').value.trim();
    users.in = $('#usIn').value;
    users.page = 1;
    loadUsers();
  });
  $('#usOrderBtn').addEventListener('click', function () {
    users.order = users.order === 'asc' ? 'desc' : 'asc';
    paintUsOrderBtn();
    users.page = 1;
    loadUsers();
  });
  function paintUsOrderBtn() {
    var btn = $('#usOrderBtn');
    btn.classList.toggle('asc', users.order === 'asc');
    btn.classList.toggle('desc', users.order === 'desc');
    $('#usOrderLabel').textContent = users.order === 'asc' ? '正序' : '倒序';
  }
  $('#usReset').addEventListener('click', function () {
    $('#usQ').value = '';
    $('#usIn').value = 'username';
    users.q = ''; users.in = 'username'; users.order = 'asc'; users.page = 1;
    paintUsOrderBtn();
    loadUsers();
  });
  $('#usQ').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); $('#usSearch').click(); }
  });
  $('#usPrev').addEventListener('click', function () {
    if (users.page > 1) { users.page -= 1; loadUsers(); }
  });
  $('#usNext').addEventListener('click', function () {
    users.page += 1; loadUsers();
  });

  $('#adImport').addEventListener('click', startImport);

  $('#adAutoBtn').addEventListener('click', toggleAutoUpdate);
  $('#adRunInc').addEventListener('click', function () { startUpdate('incremental'); });
  $('#adRunFull').addEventListener('click', function () { startUpdate('full'); });

  $('#adRebuild').addEventListener('click', function () {
    var btn = this;
    btn.disabled = true;
    api('/api/admin/rebuild', { method: 'POST' }).then(function () {
      YY.toast('已触发重建，约 1 秒后完成', 'ok');
    }).catch(function (e) {
      if (!deny(e)) YY.toast('触发失败：' + e.message, 'err');
    }).then(function () {
      setTimeout(function () { btn.disabled = false; }, 2500);
    });
  });

  $('#usNew').addEventListener('click', function () { openUserDlg('new', null); });
  $('#usSave').addEventListener('click', saveUser);
  $('#usDelDo').addEventListener('click', doUserDel);
  $('#usDelInput').addEventListener('input', function () {
    $('#usDelDo').disabled = !userDeleting || this.value.trim() !== userDeleting.username;
  });

  $('#adLogout').addEventListener('click', function () {
    YY.user.logout().then(function () { location.replace('Login.html'); });
  });

  $('#logSelect').addEventListener('change', function () {
    loadLogContent(this.value);
  });

  // 「返回网站」：回到进入后台前的那个页面。
  // 从「我的追漫」过来的就回追漫，从首页过来的就回首页；
  // referrer 被浏览器剥掉（隐私模式 / noreferrer）时兜底回「我的追漫」。
  try {
    var ref = document.referrer || '';
    if (ref && ref.indexOf(location.host) > -1 && !/admin\.html/.test(ref)) {
      sessionStorage.setItem('yy-admin-back', ref);
    }
  } catch (e) { /* 隐私模式下 sessionStorage 可能不可用，忽略 */ }

  var backLink = $('#adBack');
  if (backLink) {
    backLink.addEventListener('click', function (e) {
      var back = null;
      try { back = sessionStorage.getItem('yy-admin-back'); } catch (err) { /* 忽略 */ }
      if (back) {
        e.preventDefault();
        location.href = back;
      }
    });
  }
  // 标签页切到后台就停掉轮询，切回来接着跑（并立刻补一次最新读数）
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopSystemPoll();
    } else if (tab === 'system') {
      startSystemPoll();
      loadSystem();
    }
  });

  /* ------------------------------ 启动 ------------------------------ */
  // 初始排序按钮文字与高亮（作品默认倒序、用户默认正序）
  paintOrderBtn();
  paintUsOrderBtn();

  api('/api/admin/me').then(function (d) {
    me.id = d.user.id;
    me.username = d.user.username;
    $('#adWho').textContent = '管理员：' + d.user.username;
    var wanted = (location.hash || '').replace('#', '');
    switchTab(TABS[wanted] ? wanted : 'overview', true);
  }).catch(function (e) {
    if (!deny(e)) {
      $('#adWho').textContent = '校验失败：' + e.message;
      YY.toast(e.message, 'err');
    }
  });
})();
