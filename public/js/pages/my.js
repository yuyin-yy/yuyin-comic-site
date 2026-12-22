/* ==========================================================================
 * pages/my.js · 我的追漫
 * --------------------------------------------------------------------------
 * 追漫清单存在浏览器本地（localStorage），按加入顺序展示；
 * 登录后显示用户名与默认头像（imgs/offen/blblfmj.webp），并可退出登录。
 * 空状态给出引导，底部补一组「你可能还想看」。
 *
 * 依赖：YY、YY.card
 * 暴露：YY.pages.my.init()
 * ========================================================================== */
(function (YY) {
  'use strict';

  var $ = YY.$, esc = YY.esc;

  // 登录后的默认头像，换图只改这一处
  var DEFAULT_AVATAR = 'imgs/offen/blblfmj.webp';

  function init() {
    /* ------------------------- 顶部账号区 ------------------------- */
    // 登录名用于 @ 展示，昵称用于标题；资料缓存在本地，登录或改资料时写入
    var loggedIn = YY.user.isLogged();
    var profile = YY.user.profile();
    var displayName = YY.user.displayName();
    var loginName = YY.user.loginName();
    var avatar = $('#myAvatar');
    if (avatar) {
      if (loggedIn) {
        avatar.innerHTML = '<img src="' + esc(YY.user.avatar()) + '" alt="' + esc(displayName) + ' 的头像">';
      } else {
        avatar.className = 'my-avatar is-guest';
        avatar.innerHTML = YY.icons.user;
      }
    }

    if (loggedIn) {
      // 标题显示昵称（没有昵称时 displayName 已回落到登录名）
      var titleEl = $('#myTitle');
      if (titleEl) titleEl.textContent = displayName || '我的追漫';

      // 副标题保留 #myCount 节点，后面统计收藏数还要写它。
      // 不再挂 @用户名：标题本身就是用户名，重复一次没有信息量。
      var subEl = $('#mySub');
      if (subEl) {
        subEl.innerHTML = '共 <b id="myCount">0</b> 部作品';
      }

      // 简介：有才显示，空就不留一行空白
      if (profile && profile.bio) {
        var bioEl = $('#myBio');
        if (bioEl) { bioEl.textContent = profile.bio; bioEl.hidden = false; }
      }

      // 编辑资料入口
      var editBtn = $('#myEditBtn');
      if (editBtn) editBtn.hidden = false;

      var loginBtn = $('#myLoginBtn');
      var logout = document.createElement('button');
      logout.className = 'btn btn-ghost btn-sm';
      logout.type = 'button';
      logout.id = 'logoutBtn';
      logout.textContent = '退出登录';
      loginBtn.parentNode.replaceChild(logout, loginBtn);
      logout.addEventListener('click', function () {
        logout.disabled = true;
        YY.user.logout().then(function () {
          YY.toast('已退出登录', 'ok');
          setTimeout(function () { location.href = 'index.html'; }, 500);
        });
      });

      // 只有管理员才显示「数据管理」入口（真正的权限在服务器 /api/admin/*）
      fetch((YY.api || '') + '/api/me', { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d || !d.user || !d.user.admin) return;
        var link = document.createElement('a');
        link.className = 'btn btn-ghost btn-sm';
        link.href = 'admin.html';
        link.textContent = '数据管理';
        logout.parentNode.insertBefore(link, logout);
      }).catch(function () { /* 拿不到就当普通用户，静默 */ });
    }

    /* ------------------------- 列表渲染 ------------------------- */
    var grid = $('#myGrid');
    var empty = $('#myEmpty');

    function paint() {
      var ids = YY.favs.list();
      var items = ids.map(function (id) { return YY.byId(id); }).filter(Boolean);
      $('#myCount').textContent = items.length;

      if (!items.length) {
        grid.innerHTML = '';
        empty.style.display = 'block';
        return;
      }
      empty.style.display = 'none';
      // trim:false —— 关掉 card.grid 默认的「截齐末行」：
      // 它为了不让末行只挂一两张，会把零头直接砍掉（8 部 5 列 → 只剩 5 部）。
      // 首页推荐那样做是美化，但这里是用户自己的收藏，一部都不能少。
      YY.card.grid(grid, items, { trim: false });
    }

    paint();
    // 卡片上的爱心被点击时，这里会收到通知并实时刷新
    document.addEventListener('yy:favs', paint);
    // 列数变化后重画，让末行零头跟着重算
    YY.card.watchCols(paint);

    /* ------------------------- 清空 ------------------------- */
    $('#clearFavs').addEventListener('click', function () {
      if (!YY.favs.list().length) {
        YY.toast('清单已经是空的');
        return;
      }
      if (!confirm('确定清空全部追漫记录吗？')) return;
      YY.favs.save([]);
      YY.toast('已清空追漫记录', 'ok');
    });

    /* ------------------------- 推荐补充 ------------------------- */
    var suggest = YY.data.filter(function (x) { return !YY.favs.has(x.id); }).slice(0, 10);
    var suggestHost = $('#mySuggest');
    var paintSuggest = function () { YY.card.grid(suggestHost, suggest); };
    paintSuggest();
    YY.card.watchCols(paintSuggest);
  }

  YY.pages = YY.pages || {};
  YY.pages.my = { init: init };
})(window.YY);
