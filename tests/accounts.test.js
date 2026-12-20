import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Accounts } from '../server/accounts.js';

const password = 'test passphrase';
const day = 24 * 60 * 60 * 1000;

function accountsFor(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return new Accounts(db);
}

test('only one concurrent setup request can create the initial admin', async t => {
  const accounts = accountsFor(t);
  assert.equal(accounts.count(), 0);
  const results = await Promise.allSettled(
    ['Alex', 'Taylor'].map(name => accounts.create(name, password, { firstOnly: true }))
  );
  const created = results.find(result => result.status === 'fulfilled');
  const rejected = results.find(result => result.status === 'rejected');
  assert.equal(created.value.admin, true);
  assert.equal(rejected.reason.status, 409);
  assert.deepEqual(accounts.list(), [created.value]);
  assert.equal(accounts.count(), 1);
});

test('account creation enforces username, password and case-insensitive uniqueness rules', async t => {
  const accounts = accountsFor(t);
  for (const name of ['ab', 'no spaces', 'a'.repeat(33), null]) {
    await assert.rejects(accounts.create(name, password), { status: 400 });
  }
  for (const invalid of ['a'.repeat(9), 'a'.repeat(257), null]) {
    await assert.rejects(accounts.create('Alex', invalid), { status: 400 });
  }
  await accounts.create('A.b_1-c', 'a'.repeat(10));
  await assert.rejects(accounts.create('a.B_1-C', password), { status: 409 });
  assert.equal(accounts.count(), 1);
});

test('logins issue independent sessions that expire after 14 days', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const accounts = accountsFor(t);
  const admin = await accounts.create('Alex', password);
  await assert.rejects(accounts.login('Alex', 'wrong password'), { status: 401 });
  await assert.rejects(accounts.login('Missing', password), { status: 401 });
  const first = await accounts.login('aLEX', password);
  const second = await accounts.login('Alex', password);
  assert.deepEqual(first.user, admin);
  assert.notEqual(first.session, second.session);
  assert.deepEqual(accounts.session(first.session), admin);
  accounts.logout(first.session);
  assert.equal(accounts.session(first.session), null);
  t.mock.timers.tick(14 * day - 1);
  assert.deepEqual(accounts.session(second.session), admin);
  t.mock.timers.tick(1);
  assert.equal(accounts.session(second.session), null);
});

test('personal keys rotate and revoke independently of browser sessions', async t => {
  const accounts = accountsFor(t);
  const admin = await accounts.create('Alex', password);
  const { session } = await accounts.login('Alex', password);
  assert.equal(accounts.hasKey(admin.id), false);
  const first = accounts.issueKey(admin.id);
  assert.equal(accounts.hasKey(admin.id), true);
  assert.deepEqual(accounts.fromKey(first), admin);
  assert.equal(accounts.session(first), null);
  assert.equal(accounts.fromKey(session), null);
  const second = accounts.issueKey(admin.id);
  assert.notEqual(first, second);
  assert.equal(accounts.fromKey(first), null);
  assert.deepEqual(accounts.fromKey(second), admin);
  accounts.revokeKey(admin.id);
  assert.equal(accounts.hasKey(admin.id), false);
  assert.equal(accounts.fromKey(second), null);
  assert.deepEqual(accounts.session(session), admin);
});

test('removing a member invalidates their sessions and keys and preserves the admin', async t => {
  const accounts = accountsFor(t);
  const admin = await accounts.create('Alex', password);
  const member = await accounts.create('Sam', password);
  assert.equal(member.admin, false);
  assert.notEqual(member.id, admin.id);
  const { session } = await accounts.login('Sam', password);
  const key = accounts.issueKey(member.id);
  assert.deepEqual(accounts.fromKey(key), member);
  assert.throws(() => accounts.remove(admin.id), { status: 403 });
  accounts.remove(member.id);
  assert.throws(() => accounts.remove(member.id), { status: 404 });
  assert.equal(accounts.session(session), null);
  assert.equal(accounts.fromKey(key), null);
  assert.deepEqual(accounts.list(), [admin]);
});
