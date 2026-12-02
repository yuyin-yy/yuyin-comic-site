/* ==========================================================================
 * pages/profile.js · 个人资料编辑
 * --------------------------------------------------------------------------
 * 只做三件事：读资料填表、校验、提交保存。
 * 头像与邮箱目前是「界面可见、能力未开放」：按钮与输入框都是禁用态，
 * 后端 /api/profile/email 也直接返回 403，避免前端看起来能用、点了才报错。
 *
 * 依赖：YY、YY.user
 * 暴露：YY.pages.profile.init()
 * ========================================================================== */
(function (YY) {
  'use strict';

  var $ = YY.$;
  var USERNAME_RE = /^[\w\u4e00-\u9fa5]{2,20}$/;

  /** 带 token 的请求；失败时把服务端 message 包成 Error 抛出 */
  function api(path, opts) {
    opts = opts || {};
    var headers = { Authorization: 'Bearer ' + YY.user.token() };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(YY.api + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var err = new Error(data.message || ('请求失败（HTTP ' + res.status + '）'));
        err.status = res.status;
        throw err;
      });
    });
  }

  function init() {
    if (!YY.user.token()) {
      YY.toast('请先登录', 'err');
      setTimeout(function () {
        location.href = 'Login.html?next=profile.html';
      }, 600);
      return;
    }

    var form = $('#pfForm');
    var elBio = $('#pfBio');
    var elUser = $('#pfUsername');
    var elMail = $('#pfEmail');
    var elAvatar = $('#pfAvatar');
    var btnSave = $('#pfSave');

    // 最近一次从服务端确认过的资料，用于判断「到底改了什么」
    var saved = null;

    function fill(u) {
      saved = u;
      elBio.value = u.bio || '';
      elUser.value = u.username || '';
      elMail.value = u.email || '（未绑定）';
      if (u.avatar) elAvatar.src = u.avatar;
    }

    function clearErrors() {
      YY.$$('.form-error', form).forEach(function (n) { n.textContent = ''; });
    }

    function setErr(sel, msg) {
      var box = $(sel, form);
      if (box) box.textContent = msg;
    }

    // ① 先用本地缓存填一遍，避免白屏
    var cached = YY.user.profile();
    if (cached) fill(cached);

    // ② 再向服务端要一次最新的（可能是别的设备改过）
    api('/api/me').then(function (d) {
      if (d.success && d.user) {
        YY.user.saveProfile(d.user);
        fill(d.user);
      }
    }).catch(function (err) {
      if (err.status === 401 || err.status === 403) {
        YY.user.clear();
        YY.toast('登录已失效，请重新登录', 'err');
        setTimeout(function () { location.href = 'Login.html?next=profile.html'; }, 800);
      }
    });

    // ③ 用户名失焦就查一次重名，不用等到点保存才被打回
    elUser.addEventListener('blur', function () {
      var v = elUser.value.trim();
      if (!v || (saved && v === saved.username)) { setErr('#pfUsername', ''); return; }
      if (!USERNAME_RE.test(v)) {
        setErr('#pfUsername', '用户名需为 2-20 位中文、字母、数字或下划线');
        return;
      }
      fetch(YY.api + '/api/check-username?username=' + encodeURIComponent(v))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (elUser.value.trim() !== v) return;
          setErr('#pfUsername', d.available === false ? (d.message || '该用户名已被使用') : '');
        })
        .catch(function () { /* 网络问题不打扰输入 */ });
    });

    elUser.addEventListener('input', function () { setErr('#pfUsername', ''); });

    // ④ 提交
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearErrors();

      var bio = elBio.value.trim();
      var username = elUser.value.trim();

      if (bio.length > 160) { setErr('#pfBio', '简介最多 160 个字'); return; }
      if (!USERNAME_RE.test(username)) {
        setErr('#pfUsername', '用户名需为 2-20 位中文、字母、数字或下划线');
        return;
      }

      // 只提交真正改动过的字段，避免把未变的值也写一遍
      var payload = {};
      if (!saved || bio !== (saved.bio || '')) payload.bio = bio;
      if (!saved || username !== saved.username) payload.username = username;

      if (!Object.keys(payload).length) {
        YY.toast('没有需要保存的修改');
        return;
      }

      btnSave.disabled = true;
      btnSave.textContent = '保存中…';

      api('/api/profile', { method: 'POST', body: payload }).then(function (d) {
        if (d.user) {
          YY.user.saveProfile(d.user);
          fill(d.user);
        }
        // 改了用户名：服务端会重签 token，必须换掉旧的，否则导航栏还显示旧名
        if (d.token) YY.user.save(d.token);

        YY.toast(payload.username ? '已保存，下次请用新用户名登录' : '资料已保存', 'ok');

        setTimeout(function () {
          location.href = 'my.html';
        }, 900);
      }).catch(function (err) {
        if (err.status === 409) {
          setErr('#pfUsername', err.message);
        } else if (err.status === 401 || err.status === 403) {
          YY.toast('登录已失效，请重新登录', 'err');
        } else {
          YY.toast('保存失败：' + err.message, 'err');
        }
      }).then(function () {
        btnSave.disabled = false;
        btnSave.textContent = '保存修改';
      });
    });

    /* ------------------------- 修改密码 ------------------------- */
    var pwdForm = $('#pfPwdForm');
    if (pwdForm) {
      var elOldP = $('#pfOldPwd');
      var elNewP = $('#pfNewPwd');
      var elNewP2 = $('#pfNewPwd2');
      var btnPwd = $('#pfPwdSave');

      // 输入即清错，避免改一个字段还留着上一个字段的红字
      [elOldP, elNewP, elNewP2].forEach(function (el) {
        el.addEventListener('input', function () { setErr('#' + el.id, ''); });
      });

      pwdForm.addEventListener('submit', function (e) {
        e.preventDefault();
        clearErrors();

        var oldP = elOldP.value;
        var newP = elNewP.value;
        var newP2 = elNewP2.value;

        if (!oldP) { setErr('#pfOldPwd', '请输入当前密码'); return; }
        if (newP.length < 6 || newP.length > 64) {
          setErr('#pfNewPwd', '新密码需为 6-64 位'); return;
        }
        if (newP !== newP2) { setErr('#pfNewPwd2', '两次输入的新密码不一致'); return; }
        if (oldP === newP) { setErr('#pfNewPwd', '新密码不能与当前密码相同'); return; }

        btnPwd.disabled = true;
        btnPwd.textContent = '提交中…';

        api('/api/profile/password', {
          method: 'POST',
          body: { oldPassword: oldP, newPassword: newP }
        }).then(function () {
          // 密码变了，本地 token 没有意义了：直接清掉要求重新登录
          YY.toast('密码已修改，请重新登录', 'ok');
          YY.user.clear();
          setTimeout(function () { location.href = 'Login.html'; }, 1200);
        }).catch(function (err) {
          var msg = err.message || '修改失败';
          if (/当前密码/.test(msg)) setErr('#pfOldPwd', msg);
          else if (/新密码/.test(msg)) setErr('#pfNewPwd', msg);
          else YY.toast('修改失败：' + msg, 'err');

          btnPwd.disabled = false;
          btnPwd.textContent = '修改密码';
        });
      });
    }
  }

  YY.pages = YY.pages || {};
  YY.pages.profile = { init: init };
})(window.YY);
