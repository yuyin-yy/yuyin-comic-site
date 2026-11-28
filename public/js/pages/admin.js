/* ==========================================================================
 * admin.js · 数据管理后台
 * --------------------------------------------------------------------------
 * 安全前提：后端 /api/admin/* 全部要求「已登录 + 用户名在 ADMIN_USERS 里」，
 *          前端的跳转与禁用只是体验，真正的权限判断在服务器。
 * 数据来源：直接读写 MySQL 的 comics 表（接口 /api/comics 读的就是它）
 * ========================================================================== */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  /* ------------------------------ 登录检查 ------------------------------ */
  if (!YY.user.token()) {
    location.replace('Login.html?next=admin.html');
    return;
  }

  var state = { page: 1, size: 20, q: '', status: '', total: 0, list: [] };
  var editing = null;
  var deleting = null;
  var polling = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Authorization': 'Bearer ' + YY.user.token() };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(YY.api + path, {
      method: opts.method || 'GET',
      headers: headers,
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
      YY.toast('登录已失效，请重新登录');
      setTimeout(function () { location.replace('Login.html?next=admin.html'); }, 800);
      return true;
    }
    if (err.status === 403) {
      $('#adWho').textContent = '当前账号没有管理权限';
      YY.toast(err.message);
      return true;
    }
    return false;
  }

  /* ------------------------------ 统计 ------------------------------ */
  function loadStats() {
    return api('/api/admin/stats').then(function (d) {
      var s = d.stats || {};
      $('#stTotal').textContent = s.total == null ? '—' : s.total;
      $('#stSerial').textContent = s.serial == null ? '—' : s.serial;
      $('#stDone').textContent = s.done == null ? '—' : s.done;
      $('#stUpdated').textContent = s.last_updated || '—';
    }).catch(function (e) { deny(e); });
  }

  /* ------------------------------ 列表 ------------------------------ */
  function loadList() {
    var qs = '?page=' + state.page + '&page_size=' + state.size
      + (state.q ? '&q=' + encodeURIComponent(state.q) : '')
      + (state.status ? '&status=' + encodeURIComponent(state.status) : '');
    $('#adBody').innerHTML = '<tr><td colspan="8" class="ad-empty">加载中…</td></tr>';

    return api('/api/admin/comics' + qs).then(function (d) {
      state.list = d.list || [];
      state.total = d.total || 0;
      renderRows();
      renderPager(d);
    }).catch(function (e) {
      if (!deny(e)) $('#adBody').innerHTML = '<tr><td colspan="8" class="ad-empty">' + esc(e.message) + '</td></tr>';
    });
  }

  function renderRows() {
    if (!state.list.length) {
      $('#adBody').innerHTML = '<tr><td colspan="8" class="ad-empty">没有匹配的作品</td></tr>';
      return;
    }
    $('#adBody').innerHTML = state.list.map(function (x) {
      var pill = x.status === '已完结' ? 'pill done' : 'pill live';
      return '<tr>'
        + '<td class="num">' + x.id + '</td>'
        + '<td class="t-title"><b>' + esc(x.title) + '</b></td>'
        + '<td class="t-chapter">' + esc(x.chapter || '—') + '</td>'
        + '<td><span class="' + pill + '">' + esc(x.status || '—') + '</span></td>'
        + '<td class="num">' + (x.heat == null ? '—' : Number(x.heat).toLocaleString()) + '</td>'
        + '<td class="num">' + (Number(x.rating) > 0 ? Number(x.rating).toFixed(1) : '—') + '</td>'
        + '<td class="num">' + esc(x.updated || '—') + '</td>'
        + '<td class="t-act">'
        + '<button type="button" class="linkbtn" data-act="edit" data-id="' + x.id + '">编辑</button>'
        + '<button type="button" class="linkbtn danger" data-act="del" data-id="' + x.id + '">删除</button>'
        + '</td>'
        + '</tr>';
    }).join('');
  }

  function renderPager(d) {
    var pages = Math.max(1, Math.ceil((d.total || 0) / state.size));
    $('#adPageInfo').textContent = '第 ' + d.page + ' / ' + pages + ' 页 · 共 ' + d.total + ' 部';
    $('#adPrev').disabled = d.page <= 1;
    $('#adNext').disabled = d.page >= pages;
  }

  /* ------------------------------ 编辑 ------------------------------ */
  function openEdit(id) {
    var item = state.list.filter(function (x) { return String(x.id) === String(id); })[0];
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
    if (!title) { YY.toast('标题不能为空'); return; }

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
      YY.toast('已保存，接口立即生效');
      return Promise.all([loadList(), loadStats()]);
    }).catch(function (e) {
      if (!deny(e)) YY.toast('保存失败：' + e.message);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存';
    });
  }

  /* ------------------------------ 删除 ------------------------------ */
  function openDelete(id) {
    var item = state.list.filter(function (x) { return String(x.id) === String(id); })[0];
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
      YY.toast('已删除 #' + deleting.id + '，同时清理收藏 ' + (d.favorites || 0) + ' 条');
      return Promise.all([loadList(), loadStats()]);
    }).catch(function (e) {
      if (!deny(e)) YY.toast('删除失败：' + e.message);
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
          YY.toast(status === 'success' ? ('导入完成：' + (t.output || '')) : ('导入失败：' + (t.error || '')));
          loadList();
          loadStats();
        }
      }).catch(function () {
        if (tries > 40) {
          clearInterval(polling);
          btn.disabled = false;
          btn.textContent = '触发导入数据';
          YY.toast('查询任务超时，稍后刷新看看');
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
        YY.toast('已提交，但没有拿到任务号');
        return;
      }
      YY.toast('已提交导入任务');
      pollTask(task.id, btn);
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = '触发导入数据';
      if (!deny(e)) YY.toast('触发失败：' + e.message);
    });
  }

  /* ------------------------------ 事件绑定 ------------------------------ */
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-act]');
    if (t) {
      var id = t.getAttribute('data-id');
      if (t.getAttribute('data-act') === 'edit') openEdit(id);
      else openDelete(id);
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
    state.q = $('#adQ').value.trim();
    state.status = $('#adStatus').value;
    state.page = 1;
    loadList();
  });
  $('#adQ').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); $('#adSearch').click(); }
  });
  $('#adReset').addEventListener('click', function () {
    $('#adQ').value = '';
    $('#adStatus').value = '';
    state.q = ''; state.status = ''; state.page = 1;
    loadList();
  });
  $('#adPrev').addEventListener('click', function () {
    if (state.page > 1) { state.page -= 1; loadList(); }
  });
  $('#adNext').addEventListener('click', function () {
    state.page += 1; loadList();
  });
  $('#adImport').addEventListener('click', startImport);

  $('#adLogout').addEventListener('click', function () {
    YY.user.clear();
    location.replace('Login.html');
  });

  /* ------------------------------ 启动 ------------------------------ */
  api('/api/admin/me').then(function (d) {
    $('#adWho').textContent = '管理员：' + d.user.username;
    $('#adMain').hidden = false;
    return Promise.all([loadStats(), loadList()]);
  }).catch(function (e) {
    if (!deny(e)) {
      $('#adWho').textContent = '校验失败：' + e.message;
      YY.toast(e.message);
    }
  });
})();
