import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const sessionLifetime = 14 * 24 * 60 * 60 * 1000;
const inviteLifetime = 7 * 24 * 60 * 60 * 1000;
const resetLifetime = 24 * 60 * 60 * 1000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function validUsername(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_.-]{3,32}$/.test(name);
}

function validPassword(password) {
  if (typeof password !== 'string' || password.length > 512) return false;
  const length = [...password].length;
  return length >= 10 && length <= 256;
}

function hashPassword(password, salt) {
  return scryptAsync(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

// Sessions and extension keys are independent random secrets. Only store their digests.
function digest(token) {
  return createHash('sha256').update(token).digest();
}

function profile(row) {
  return row ? { id: row.id, username: row.username, admin: Boolean(row.admin) } : null;
}

export class Accounts {
  constructor(db) {
    this.db = db;
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY NOT NULL,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        admin INTEGER NOT NULL,
        salt BLOB NOT NULL,
        password_hash BLOB NOT NULL,
        extension_hash BLOB UNIQUE
      );
      CREATE TABLE IF NOT EXISTS account_sessions (
        digest BLOB PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_sessions_expires ON account_sessions(expires);
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY NOT NULL,
        digest BLOB NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        redeemed_at INTEGER,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invite_destinations (
        invite_id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        PRIMARY KEY(invite_id, bot_id)
      );
      CREATE TABLE IF NOT EXISTS password_resets (
        id TEXT PRIMARY KEY NOT NULL,
        digest BLOB NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
      CREATE TABLE IF NOT EXISTS activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        actor_id TEXT NOT NULL,
        username TEXT NOT NULL,
        source TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL
      );
    `);
  }

  // Preserve the actor's identity after their account is removed. Callers pass
  // only explicit, non-secret metadata, never request bodies or credentials.
  record(actor, action, detail = {}, source = 'portal') {
    this.db.prepare('INSERT INTO activity(at,actor_id,username,source,action,detail) VALUES(?,?,?,?,?,?)')
      .run(Date.now(),actor.id,actor.username,source,action,JSON.stringify(detail));
  }

  activity(before = null) {
    if (before !== null && (!Number.isSafeInteger(before) || before < 1)) fail(400, 'Invalid activity cursor.');
    const rows = this.db.prepare(`SELECT id,at,actor_id AS actorId,username,source,action,detail
      FROM activity WHERE (? IS NULL OR id < ?) ORDER BY id DESC LIMIT 101`).all(before,before);
    const more = rows.length > 100;
    const events = rows.slice(0,100).map(row => ({...row,detail:JSON.parse(row.detail)}));
    return {events,next:more ? events.at(-1).id : null};
  }

  validateDestinations(botIds) {
    if (!Array.isArray(botIds) || !botIds.every(value => typeof value === 'string') ||
        new Set(botIds).size !== botIds.length) fail(400, 'Choose a list of distinct destinations.');
    const connected = this.db.prepare('SELECT 1 FROM bots WHERE id=? AND accountId IS NOT NULL');
    if (botIds.some(id => !connected.get(id))) fail(400, 'Choose currently connected destinations.');
  }

  listInvites() {
    const destinations = this.db.prepare(`SELECT i.bot_id FROM invite_destinations i JOIN bots b ON b.id=i.bot_id
      WHERE i.invite_id=? AND b.accountId IS NOT NULL`);
    return this.db.prepare(`SELECT id,created_at AS createdAt,expires_at AS expiresAt FROM invites
      WHERE redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC`).all(Date.now())
      .map(row => ({...row,botIds:destinations.all(row.id).map(d=>d.bot_id)}));
  }

  createInvite(actor, botIds) {
    if (!actor.admin || !this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND admin=1').get(actor.id)) fail(403, 'Administrator access required.');
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + inviteLifetime;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.validateDestinations(botIds);
      this.db.prepare('INSERT INTO invites(id,digest,created_at,expires_at) VALUES(?,?,?,?)').run(id,digest(token),now,expiresAt);
      const add = this.db.prepare('INSERT INTO invite_destinations(invite_id,bot_id) VALUES(?,?)');
      for (const botId of botIds) add.run(id,botId);
      this.record(actor,'invite.created',{inviteId:id,botIds});
      this.db.exec('COMMIT');
      return {id,token,expiresAt};
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  revokeInvite(actor, id) {
    if (!actor.admin || !this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND admin=1').get(actor.id)) fail(403, 'Administrator access required.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = Date.now();
      if (!this.db.prepare(`UPDATE invites SET revoked_at=? WHERE id=? AND revoked_at IS NULL
        AND redeemed_at IS NULL AND expires_at>?`).run(now,id,now).changes) fail(404, 'Active invitation not found.');
      this.record(actor,'invite.revoked',{inviteId:id});
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async redeemInvite(token, username, password) {
    const unavailable = () => fail(410, 'This invitation is invalid, expired, revoked or already used. Ask the owner for a new link.');
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) unavailable();
    const find = this.db.prepare(`SELECT id FROM invites WHERE digest=? AND redeemed_at IS NULL
      AND revoked_at IS NULL AND expires_at>?`);
    const tokenDigest = digest(token);
    if (!find.get(tokenDigest,Date.now())) unavailable();
    if (!validUsername(username)) fail(400, 'Use 3–32 letters (A–Z), numbers, underscores, dots or hyphens for the username.');
    if (!validPassword(password)) fail(400, 'Use 10–256 characters for the password.');
    const salt = randomBytes(16);
    const hash = await hashPassword(password,salt);
    // Recheck after hashing, then consume and create the member in one write.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = Date.now();
      const invite = find.get(tokenDigest,now);
      if (!invite) unavailable();
      const row = this.db.prepare(`INSERT INTO accounts(id,username,admin,salt,password_hash)
        VALUES(?,?,0,?,?) ON CONFLICT(username) DO NOTHING RETURNING id,username,admin`)
        .get(randomUUID(),username,salt,hash);
      if (!row) fail(409, 'That username is already in use.');
      const botIds = this.db.prepare(`SELECT i.bot_id FROM invite_destinations i JOIN bots b ON b.id=i.bot_id
        WHERE i.invite_id=? AND b.accountId IS NOT NULL`).all(invite.id).map(d=>d.bot_id);
      this.replaceDestinations(row.id,botIds);
      this.db.prepare('UPDATE invites SET redeemed_at=? WHERE id=?').run(now,invite.id);
      const user = profile(row);
      const session = this.newSession(user.id);
      this.record(user,'invite.accepted',{inviteId:invite.id,botIds});
      this.db.exec('COMMIT');
      return {user,session};
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  transaction(write) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Hash before taking the write lock. Callers recheck their preconditions inside it.
  async passwordSecret(password) {
    if (!validPassword(password)) fail(400, 'Use 10–256 characters for the password.');
    const salt = randomBytes(16);
    return { salt, hash: await hashPassword(password, salt) };
  }

  // With previous, the write succeeds only if no other change landed while hashing.
  writePassword(id, { salt, hash }, previous = null) {
    const result = this.db.prepare(`UPDATE accounts SET salt = ?, password_hash = ?
      WHERE id = ? AND (? IS NULL OR password_hash = ?)`).run(salt, hash, id, previous, previous);
    if (!result.changes) fail(previous ? 401 : 404, previous ? 'Your current password is incorrect.' : 'User not found.');
  }

  revokeSessions(id, except = null) {
    this.db.prepare('DELETE FROM account_sessions WHERE user_id = ? AND (? IS NULL OR digest <> ?)')
      .run(id, except && digest(except), except && digest(except));
  }

  // Leaves grants, deliveries, posts and the extension key untouched.
  async setPassword(id, password, { keepSession = null, previous = null, audit } = {}) {
    const secret = await this.passwordSecret(password);
    this.transaction(() => {
      this.writePassword(id, secret, previous);
      this.revokeSessions(id, keepSession);
      audit?.();
    });
  }

  async changePassword(user, session, currentPassword, newPassword) {
    const account = this.db.prepare('SELECT salt, password_hash FROM accounts WHERE id = ?').get(user.id);
    if (!account) fail(401, 'Sign in to continue.');
    const hash = validPassword(currentPassword) ? await hashPassword(currentPassword, account.salt) : null;
    if (!hash || !timingSafeEqual(hash, account.password_hash)) fail(401, 'Your current password is incorrect.');
    await this.setPassword(user.id, newPassword, { keepSession: session, previous: account.password_hash,
      audit: () => this.record(user, 'account.password-changed') });
  }

  byName(username) {
    if (!validUsername(username)) return null;
    return profile(this.db.prepare('SELECT id, username, admin FROM accounts WHERE username = ?').get(username));
  }

  listResets() {
    return this.db.prepare(`SELECT id,user_id AS userId,created_at AS createdAt,expires_at AS expiresAt
      FROM password_resets WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at>?
      ORDER BY created_at DESC`).all(Date.now());
  }

  createReset(actor, memberId) {
    if (!actor.admin || !this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND admin=1').get(actor.id)) fail(403, 'Administrator access required.');
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + resetLifetime;
    return this.transaction(() => {
      const member = this.db.prepare('SELECT username, admin FROM accounts WHERE id=?').get(memberId);
      if (!member) fail(404, 'Member not found.');
      if (member.admin) fail(403, 'Use Change password for your own login.');
      // Only the newest link for a member can be redeemed.
      this.db.prepare('UPDATE password_resets SET revoked_at=? WHERE user_id=? AND used_at IS NULL AND revoked_at IS NULL')
        .run(now,memberId);
      this.db.prepare('INSERT INTO password_resets(id,digest,user_id,created_at,expires_at) VALUES(?,?,?,?,?)')
        .run(id,digest(token),memberId,now,expiresAt);
      this.record(actor,'member.reset-created',{memberId,member:member.username,resetId:id});
      return {id,token,expiresAt};
    });
  }

  revokeReset(actor, memberId) {
    if (!actor.admin || !this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND admin=1').get(actor.id)) fail(403, 'Administrator access required.');
    this.transaction(() => {
      const now = Date.now();
      const revoked = this.db.prepare(`UPDATE password_resets SET revoked_at=? WHERE user_id=? AND used_at IS NULL
        AND revoked_at IS NULL AND expires_at>? RETURNING id`).all(now,memberId,now);
      if (!revoked.length) fail(404, 'No active reset link.');
      const member = this.db.prepare('SELECT username FROM accounts WHERE id=?').get(memberId)?.username;
      this.record(actor,'member.reset-revoked',{memberId,member,resetId:revoked[0].id});
    });
  }

  async redeemReset(token, password) {
    const unavailable = () => fail(410, 'This reset link is invalid, expired or already used. Ask the owner for a new one.');
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) unavailable();
    const find = this.db.prepare(`SELECT r.id AS resetId, a.id, a.username, a.admin FROM password_resets r
      JOIN accounts a ON a.id=r.user_id WHERE r.digest=? AND r.used_at IS NULL AND r.revoked_at IS NULL
      AND r.expires_at>? AND a.admin=0`);
    const tokenDigest = digest(token);
    if (!find.get(tokenDigest,Date.now())) unavailable();
    const secret = await this.passwordSecret(password);
    return this.transaction(() => {
      const now = Date.now();
      const reset = find.get(tokenDigest,now);
      if (!reset) unavailable();
      this.writePassword(reset.id, secret);
      this.db.prepare('UPDATE password_resets SET used_at=? WHERE id=?').run(now,reset.resetId);
      this.revokeSessions(reset.id);
      const user = profile(reset);
      const session = this.newSession(user.id);
      this.record(user,'account.password-reset',{resetId:reset.resetId});
      return {user,session};
    });
  }

  count() {
    return this.db.prepare('SELECT count(*) AS total FROM accounts').get().total;
  }

  list() {
    return this.db.prepare('SELECT id, username, admin FROM accounts ORDER BY admin DESC, username')
      .all().map(profile);
  }

  async create(username, password, { firstOnly = false, botIds } = {}) {
    if (!validUsername(username)) {
      fail(400, 'Use 3–32 letters (A–Z), numbers, underscores, dots or hyphens for the username.');
    }
    if (!validPassword(password)) fail(400, 'Use 10–256 characters for the password.');

    const salt = randomBytes(16);
    const hash = await hashPassword(password, salt);
    // Check setup and assign the admin role in the same write, after asynchronous hashing.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(`
        INSERT INTO accounts (id, username, salt, password_hash, admin)
        SELECT ?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM accounts)
        WHERE ? = 0 OR NOT EXISTS (SELECT 1 FROM accounts)
        ON CONFLICT(username) DO NOTHING
        RETURNING id, username, admin
      `).get(randomUUID(), username, salt, hash, Number(firstOnly));
      if (!row) fail(409, firstOnly ? 'Setup is already complete.' : 'That username is already in use.');
      if (botIds !== undefined) this.replaceDestinations(row.id, botIds);
      this.db.exec('COMMIT');
      return profile(row);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Called inside the same transaction as login creation or pending-work cleanup.
  replaceDestinations(id, botIds) {
    const member = this.db.prepare('SELECT admin FROM accounts WHERE id=?').get(id);
    if (!member) fail(404, 'Member not found.');
    if (member.admin) fail(403, 'The owner always has access to all destinations.');
    this.validateDestinations(botIds);
    this.db.prepare('DELETE FROM member_destinations WHERE memberId=?').run(id);
    const add = this.db.prepare(`INSERT INTO member_destinations (memberId,botId)
      SELECT ?,id FROM bots WHERE id=? AND accountId IS NOT NULL`);
    for (const botId of botIds) {
      if (!add.run(id,botId).changes) fail(400, 'Choose currently connected destinations.');
    }
  }

  async login(username, password) {
    const invalid = 'Incorrect username or password.';
    if (!validUsername(username) || !validPassword(password)) fail(401, invalid);
    const account = this.db.prepare(
      'SELECT id, username, admin, salt, password_hash FROM accounts WHERE username = ?'
    ).get(username);
    // Do the same password derivation for unknown usernames.
    const hash = await hashPassword(password, account?.salt ?? Buffer.alloc(16));
    if (!account || !timingSafeEqual(hash, account.password_hash)) fail(401, invalid);

    return { user: profile(account), session: this.newSession(account.id) };
  }

  newSession(userId) {
    const session = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db.prepare('DELETE FROM account_sessions WHERE expires <= ?').run(now);
    const result = this.db.prepare(`
      INSERT INTO account_sessions (digest, user_id, expires)
      SELECT ?, id, ? FROM accounts WHERE id = ?
    `).run(digest(session), now + sessionLifetime, userId);
    if (!result.changes) fail(401, 'Incorrect username or password.');
    return session;
  }

  session(token) {
    if (typeof token !== 'string' || !token) return null;
    return profile(this.db.prepare(`
      SELECT id, username, admin FROM accounts
      JOIN account_sessions ON accounts.id = account_sessions.user_id
      WHERE digest = ? AND expires > ?
    `).get(digest(token), Date.now()));
  }

  logout(token) {
    if (typeof token === 'string' && token) {
      this.db.prepare('DELETE FROM account_sessions WHERE digest = ?').run(digest(token));
    }
  }

  issueKey(userId) {
    const key = 'relay_' + randomBytes(32).toString('base64url');
    const result = this.db.prepare('UPDATE accounts SET extension_hash = ? WHERE id = ?')
      .run(digest(key), userId);
    if (!result.changes) fail(404, 'User not found.');
    return key;
  }

  revokeKey(userId) {
    this.db.prepare('UPDATE accounts SET extension_hash = NULL WHERE id = ?').run(userId);
  }

  hasKey(userId) {
    return Boolean(this.db.prepare('SELECT 1 FROM accounts WHERE id = ? AND extension_hash IS NOT NULL')
      .get(userId));
  }

  fromKey(key) {
    if (typeof key !== 'string' || !key) return null;
    return profile(this.db.prepare('SELECT id, username, admin FROM accounts WHERE extension_hash = ?')
      .get(digest(key)));
  }

  remove(id) {
    const result = this.db.prepare('DELETE FROM accounts WHERE id = ? AND admin = 0').run(id);
    if (!result.changes) {
      if (this.db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(id)) {
        fail(403, 'The administrator cannot be removed.');
      }
      fail(404, 'User not found.');
    }
  }
}
