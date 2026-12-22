/* ==========================================================================
 * pages/account.js · 账号辅助页
 * --------------------------------------------------------------------------
 * 1) verify-email.html ：读取 ?token= 调 /api/email/verify 完成邮箱验证
 * 2) reset.html        ：无 token 显示「申请重置」，带 token 显示「设置新密码」
 * 依赖：YY（core.js）；暴露 YY.pages.accountVerify / YY.pages.accountReset
 * ========================================================================== */
(function (YY) {
  'use strict';

  function post(path, body) {
    return fetch(YY.api + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var err = new Error(data.message || ('请求失败（HTTP ' + res.status + '）'));
        err.status = res.status;
        err.code = data.code;
        throw err;
      });
    });
  }

  function setFieldErr(input, msg) {
    var field = input.closest('.form-field');
    var box = field && field.querySelector('.form-error');
    input.classList.toggle('is-error', !!msg);
    if (box) box.textContent = msg || '';
  }

  /* ------------------------------ 邮箱验证 ------------------------------ */
  function initVerify() {
    var msg = document.getElementById('verifyMsg');
    function show(text, cls) {
      if (!msg) return;
      msg.textContent = text;
      msg.className = 'simple-msg' + (cls ? ' ' + cls : '');
    }

    var token = YY.param('token');
    if (!token) { show('缺少验证令牌，请从邮件里的链接打开。', 'is-err'); return; }

    show('正在验证邮箱，请稍候…');
    post('/api/email/verify', { token: token })
      .then(function (d) {
        show((d && d.message) || '邮箱验证成功', 'is-ok');
        YY.toast('邮箱已验证', 'ok');
      })
      .catch(function (err) {
        show(err.message || '验证失败，请重新发送验证邮件', 'is-err');
      });
  }

  /* ------------------------------ 找回 / 重置密码 ------------------------------ */
  function initReset() {
    var forgotForm = document.getElementById('forgotForm');
    var resetForm = document.getElementById('resetForm');
    var token = YY.param('token');

    if (token) {
      /* 带 token：设置新密码 */
      resetForm.hidden = false;
      var p1 = document.getElementById('resetPassword');
      var p2 = document.getElementById('resetPassword2');
      var submit = document.getElementById('resetSubmit');

      resetForm.addEventListener('submit', function (e) {
        e.preventDefault();
        setFieldErr(p1, '');
        setFieldErr(p2, '');
        if (p1.value.length < 6 || p1.value.length > 64) {
          setFieldErr(p1, '新密码长度需为 6-64 位');
          return;
        }
        if (p1.value !== p2.value) {
          setFieldErr(p2, '两次输入的新密码不一致');
          return;
        }
        submit.disabled = true;
        submit.textContent = '提交中…';
        post('/api/password/reset', { token: token, password: p1.value })
          .then(function (d) {
            YY.toast(d.message || '密码已重置', 'ok');
            resetForm.innerHTML = '<h1>密码已重置</h1>'
              + '<p class="simple-desc">请使用新密码重新登录。为安全起见，其他设备上的登录状态需要重新登录。</p>'
              + '<a class="btn btn-dark btn-block" href="Login.html">去登录</a>';
          })
          .catch(function (err) {
            setFieldErr(p1, err.message || '重置失败');
            submit.disabled = false;
            submit.textContent = '重置密码';
          });
      });
      return;
    }

    /* 无 token：申请重置邮件 */
    forgotForm.hidden = false;
    var email = document.getElementById('forgotEmail');
    var fSubmit = document.getElementById('forgotSubmit');

    forgotForm.addEventListener('submit', function (e) {
      e.preventDefault();
      setFieldErr(email, '');
      var v = email.value.trim();
      if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(v)) {
        setFieldErr(email, '邮箱格式不正确');
        return;
      }
      fSubmit.disabled = true;
      fSubmit.textContent = '发送中…';
      post('/api/password/forgot', { email: v })
        .then(function (d) {
          YY.toast((d && d.message) || '如果该邮箱已注册，重置邮件已发送', 'ok');
          var note = forgotForm.querySelector('.simple-note');
          var tip = document.createElement('p');
          tip.className = 'simple-msg is-ok';
          tip.textContent = '请到邮箱查收重置链接（含垃圾邮件箱），30 分钟内有效。';
          forgotForm.insertBefore(tip, note);
          fSubmit.textContent = '重新发送';
          setTimeout(function () { fSubmit.disabled = false; }, 3000);
        })
        .catch(function (err) {
          setFieldErr(email, err.message || '发送失败，请稍后再试');
          fSubmit.disabled = false;
          fSubmit.textContent = '发送重置邮件';
        });
    });
  }

  YY.pages = YY.pages || {};
  YY.pages.accountVerify = { init: initVerify };
  YY.pages.accountReset = { init: initReset };
})(window.YY);
