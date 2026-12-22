/* ==========================================================================
 * pages/auth.js · 登录 / 注册
 * --------------------------------------------------------------------------
 * · Tab 切换登录与注册
 * · 前端校验（必填、密码长度、两次不一致），错误就近显示在字段下方
 * · 请求后端 /api/login、/api/register，失败时把服务端 message 原样展示
 * · 登录成功后写入 token 并跳转「我的追漫」
 * · 左侧唱片：点击或回车暂停/继续旋转
 *
 * 依赖：YY（core.js）
 * 暴露：YY.pages.auth.init()
 * ========================================================================== */
(function (YY) {
  'use strict';

  var $ = YY.$, $$ = YY.$$;

  /** 统一 POST，兼容「返回 JSON」与「返回纯文本」两种后端写法 */
  function post(path, body) {
    return fetch(YY.api + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.text().then(function (txt) {
        var data;
        try { data = JSON.parse(txt); } catch (e) { data = { message: txt }; }
        if (!res.ok) {
          var err = new Error(data.message || '请求失败');
          // 保留服务端的错误码，登录页据此把提示放到对应字段
          err.code = data.code;
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function init() {
    /* ------------------------- 登录 / 注册切换 ------------------------- */
    var tabs = $$('#authTabs button');
    var panes = { login: $('#loginForm'), reg: $('#regForm') };

    tabs.forEach(function (t) {
      t.addEventListener('click', function () {
        var key = t.getAttribute('data-tab');
        tabs.forEach(function (o) { o.setAttribute('aria-selected', String(o === t)); });
        Object.keys(panes).forEach(function (k) { panes[k].hidden = k !== key; });
        $('#authTitle').textContent = key === 'login' ? '欢迎回来' : '创建账号';
        $('#authSub').textContent = key === 'login'
          ? '登录后可同步你的追漫清单'
          : '注册后即可收藏喜欢的作品';
      });
    });

    /* ------------------------- 显示/隐藏密码 ------------------------- */
    $$('.pw-toggle').forEach(function (b) {
      b.addEventListener('click', function () {
        var input = b.parentNode.querySelector('input');
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        b.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      });
    });

    /* ------------------------- 唱片暂停 ------------------------- */
    var disc = $('#disc');
    if (disc) {
      var toggleDisc = function () { disc.classList.toggle('paused'); };
      disc.addEventListener('click', toggleDisc);
      disc.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleDisc(); }
      });
    }

    /* ------------------------- 校验工具 ------------------------- */
    /** 写入/清除某个字段的错误提示，返回是否通过 */
    function setErr(inputId, msg) {
      var input = $(inputId);
      var box = input.closest('.form-field').querySelector('.form-error');
      input.classList.toggle('is-error', !!msg);
      box.textContent = msg || '';
      return !msg;
    }

    /**
     * 输入框失焦时查一次服务端：格式先在前端挡，格式没问题再问「有没有被占用」。
     * 这样用户不用等填完整张表才被打回，注册失败的原因也直接落在对应输入框下方。
     */
    function bindRemoteCheck(inputSel, url, param, formatTest, formatMsg) {
      var el = $(inputSel);
      if (!el) return;
      var timer = null;

      function check() {
        var v = el.value.trim();
        if (!v) { setErr(inputSel, ''); return; }
        if (formatTest && !formatTest.test(v)) { setErr(inputSel, formatMsg); return; }

        fetch(YY.api + url + '?' + param + '=' + encodeURIComponent(v))
          .then(function (r) { return r.json(); })
          .then(function (d) {
            // 只有还停在同一个值上才写提示，避免快速输入时旧结果覆盖新内容
            if (el.value.trim() !== v) return;
            setErr(inputSel, d.available === false ? (d.message || '已被占用') : '');
          })
          .catch(function () { /* 网络问题不打扰输入 */ });
      }

      el.addEventListener('blur', check);
      // 输入过程中先清掉上一次的报错，别让用户边改边看到红字
      el.addEventListener('input', function () {
        setErr(inputSel, '');
        clearTimeout(timer);
      });
    }

    bindRemoteCheck('#regUsername', '/api/check-username', 'username',
      /^[\w\u4e00-\u9fa5]{2,20}$/, '用户名需为 2-20 位中文、字母、数字或下划线');
    bindRemoteCheck('#regEmail', '/api/check-email', 'email',
      /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/, '邮箱格式不正确');

    function friendly(err) {
      return err.message === 'Failed to fetch'
        ? '无法连接后端服务，请先启动 node server.js'
        : err.message;
    }

    /* ------------------------- 图形验证码 ------------------------- */
    var captchaId = '';

    function loadCaptcha() {
      var img = $('#captchaImg');
      var btn = $('#captchaRefresh');
      if (!img || !btn) return Promise.resolve();
      btn.classList.remove('is-error');
      img.style.opacity = '0.4';
      return fetch(YY.api + '/api/captcha', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.id || !d.image) throw new Error('bad captcha');
          captchaId = d.id;
          img.src = d.image;
          img.style.opacity = '1';
          $('#loginCaptcha').value = '';
        })
        .catch(function () {
          img.style.opacity = '1';
          setErr('#loginCaptcha', '验证码加载失败，点图片重试');
        });
    }

    var captchaBtn = $('#captchaRefresh');
    if (captchaBtn) {
      captchaBtn.addEventListener('click', function () {
        setErr('#loginCaptcha', '');
        loadCaptcha();
      });
      loadCaptcha();
    }

    /* ------------------------- 登录 ------------------------- */
    $('#loginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var u = $('#loginUsername').value.trim();
      var p = $('#loginPassword').value;
      var c = $('#loginCaptcha') ? $('#loginCaptcha').value.trim() : '';

      setErr('#loginUsername', '');
      setErr('#loginPassword', '');
      setErr('#loginCaptcha', '');
      var ok = true;
      if (!u) { setErr('#loginUsername', '请输入用户名'); ok = false; }
      if (p.length < 6) { setErr('#loginPassword', '密码至少 6 位'); ok = false; }
      if (!c) { setErr('#loginCaptcha', '请输入验证码'); ok = false; }
      else if (c.length !== 4) { setErr('#loginCaptcha', '验证码是 4 位字符'); ok = false; }
      if (!ok) return;

      var btn = $('#loginSubmit');
      btn.disabled = true;
      btn.textContent = '登录中…';

      post('/api/login', { username: u, password: p, captchaId: captchaId, captchaCode: c })
        .then(function (data) {
          if (!data || data.success === false || !data.user) {
            throw new Error((data && data.message) || '登录失败');
          }
          // 会话 Cookie 由服务端 Set-Cookie 写入（HttpOnly，脚本读不到）；
          // 这里只记录「已登录」标记并缓存资料，供导航栏与追漫页渲染
          YY.user.save(data.user);
          // 先把本地匿名清单并入账号（内部已兜底，失败也不挡登录）
          YY.favs.onLogin().then(function () {
            YY.toast('登录成功，正在跳转', 'ok');
            // 从管理后台跳来的会带 ?next=admin.html，登录后回原处
            var next = YY.param('next');
            var target = next === 'admin.html' ? 'admin.html' : 'my.html';
            setTimeout(function () { location.href = target; }, 400);
          });
        })
        .catch(function (err) {
          // 服务端会区分「账户不存在 / 密码错误 / 验证码错误」，提示放到对应字段
          if (err.code === 'USER_NOT_FOUND') {
            setErr('#loginUsername', err.message);
          } else if (err.code === 'WRONG_PASSWORD') {
            setErr('#loginPassword', err.message);
          } else if (err.code === 'CAPTCHA_INVALID') {
            setErr('#loginCaptcha', err.message);
            $('#captchaRefresh').classList.add('is-error');
          } else if (err.code === 'LOGIN_LOCKED') {
            setErr('#loginPassword', err.message);
          } else {
            setErr('#loginPassword', friendly(err));
          }
          // 验证码一次性使用，无论成败都换一张
          loadCaptcha();
          btn.disabled = false;
          btn.textContent = '登录';
        });
    });

    /* ------------------------- 注册 ------------------------- */
    $('#regForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var u = $('#regUsername').value.trim();
      var mail = $('#regEmail').value.trim();
      var p = $('#regPassword').value;
      var p2 = $('#regPassword2').value;

      setErr('#regUsername', '');
      setErr('#regEmail', '');
      setErr('#regPassword', '');
      setErr('#regPassword2', '');
      var ok = true;
      if (!u) { setErr('#regUsername', '请输入用户名'); ok = false; }
      else if (!/^[\w\u4e00-\u9fa5]{2,20}$/.test(u)) {
        setErr('#regUsername', '用户名需为 2-20 位中文、字母、数字或下划线'); ok = false;
      }
      // 前端先挡一层明显不合法的写法，真正判定仍以服务端为准
      if (!mail) { setErr('#regEmail', '请输入邮箱'); ok = false; }
      else if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(mail)) {
        setErr('#regEmail', '邮箱格式不正确'); ok = false;
      }
      if (p.length < 6) { setErr('#regPassword', '密码至少 6 位'); ok = false; }
      if (p !== p2) { setErr('#regPassword2', '两次输入的密码不一致'); ok = false; }
      var agree = $('#regAgree');
      if (agree && !agree.checked) {
        setErr('#regEmail', '请先阅读并勾选同意《用户协议》和《隐私政策》');
        ok = false;
      }
      if (!ok) return;

      var btn = $('#regSubmit');
      btn.disabled = true;
      btn.textContent = '提交中…';

      post('/api/register', { username: u, email: mail, password: p })
        .then(function () {
          YY.toast('注册成功，请用邮箱或用户名登录', 'ok');
          tabs[0].click();
          // 邮箱是唯一标识，用它登录更稳妥，直接填进登录框
          $('#loginUsername').value = mail;
          btn.disabled = false;
          btn.textContent = '注册';
        })
        .catch(function (err) {
          // 服务端会明确说是「用户名」还是「邮箱」重复，落到对应输入框下方
          var msg = friendly(err);
          if (/邮箱/.test(msg)) setErr('#regEmail', msg);
          else setErr('#regUsername', msg);
          btn.disabled = false;
          btn.textContent = '注册';
        });
    });

    /* ------------------------- 已登录提示 ------------------------- */
    if (YY.user.isLogged() && YY.user.name()) {
      $('#authNote').innerHTML = '当前已登录为 <b>' + YY.esc(YY.user.name()) + '</b>，' +
        '<a href="my.html" style="color:var(--accent)">进入我的追漫</a>';
    }
  }

  YY.pages = YY.pages || {};
  YY.pages.auth = { init: init };
})(window.YY);
