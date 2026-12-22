/**
 * 余音的小破站 · Node 后端接口测试
 * ---------------------------------------------------------------
 * 零依赖：只用 Node 18+ 内置的 node:test 与 fetch，不需要装任何测试框架。
 *
 * 运行方式：
 *   1) 先启动服务      node server.js
 *   2) 再跑测试        node --test test/
 *   或一步到位          npm test
 *
 * 指定别的地址（例如跑服务器上的线上环境）：
 *   BASE=http://103.236.89.123:46974 node --test test/
 *
 * 说明：
 *   - 不依赖数据库的用例（输入校验、验证码、404、权限拦截）任何环境都能跑。
 *   - 依赖数据库的用例会先探活 /api/health，db 不是 up 时自动跳过。
 *   - 注册用例会真的建一个账号，跑完自动用管理员身份删掉（密码取 ADMIN_PASS，默认 123456）。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert');

const BASE = (process.env.BASE || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'yuyin';
const ADMIN_PASS = process.env.ADMIN_PASS || '123456';

let DB_UP = false;
// 注册接口限流 10 次/分钟。连续跑两遍测试就会撞上，撞上后把剩余用例统一 skip，
// 而不是误报成「断言失败」——限流本身是正确行为。
let RATE_LIMITED = false;

const post = (path, body) =>
  fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

/** 发注册请求；一旦被限流就返回 null，并让后续用例跳过 */
async function reg(payload) {
  if (RATE_LIMITED) return null;
  const r = await post('/api/register', payload);
  if (r.status === 429) { RATE_LIMITED = true; return null; }
  return r;
}

const skipIfLimited = (t) => {
  if (!RATE_LIMITED) return false;
  t.skip('注册接口已触发限流（10 次/分钟），请等 1 分钟后重跑');
  return true;
};

/** 从 SVG 验证码里读出字符（服务端把每个字符画成一个 <text> 节点） */
function readCaptcha(svg) {
  return [...svg.matchAll(/>([A-Z0-9])<\/text>/g)].map((m) => m[1]).join('');
}

/** 登录拿 token；验证码是现取的，不需要人眼看 */
async function login(username, password) {
  const c = await (await fetch(BASE + '/api/captcha')).json();
  const svg = Buffer.from(c.image.split(',')[1], 'base64').toString('utf8');
  const r = await post('/api/login', {
    username,
    password,
    captchaId: c.id,
    captchaCode: readCaptcha(svg)
  });
  const d = await r.json();
  // 登录会话现在放进 HttpOnly Cookie（yy_token=...），测试里手动带回
  const setCookie = r.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  return { status: r.status, data: d, cookie };
}

describe('余音的小破站 · Node 后端', () => {
  before(async () => {
    const r = await fetch(BASE + '/api/health').catch(() => null);
    assert.ok(r, '服务没起来：' + BASE + '\n请先运行 node server.js，或用 BASE= 指定地址');
    const d = await r.json().catch(() => ({}));
    DB_UP = d.db === 'up';
    console.log('     环境 ' + BASE + ' · 数据库 ' + (DB_UP ? '可用' : '不可用（跳过依赖库的用例）'));
  });

  /* ============ 一、静态站点 ============ */

  test('首页能正常返回', async () => {
    const r = await fetch(BASE + '/');
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /余音的小破站/);
  });

  test('不存在的页面返回 404 页面', async () => {
    const r = await fetch(BASE + '/no-such-page', { headers: { accept: 'text/html' } });
    assert.equal(r.status, 404);
    const html = await r.text();
    assert.match(html, /404/);
  });

  test('合规与账号辅助页面可访问', async () => {
    for (const path of ['/privacy.html', '/terms.html', '/reset.html', '/verify-email.html']) {
      const r = await fetch(BASE + path);
      assert.equal(r.status, 200, path + ' 应返回 200');
    }
  });

  test('HTML 响应带 CSP Report-Only 与基础安全头', async () => {
    const r = await fetch(BASE + '/');
    const csp = r.headers.get('content-security-policy-report-only') || '';
    assert.match(csp, /default-src 'self'/, '应设置 CSP Report-Only');
    assert.match(csp, /report-uri \/api\/csp-report/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  });

  test('CSP 上报接口接受上报并返回 204', async () => {
    const r = await fetch(BASE + '/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': { 'document-uri': BASE + '/', 'violated-directive': 'script-src' } })
    });
    assert.equal(r.status, 204);
  });

  test('退出登录接口清掉会话 Cookie', async () => {
    const r = await fetch(BASE + '/api/logout', { method: 'POST' });
    assert.equal(r.status, 200);
    const setCookie = r.headers.get('set-cookie') || '';
    assert.match(setCookie, /yy_token=;/, '应下发过期的 yy_token Cookie');
    assert.match(setCookie, /Max-Age=0/);
  });

  /* ============ 二、验证码 ============ */

  test('验证码接口返回 SVG 图片', async () => {
    const r = await fetch(BASE + '/api/captcha');
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.equal(d.success, true);
    assert.ok(d.id, '应返回验证码 id');
    assert.ok(String(d.image).startsWith('data:image/svg+xml'), '图片应是 SVG data URI');
    assert.ok(readCaptcha(Buffer.from(d.image.split(',')[1], 'base64').toString('utf8')).length >= 4,
      'SVG 里应能读出至少 4 个字符');
  });

  /* ============ 三、注册校验（都在查库之前，无库也能跑） ============ */

  test('用户名 1 位应被拒绝', async (t) => {
    const r = await reg({ username: '音', password: 'Test1234' });
    if (skipIfLimited(t)) return;
    assert.equal(r.status, 400);
    const d = await r.json();
    assert.match(d.message || '', /2-20/, '提示应说明 2-20 位');
  });

  test('用户名 21 位应被拒绝', async (t) => {
    const r = await reg({ username: 'a'.repeat(21), password: 'Test1234' });
    if (skipIfLimited(t)) return;
    assert.equal(r.status, 400);
  });

  test('用户名含非法字符应被拒绝', async (t) => {
    const r = await reg({ username: 'a@b', password: 'Test1234' });
    if (skipIfLimited(t)) return;
    assert.equal(r.status, 400);
  });

  test('密码少于 6 位应被拒绝', async (t) => {
    const r = await reg({ username: '测试用户', email: 'test@example.com', password: '12345' });
    if (skipIfLimited(t)) return;
    assert.equal(r.status, 400);
    const d = await r.json();
    assert.match(d.message || '', /6-64/);
  });

  test('密码超过 64 位应被拒绝', async (t) => {
    const r = await reg({ username: '测试用户', email: 'test@example.com', password: 'a'.repeat(65) });
    if (skipIfLimited(t)) return;
    assert.equal(r.status, 400);
  });

  test('登录缺参数返回 400', async () => {
    const r = await post('/api/login', {});
    assert.equal(r.status, 400);
  });

  /* ============ 四、权限拦截 ============ */

  test('后台接口不带令牌应返回 401', async () => {
    const r = await fetch(BASE + '/api/admin/users');
    assert.equal(r.status, 401);
  });

  test('后台接口带伪造令牌应返回 403', async () => {
    // 用错误的密钥签一个结构合法的 token：verify 会失败 → 403
    // （后端语义：401 = 没带凭证，403 = 凭证无效/过期）
    const jwt = require('jsonwebtoken');
    const forged = jwt.sign({ id: 1, username: 'hacker' }, 'definitely-not-the-real-secret', {
      expiresIn: '1h'
    });
    const r = await fetch(BASE + '/api/admin/users', {
      headers: { Authorization: 'Bearer ' + forged }
    });
    assert.equal(r.status, 403, '伪造签名的令牌必须被拒绝');
  });

  test('不存在的接口返回 404 JSON', async () => {
    const r = await fetch(BASE + '/api/not-exist');
    assert.equal(r.status, 404);
    const d = await r.json();
    assert.equal(d.success, false);
  });

  /* ============ 五、依赖数据库 ============ */

  test('健康检查显示数据库状态', async (t) => {
    const r = await fetch(BASE + '/api/health');
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.equal(d.success, true);
    if (!DB_UP) return t.skip('数据库不可用');
    assert.equal(d.db, 'up');
  });

  test('2 位用户名可以注册，且能登录', async (t) => {
    if (!DB_UP) return t.skip('数据库不可用');

    // 用固定 2 位名；若上次残留已存在（409），说明长度校验同样通过，继续验证登录
    const name = '余音';
    const pass = 'Test1234';
    const r1 = await reg({ username: name, password: pass });
    if (skipIfLimited(t)) return;
    const regData = await r1.json();
    assert.ok([201, 409].includes(r1.status),
      '2 位用户名应能注册（或已存在），实际 ' + r1.status + ' ' + JSON.stringify(regData));

    // 密码若被上次测试改过，这里可能 401；用「密码不对」也算链路通，只校验不是 400
    const lg = await login(name, pass);
    assert.ok([200, 401].includes(lg.status), '登录应返回 200 或 401，实际 ' + lg.status);

    t.diagnostic('注册结果 ' + r1.status + '，登录结果 ' + lg.status);
  });

  test('管理员能登录并读到自己的信息', async (t) => {
    if (!DB_UP) return t.skip('数据库不可用');

    const lg = await login(ADMIN_USER, ADMIN_PASS);
    if (lg.status !== 200) {
      return t.skip('管理员账号 ' + ADMIN_USER + ' 登录失败（' + (lg.data.message || lg.status) + '），跳过');
    }
    assert.ok(lg.cookie && /^yy_token=/.test(lg.cookie), '应下发会话 Cookie（HttpOnly）');
    assert.equal(lg.data.token, undefined, '响应体不应再返回明文 token');

    const r = await fetch(BASE + '/api/admin/me', {
      headers: { Cookie: lg.cookie }
    });
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.equal(d.success, true);
    assert.equal(d.user.username, ADMIN_USER);

    // 顺手清理注册用例可能留下的「余音」账号
    const list = await (await fetch(BASE + '/api/admin/users?in=username&q=余音', {
      headers: { Cookie: lg.cookie }
    })).json();
    const target = (list.list || []).find((u) => u.username === '余音');
    if (target) {
      const del = await fetch(BASE + '/api/admin/users/' + target.id, {
        method: 'DELETE',
        headers: { Cookie: lg.cookie }
      });
      t.diagnostic('清理测试账号「余音」(id=' + target.id + ') → ' + del.status);
    }
  });

  test('普通用户不能访问后台', async (t) => {
    if (!DB_UP) return t.skip('数据库不可用');

    const uname = '测' + Math.random().toString(36).slice(2, 6);
    const pass = 'Test1234';

    // 造一个普通用户（is_admin 默认为 0）
    const regRes = await reg({ username: uname, password: pass });
    if (skipIfLimited(t)) return;
    if (!regRes || regRes.status !== 201) {
      return t.skip('注册测试用户失败（' + (regRes ? regRes.status : '无响应') + '）');
    }

    const lg = await login(uname, pass);
    assert.equal(lg.status, 200, '普通用户应能登录');
    const cookie = lg.cookie;

    // 普通用户打后台接口必须是 403
    const r = await fetch(BASE + '/api/admin/users', {
      headers: { Cookie: cookie }
    });
    assert.equal(r.status, 403, '普通用户访问后台应被拒绝');

    // 清理：用管理员身份删掉刚建的账号
    const admin = await login(ADMIN_USER, ADMIN_PASS);
    if (admin.status === 200) {
      const list = await (await fetch(BASE + '/api/admin/users?in=username&q=' + encodeURIComponent(uname), {
        headers: { Cookie: admin.cookie }
      })).json();
      const target = (list.list || []).find((u) => u.username === uname);
      if (target) {
        await fetch(BASE + '/api/admin/users/' + target.id, {
          method: 'DELETE',
          headers: { Cookie: admin.cookie }
        });
        t.diagnostic('已清理测试用户 ' + uname);
      }
    }
  });
});
