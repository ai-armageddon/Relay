import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Pipeline } from '../server/pipeline.js'

const minute = 60_000
const start = Date.UTC(2026, 0, 1, 12)
const discord = { platform: 'discord', target: '1234', token: 'fake.discord.token' }
const telegram = { platform: 'telegram', target: '-1234', token: '123:fake_telegram' }

async function fixture(t, { demo = false, send, bots = [discord, telegram] } = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let time = start
  const options = {
    demo, key: randomBytes(32), now: () => time,
    check: t.mock.fn(async ({ target }) => ({ name: 'Bot', group: target })),
    send: t.mock.fn(send ?? (async () => 'message-id')),
  }
  const restart = () => new Pipeline(db, options)
  const queue = restart()
  db.exec("INSERT INTO accounts VALUES('alice','fixture',1,zeroblob(0),zeroblob(0),NULL)")
  const ids = []
  for (const bot of bots) ids.push(await queue.connect(bot))
  let sequence = 0
  return {
    queue, ids, restart, ...options,
    at: value => { time = value },
    add: input => queue.add({ url: 'https://x.com/news/status/' + ++sequence, ...input }, 'alice'),
    get: id => queue.list(queue.scope('alice')).find(post => post.id === id) ??
      queue.reader.history(queue.scope('alice')).posts.find(post => post.id === id),
  }
}

test('reopening a workspace preserves the previous 30-minute buffer', async t => {
  const { queue, restart } = await fixture(t, { bots: [] })
  queue.settings({ buffer: 30 })
  assert.equal(restart().config().buffer, 30)
})

test('automatic posts start five minutes apart and respect buffer changes and fixed dates', async t => {
  const { queue, add, get } = await fixture(t)
  assert.equal(queue.config().buffer, 5)
  const posts = [add(), add(), add()].map(result => result.post.id)
  const times = () => posts.map(id => get(id).scheduledAt)
  const first = times()[0]
  assert.ok(first >= start + 5000)
  assert.deepEqual(times(), [first, first + 5 * minute, first + 10 * minute])
  queue.settings({ buffer: 10 })
  assert.deepEqual(times(), [first, first + 10 * minute, first + 20 * minute])
  const fixed = first + 15 * minute
  queue.edit(posts[2], { mode: 'manual', scheduledAt: fixed }, 'alice')
  assert.deepEqual(times(), [first, fixed + 10 * minute, fixed])
  queue.settings({ buffer: 5 })
  assert.deepEqual(times(), [first, first + 5 * minute, fixed])
  assert.throws(() => queue.settings({ buffer: 0 }), { status: 400 })
  assert.throws(() => queue.edit(posts[2], { mode: 'manual', scheduledAt: start }, 'alice'), { status: 400 })
  assert.equal(get(posts[2]).scheduledAt, fixed)
})

test('holding, deselecting all, and disconnecting the last destination prevent delivery', async t => {
  const { queue, ids, add, at, get, send } = await fixture(t)
  const a = add().post.id
  const b = add().post.id
  const c = add({ targets: [ids[1]] }).post.id
  queue.edit(a, { mode: 'hold' }, 'alice')
  queue.edit(b, { targets: [] }, 'alice')
  assert.throws(() => queue.edit(b, { mode: 'auto' }, 'alice'), { status: 400 })
  queue.disconnect(ids[1])
  queue.edit(b, { targets: [ids[0]] }, 'alice')
  at(start + 24 * 60 * minute)
  await queue.tick()
  for (const id of [a, b, c]) {
    assert.equal(get(id).state, 'held')
    assert.equal(get(id).scheduledAt, null)
  }
  assert.equal(send.mock.callCount(), 0)
  queue.edit(b, { mode: 'auto' }, 'alice')
  at(get(b).scheduledAt)
  await queue.tick()
  assert.equal(send.mock.callCount(), 1)
  assert.equal(send.mock.calls[0].arguments[0].target, discord.target)
  assert.equal(get(b).state, 'sent')
})

test('X previews keep canonical links and posts with no bots start on hold', async t => {
  const { queue, add, get } = await fixture(t, { bots: [] })
  const imageUrl = 'https://pbs.twimg.com/media/sample.jpg'
  const { post } = add({
    url: 'https://mobile.twitter.com/ada/status/456/photo/1?s=20',
    text: '  A view  ', imageUrl, avatarUrl: 'https://example.org/photo',
  })
  const saved = get(post.id)
  assert.equal(saved.state, 'held')
  assert.equal(saved.url, 'https://x.com/ada/status/456')
  assert.equal(saved.handle, 'ada')
  assert.equal(saved.text, 'A view')
  assert.equal(saved.imageUrl, imageUrl)
  assert.equal(saved.avatarUrl, '')
  assert.throws(() => add({ url: saved.url }), { status: 409 })
  assert.throws(() => add({ url: 'https://example.org/ada/status/456' }), { status: 400 })
  assert.equal(queue.list(queue.scope('alice')).length, 1)
})

test('only the owner can undo using a matching token before delivery', async t => {
  const { queue, add, at, send } = await fixture(t)
  const { post, undoToken } = add()
  at(start + 4999)
  await queue.tick()
  assert.equal(send.mock.callCount(), 0)
  assert.throws(() => queue.undo(post.id, undoToken, 'bob'), { status: 409 })
  assert.throws(() => queue.undo(post.id, 'wrong', 'alice'), { status: 409 })
  queue.undo(post.id, undoToken, 'alice')
  assert.deepEqual(queue.list(queue.scope('alice')), [])
  const second = add()
  at(start + minute)
  assert.throws(() => queue.undo(second.post.id, second.undoToken, 'alice'), { status: 409 })
})

test('partial failure waits for explicit retry and never resends successful deliveries', async t => {
  let first = true
  const { queue, add, at, get, send } = await fixture(t, {
    send: async bot => {
      if (bot.platform === 'telegram' && first) {
        first = false
        throw new Error('Group unavailable')
      }
    },
  })
  const { id } = add().post
  at(get(id).scheduledAt)
  await queue.tick()
  assert.equal(get(id).state, 'failed')
  assert.deepEqual(get(id).deliveries.map(d => d.status), ['sent', 'failed'])
  assert.equal(get(id).deliveries[1].error, 'Group unavailable')
  await queue.tick()
  assert.equal(send.mock.callCount(), 2)
  queue.edit(id, { mode: 'auto' }, 'alice')
  at(get(id).scheduledAt)
  await queue.tick()
  await queue.tick()
  const platforms = send.mock.calls.map(call => call.arguments[0].platform)
  assert.equal(platforms.filter(p => p === 'discord').length, 1)
  assert.equal(platforms.filter(p => p === 'telegram').length, 2)
  assert.equal(get(id).state, 'sent')
  assert.throws(() => queue.edit(id, { mode: 'auto' }, 'alice'), { status: 409 })
})

test('overlapping ticks and edits cannot duplicate an in-flight delivery', async t => {
  const pending = Promise.withResolvers()
  const { queue, ids, add, at, get, send } = await fixture(t, { send: () => pending.promise })
  const { id } = add({ targets: [ids[0]] }).post
  at(get(id).scheduledAt)
  const running = queue.tick()
  await queue.tick()
  assert.equal(get(id).state, 'sending')
  assert.throws(() => queue.edit(id, { mode: 'hold' }, 'alice'), { status: 409 })
  assert.throws(() => queue.remove(id,'alice'), { status: 409 })
  assert.throws(() => queue.disconnect(ids[0]), { status: 409 })
  pending.resolve('sent')
  await running
  assert.equal(send.mock.callCount(), 1)
  assert.equal(get(id).state, 'sent')
})

test('pause, routing, and credentials survive recreation from the same database', async t => {
  const { queue, restart, add, at, get, send } = await fixture(t, { bots: [telegram] })
  queue.settings({ paused: true, buffer: 15 })
  const { id } = add().post
  const resumed = restart()
  assert.equal(resumed.config().buffer, 15)
  assert.equal(resumed.config().paused, true)
  assert.ok(!JSON.stringify(resumed.bots()).includes(telegram.token))
  at(get(id).scheduledAt)
  await resumed.tick()
  assert.equal(send.mock.callCount(), 0)
  resumed.settings({ paused: false })
  await resumed.tick()
  assert.equal(send.mock.callCount(), 1)
  assert.equal(send.mock.calls[0].arguments[0].token, telegram.token)
  assert.equal(restart().reader.history(resumed.scope('alice')).posts[0].state, 'sent')
})

test('demo connections and delivery bypass both provider APIs', async t => {
  const { queue, check, send, add, get, at } = await fixture(t, { demo: true })
  const { id } = add().post
  at(get(id).scheduledAt)
  await queue.tick()
  assert.equal(check.mock.callCount(), 0)
  assert.equal(send.mock.callCount(), 0)
  assert.equal(get(id).state, 'sent')
})

test('an off-minute tick does not add rounding drift or prevent shorter buffers', async t => {
  const { queue, add, get, at } = await fixture(t)
  const first = add().post.id
  const second = add().post.id
  const fired = get(first).scheduledAt + 25
  at(fired)
  await queue.tick()
  assert.equal(get(second).scheduledAt, fired + 5 * minute)
  queue.settings({ buffer: 2 })
  assert.equal(get(second).scheduledAt, fired + 2 * minute)
})

test('copied status-only URLs do not need a handle, and aliases cannot double-queue a post', async t => {
  const { add, get } = await fixture(t)
  const { post } = add({ url: 'https://x.com/i/status/12345?s=12' })
  assert.equal(get(post.id).handle, '')
  for (const path of ['i/web', 'alice', 'ALICE']) {
    assert.throws(() => add({ url:'https://x.com/' + path + '/status/12345' }), { status:409 })
  }
})

test('connecting the same Telegram chat twice by name and number is rejected', async t => {
  const { queue } = await fixture(t, {bots:[]})
  queue.check = async () => ({ name:'News Bot', group:'Group', target:telegram.target })
  await queue.connect({ ...telegram, target:'@news_group' })
  assert.equal(queue.bots()[0].target, telegram.target)
  await assert.rejects(queue.connect(telegram), {status:409})
})
test('FXTwitter URLs survive capture and delivery and deduplicate against X', async t => {
  const { queue, add, get, at, send } = await fixture(t);
  const { post } = add({ url: 'https://fxtwitter.com/ada/status/456?foo=bar', text: 'A view' });
  assert.equal(get(post.id).url, 'https://fxtwitter.com/ada/status/456');
  assert.throws(() => add({ url: 'https://x.com/ada/status/456' }), { status: 409 });
  assert.throws(() => add({ url: 'https://fxtwitter.com.evil/ada/status/789' }), { status: 400 });
  at(start + 24 * 60 * minute);
  await queue.tick();
  assert.equal(send.mock.callCount(), 2);
  for (const call of send.mock.calls) assert.equal(call.arguments[1].url, 'https://fxtwitter.com/ada/status/456');
});
