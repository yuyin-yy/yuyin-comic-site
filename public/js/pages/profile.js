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

  /** 带会话 Cookie 的请求；失败时把服务端 message 包成 Error 抛出 */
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
        var err = new Error(data.message || ('请求失败（HTTP ' + res.status + '）'));
        err.status = res.status;
        throw err;
      });
    });
  }

  function init() {
    if (!YY.user.isLogged()) {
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
    var elAvatarBox = $('#pfAvatarBox');
    var elAvatarBtn = $('#pfAvatarBtn');
    var elAvatarFile = $('#pfAvatarFile');
    var elBirth = $('#pfBirthday');
    var birthField = $('#pfBirthField');
    var birthTrigger = $('#pfBirthTrigger');
    var birthPicker = $('#pfBirthPicker');
    var btnSave = $('#pfSave');

    // 最近一次从服务端确认过的资料，用于判断「到底改了什么」
    var saved = null;

    function fill(u) {
      saved = u;
      elBio.value = u.bio || '';
      elUser.value = u.username || '';
      elMail.value = u.email || '（未绑定）';
      if (elBirth) elBirth.value = u.birthday || '';
      if (u.avatar) elAvatar.src = u.avatar;
      paintEmailState(u);
    }

    /** 邮箱验证状态：已验证显示绿标；未验证且发信可用时显示「发送验证邮件」 */
    function paintEmailState(u) {
      var stateEl = $('#pfEmailState');
      var verifyBtn = $('#pfVerifyBtn');
      if (!stateEl) return;
      if (typeof u.emailVerified === 'undefined') {
        stateEl.textContent = '读取中…';
        if (verifyBtn) verifyBtn.hidden = true;
        var pendingHint = $('#pfMailHint');
        if (pendingHint) pendingHint.textContent = '';
        return;
      }
      if (u.emailVerified) {
        stateEl.innerHTML = '邮箱验证状态：<span class="pf-badge is-ok">已验证</span>';
        if (verifyBtn) verifyBtn.hidden = true;
      } else {
        stateEl.innerHTML = '邮箱验证状态：<span class="pf-badge">未验证</span>';
        if (verifyBtn) {
          verifyBtn.hidden = false;
          verifyBtn.disabled = false;
          verifyBtn.textContent = '发送验证邮件';
        }
      }
      var mailHint = $('#pfMailHint');
      if (mailHint) {
        mailHint.textContent = u.mailEnabled
          ? '验证邮件会发送到上方邮箱，24 小时内有效。'
          : '站长暂未配置邮件服务，验证与找回密码功能暂不可用。';
      }
    }

    /* 发送邮箱验证邮件 */
    var verifyBtn = $('#pfVerifyBtn');
    if (verifyBtn) {
      verifyBtn.addEventListener('click', function () {
        verifyBtn.disabled = true;
        verifyBtn.textContent = '发送中…';
        api('/api/email/send-verification', { method: 'POST' })
          .then(function (d) {
            YY.toast((d && d.message) || '验证邮件已发送，请查收邮箱', 'ok');
            verifyBtn.textContent = '已发送，可重发';
          })
          .catch(function (err) {
            YY.toast(err.message || '发送失败', 'err');
            verifyBtn.textContent = '发送验证邮件';
          })
          .then(function () { verifyBtn.disabled = false; });
      });
    }

    /* 注销账号：需要输入当前密码 + 二次确认 */
    var dangerForm = $('#pfDangerForm');
    if (dangerForm) {
      dangerForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var pwdInput = $('#pfDelPwd');
        var delBtn = $('#pfDelBtn');
        var pwd = pwdInput ? pwdInput.value : '';
        if (!pwd) { YY.toast('请输入当前密码', 'err'); return; }
        if (!window.confirm('注销后用户名、邮箱、头像与收藏会被永久删除且无法恢复，确定继续吗？')) return;
        delBtn.disabled = true;
        delBtn.textContent = '注销中…';
        api('/api/account/delete', { method: 'POST', body: { password: pwd } })
          .then(function () {
            YY.user.clear();
            YY.favs.onLogout();
            YY.toast('账号已注销', 'ok');
            setTimeout(function () { location.href = 'index.html'; }, 900);
          })
          .catch(function (err) {
            YY.toast(err.message || '注销失败', 'err');
            delBtn.disabled = false;
            delBtn.textContent = '确认注销账号';
          });
      });
    }

    function clearErrors() {
      YY.$$('.form-error', form).forEach(function (n) { n.textContent = ''; });
    }

    /** 把提示写到输入框所属 .form-field 里的 .form-error 上 */
    function setErr(sel, msg) {
      var input = $(sel, form);
      if (!input) return;
      var field = input.closest('.form-field');
      var box = field && field.querySelector('.form-error');
      if (box) box.textContent = msg;
      input.classList.toggle('is-error', !!msg);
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

    /* ------------------------- 生日滚轮 -------------------------
       三列都是「滚动 + 吸附」：鼠标滚轮、触屏滑动、键盘上下键都能选。
       列高与单项高在 CSS/JS 里必须一致（170 / 34，手机端 160 / 34），
       这里只认单项高，因为读数用的是 scrollTop / 34，与列高无关。 */
    var WHEEL_H = 34;
    var MIN_YEAR = 1900;
    var thisYear = new Date().getFullYear();
    var wheelTimer = null;

    function pad2(n) { return n < 10 ? '0' + n : '' + n; }
    function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }

    /** 往一列里填候选值，并滚到选中项 */
    function fillWheel(el, values, unit, selected) {
      el.innerHTML = values.map(function (v) {
        return '<div class="pf-wheel-item' + (v === selected ? ' is-on' : '') + '">'
          + v + unit + '</div>';
      }).join('');
      var idx = values.indexOf(selected);
      el.scrollTop = (idx < 0 ? 0 : idx) * WHEEL_H;
    }

    /** 当前停在第一项（下标从 0 算） */
    function wheelIndex(el) {
      var i = Math.round(el.scrollTop / WHEEL_H);
      return Math.max(0, Math.min(el.children.length - 1, i));
    }

    /** 当前停在哪一项的数值（文本形如「2026年」，parseInt 直接取数字） */
    function wheelValue(el) {
      var child = el.children[wheelIndex(el)];
      return child ? parseInt(child.textContent, 10) : NaN;
    }

    /** 高亮当前项 */
    function markWheel(el) {
      var idx = wheelIndex(el);
      Array.prototype.forEach.call(el.children, function (child, i) {
        child.classList.toggle('is-on', i === idx);
      });
    }

    /** 从输入框现值解析出年月日；空值给一个合理的起点 */
    function birthParts() {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((elBirth.value || '').trim());
      if (!m) return { year: 2000, month: 1, day: 1 };
      return { year: parseInt(m[1], 10), month: parseInt(m[2], 10), day: parseInt(m[3], 10) };
    }

    /** 年月变了就重建日列：2 月只有 28/29 天，不能留着 31 号 */
    function syncDays() {
      var y = wheelValue(birthWheels.year);
      var m = wheelValue(birthWheels.month);
      if (!y || !m) return;
      var maxD = daysInMonth(y, m);
      var cur = Math.min(wheelValue(birthWheels.day) || 1, maxD);

      if (birthWheels.day.children.length === maxD) {
        birthWheels.day.scrollTop = (cur - 1) * WHEEL_H;
        markWheel(birthWheels.day);
        return;
      }
      var days = [];
      for (var d = 1; d <= maxD; d += 1) days.push(d);
      fillWheel(birthWheels.day, days, '日', cur);
    }

    function openPicker() {
      var p = birthParts();
      var years = [];
      var months = [];
      var days = [];
      var i;
      for (i = MIN_YEAR; i <= thisYear; i += 1) years.push(i);
      for (i = 1; i <= 12; i += 1) months.push(i);
      var maxD = daysInMonth(p.year, p.month);
      for (i = 1; i <= maxD; i += 1) days.push(i);

      birthPicker.hidden = false;
      birthTrigger.setAttribute('aria-expanded', 'true');

      // 面板从 display:none 变可见后 scrollTop 才有意义，顺序不能颠倒
      fillWheel(birthWheels.year, years, '年', p.year);
      fillWheel(birthWheels.month, months, '月', p.month);
      fillWheel(birthWheels.day, days, '日', Math.min(p.day, maxD));

      // 面板比字段高，小屏上展开后底部按钮会落到视口外。
      // block:'nearest' 只滚最小距离：面板已在视口内时不动，否则刚好露出底部。
      setTimeout(function () {
        birthPicker.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }, 30);
    }

    function closePicker() {
      birthPicker.hidden = true;
      birthTrigger.setAttribute('aria-expanded', 'false');
    }

    function confirmBirth() {
      var y = wheelValue(birthWheels.year);
      var m = wheelValue(birthWheels.month);
      var d = Math.min(wheelValue(birthWheels.day), daysInMonth(y, m));
      elBirth.value = y + '-' + pad2(m) + '-' + pad2(d);
      setErr('#pfBirthday', '');
      closePicker();
    }

    var birthWheels = birthPicker ? {
      year: birthPicker.querySelector('[data-wheel="year"]'),
      month: birthPicker.querySelector('[data-wheel="month"]'),
      day: birthPicker.querySelector('[data-wheel="day"]')
    } : null;

    if (birthPicker && birthWheels) {
      birthTrigger.addEventListener('click', function () {
        if (birthPicker.hidden) openPicker(); else closePicker();
      });

      birthTrigger.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); birthTrigger.click(); }
        if (e.key === 'Escape') closePicker();
      });

      Object.keys(birthWheels).forEach(function (key) {
        var el = birthWheels[key];

        // scroll 事件在滚动过程中高频触发，这里只做高亮；
        // 日列重建要等滚动停下（去抖 90ms），否则会边滚边重建，手感很差。
        el.addEventListener('scroll', function () {
          markWheel(el);
          if (key === 'day') return;
          clearTimeout(wheelTimer);
          wheelTimer = setTimeout(syncDays, 90);
        }, { passive: true });

        el.addEventListener('keydown', function (e) {
          var step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          el.scrollTo({ top: (wheelIndex(el) + step) * WHEEL_H, behavior: 'smooth' });
        });
      });

      $('#pfBirthOk').addEventListener('click', confirmBirth);
      $('#pfBirthClear').addEventListener('click', function () {
        elBirth.value = '';
        setErr('#pfBirthday', '');
        closePicker();
      });

      // 点面板外面收起。点在字段内部（含输入框）不算外面。
      document.addEventListener('click', function (e) {
        if (birthPicker.hidden) return;
        if (birthField.contains(e.target)) return;
        closePicker();
      });
    }

    // ④ 提交
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearErrors();

      var bio = elBio.value.trim();
      var username = elUser.value.trim();

      if (bio.length > 50) { setErr('#pfBio', '简介最多 50 个字'); return; }
      if (!USERNAME_RE.test(username)) {
        setErr('#pfUsername', '用户名需为 2-20 位中文、字母、数字或下划线');
        return;
      }

      // 只提交真正改动过的字段，避免把未变的值也写一遍
      var payload = {};
      if (!saved || bio !== (saved.bio || '')) payload.bio = bio;
      if (!saved || username !== saved.username) payload.username = username;
      if (!saved || (elBirth.value || '') !== (saved.birthday || '')) {
        payload.birthday = elBirth.value || '';
      }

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
        // 改了用户名：服务端已通过 Set-Cookie 换发新会话，这里只需更新展示用的缓存

        YY.toast(payload.username ? '已保存，下次请用新用户名登录' : '资料已保存', 'ok');

        setTimeout(function () {
          location.href = 'my.html';
        }, 900);
      }).catch(function (err) {
        if (err.status === 409) {
          setErr('#pfUsername', err.message);
        } else if (err.status === 400 && /内容包含|简介不能包含/.test(err.message || '')) {
          // 简介审核没通过：把提示落到简介字段下，比只弹一个 toast 更清楚
          setErr('#pfBio', err.message);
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

    /* ------------------------- 换头像 -------------------------
       电脑：点按钮选本地文件，也可以把图片拖到头像上。
       手机：accept=image/* 会直接弹出「照片 / 拍照」，拿到的是同一份 File。
       服务端还会再验一次文件头和尺寸，前端的检查只是为了让提示更快。 */
    var AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
    var AVATAR_MAX = 2 * 1024 * 1024;

    function uploadAvatar(file) {
      if (!file) return;
      if (AVATAR_TYPES.indexOf(file.type) < 0) {
        YY.toast('只支持 JPG、PNG、WebP 图片', 'err');
        return;
      }
      if (file.size > AVATAR_MAX) {
        YY.toast('图片不能超过 2MB', 'err');
        return;
      }

      var prevSrc = elAvatar.src;
      var preview = URL.createObjectURL(file);
      elAvatar.src = preview;              // 先本地预览，等待期间也有反馈

      elAvatarBtn.disabled = true;
      elAvatarBtn.textContent = '上传中…';

      var fd = new FormData();
      fd.append('avatar', file);

      // 不能走 api() 封装：它会强制 Content-Type: application/json
      fetch(YY.api + '/api/profile/avatar', {
        method: 'POST',
        credentials: 'same-origin',
        body: fd
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (d) {
          if (res.ok) return d;
          var err = new Error(d.message || ('上传失败（HTTP ' + res.status + '）'));
          err.status = res.status;
          throw err;
        });
      }).then(function (d) {
        if (d.user) {
          YY.user.saveProfile(d.user);
          elAvatar.src = d.user.avatar;    // 文件名带随机串，不需要加时间戳
        }
        // 导航栏的头像是渲染时读的缓存，换完要重绘一次
        if (YY.nav && YY.nav.render) YY.nav.render();
        YY.toast('头像已更新', 'ok');
      }).catch(function (err) {
        elAvatar.src = prevSrc;
        if (err.status === 401) {
          YY.toast('登录已失效，请重新登录', 'err');
        } else {
          YY.toast(err.message || '上传失败', 'err');
        }
      }).then(function () {
        URL.revokeObjectURL(preview);
        elAvatarBtn.disabled = false;
        elAvatarBtn.textContent = '更换头像';
      });
    }

    if (elAvatarBtn && elAvatarFile) {
      elAvatarBtn.addEventListener('click', function () { elAvatarFile.click(); });

      elAvatarFile.addEventListener('change', function () {
        var file = this.files && this.files[0];
        this.value = '';                   // 清空，允许再选同一张
        uploadAvatar(file);
      });

      // 桌面端拖拽：拖到头像上就能换
      if (elAvatarBox) {
        ['dragenter', 'dragover'].forEach(function (evt) {
          elAvatarBox.addEventListener(evt, function (e) {
            e.preventDefault();
            elAvatarBox.classList.add('is-drop');
          });
        });
        ['dragleave', 'drop'].forEach(function (evt) {
          elAvatarBox.addEventListener(evt, function (e) {
            e.preventDefault();
            elAvatarBox.classList.remove('is-drop');
          });
        });
        elAvatarBox.addEventListener('drop', function (e) {
          var dt = e.dataTransfer;
          var file = dt && dt.files && dt.files[0];
          if (file) uploadAvatar(file);
        });
      }
    }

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
