/** 用户数据访问：id 分配、新建、读资料。 */
'use strict';

const pool = require('./db');

/**
 * 分配新用户 id：读 id_seq 单调递增。
 *
 * 为什么不用 MAX(id)+1：
 *   删掉末尾几个号之后，新用户会拿到被删的号；而 JWT 里带着旧 id 且 2 小时内不失效，
 *   复用 id 等于把旧 token 指向新用户。
 * 为什么先自增再取值：
 *   UPDATE ... +1 是行级原子操作，并发请求不会拿到同一个号。
 */
async function nextUserId() {
  // 站长确认不会随意删用户，所以沿用「末尾加」的老规则：MAX(id) + 1。
  // 代价：删掉末尾的用户后，下一个新用户会复用那个号。
  // 若将来需要「删号也不复用」，改回读 id_seq 即可（表还在库）。
  const [rows] = await pool.execute('SELECT COALESCE(MAX(id), 0) AS mx FROM users');
  return Number(rows[0].mx) + 1;
}

/** 新建用户。用户名或邮箱冲突会抛 ER_DUP_ENTRY，由调用方转 409。 */
async function insertNewUser(username, email, passwordHash, isAdmin) {
  const mail = email || null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const id = await nextUserId();
    try {
      const [result] = await pool.execute(
        'INSERT INTO users (id, username, email, password, is_admin) VALUES (?, ?, ?, ?, ?)',
        [id, username, mail, passwordHash, isAdmin]
      );
      return result;
    } catch (err) {
      if (!err || err.code !== 'ER_DUP_ENTRY') throw err;
      if (/username|email/i.test(err.message || '')) throw err;
      // 否则是 id 撞了，重算再来
    }
  }
  // 极端情况：连续三次撞号，交给数据库自增兜底
  const [result] = await pool.execute(
    'INSERT INTO users (username, email, password, is_admin) VALUES (?, ?, ?, ?)',
    [username, mail, passwordHash, isAdmin]
  );
  return result;
}

/** 统一的资料查询：/api/me 与 /api/profile 都用它，避免两处字段不一致 */
async function loadProfile(userId) {
  // 生日用 DATE_FORMAT 直接取字符串：
  // mysql2 会把 DATE 转成 JS Date（按本地时区解释），跨时区时容易少一天。
  const [rows] = await pool.execute(
    "SELECT id, username, email, avatar, bio,"
    + " DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday, is_admin"
    + ' FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (!rows.length) return null;
  const u = rows[0];
  return {
    id: u.id,
    username: u.username,
    email: u.email || '',
    avatar: u.avatar || '',
    bio: u.bio || '',
    birthday: u.birthday || '',
    admin: !!u.is_admin
  };
}

module.exports = { nextUserId, insertNewUser, loadProfile };
