import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'
import { runtime } from '../server/runtime.js'

const origin = 'https://relay-test.invalid'
const ownerPassword = 'synthetic owner secret'
const memberPassword = 'synthetic member passphrase'
const inboxToken = '123456:synthetic_inbox_token'
const savedToken = '777000:synthetic_saved_token'
const ownerChat = 5550001
const strangerChat = 5550002
const ok = result => new Response(JSON.stringify({ok:true, result}), {status:200, headers:{'content-type':'application/json'}})
const refused = status => new Response(JSON.stringify({ok:false, error_code:status, description:'synthetic'}), {status})

// A scripted Telegram Bot API. Nothing leaves the process.
function telegramApi({webhook = ''} = {}) {
  const calls = []
  const batches = []
  const failures = []
  async function fetch(url, options) {
    const method = url.split('/').pop()
    const body = options.body === undefined ? undefined : JSON.parse(options.body)
    calls.push({url, method, body})
    if (method === 'getWebhookInfo') return ok({url:webhook, pending_update_count:0})
    if (method === 'getUpdates') {
      if (failures.length) return refused(failures.shift())
      const batch = batches.shift()
      if (batch) return ok(batch)
      // Behave like a long poll until shutdown aborts it.
      await new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), {once:true}))
    }
    if (method === 'sendMessage') return ok({message_id:9000 + calls.length})
    throw new Error('Unexpected Telegram method ' + method)
  }
  const sent = () => calls.filter(c => c.method === 'sendMessage').map(c => ({chat:c.body.chat_id, text:c.body.text}))
  return {fetch, calls, batches, failures, sent}
}

let nextUpdate = 100
function dm(from, text, {chat = {id:from, type:'private'}, entities, bot = false, username = 'sam_owner'} = {}) {
  const id = ++nextUpdate
  return {update_id:id, message:{message_id:id, date:0, chat, text, ...(entities && {entities}),
    from:{id:from, is_bot:bot, first_name:'Sam', username}}}
}

async function fixture(t, {demo = false, api = telegramApi(), db = new DatabaseSync(':memory:'), close = true} = {}) {
  if (close) t.after(() => db.close())
  const identityCalls = []
  const options = {key:Buffer.alloc(32), demo, origin:demo ? undefined : origin, setupCode:'test-code',
    deliveryEnabled:false, telegramInbox:!demo, botFetch:api.fetch,
    check:async ({target}) => ({name:'destination_bot', group:'Room ' + target}),
    checkIdentity:async ({token}) => {
      identityCalls.push(token)
      if (!/^\d+:\w+$/.test(token)) throw new (await import('../server/bots.js')).BotError('Enter the bot token from Telegram’s BotFather.')
      return {name:'relay_inbox_bot', providerId:token.split(':')[0]}
    },
    send:async () => assert.fail('Delivery must never run')}
  const app = await createApp(db, options)
  const host = demo ? 'localhost:3912' : 'relay-test.invalid'
  let address = 0
  function client(key) {
    let cookie = ''
    const ip = '192.0.2.' + (++address)
    return async (method, path, body = {}, expected = 200) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      const headers = {host, origin:demo ? 'http://' + host : origin, 'content-type':'application/json', cookie}
      if (key) headers.authorization = 'Bearer ' + key
      Object.assign(req, {method, url:'/api/' + path, headers, socket:{remoteAddress:ip}})
      const res = {setHeader(name, value) { if (name === 'Set-Cookie') cookie = value.split(';')[0] },
        writeHead(status) { this.status = status }, end(raw) { this.data = JSON.parse(raw) }}
      await app.server.listeners('request')[0](req, res)
      assert.equal(res.status, expected, method + ' ' + path + ': ' + JSON.stringify(res.data))
      return res.data
    }
  }
  const owner = client()
  return {...app, db, api, client, owner, identityCalls}
}

async function workspace(t, extra) {
  const f = await fixture(t, extra)
  await f.owner('POST', 'setup', {code:'test-code', username:'Owner', password:ownerPassword})
  f.discord = await f.queue.connect({platform:'discord', target:'101', token:'inert-discord-token'})
  f.telegram = await f.queue.connect({platform:'telegram', target:'-303', token:savedToken})
  f.ownerId = f.accounts.list().find(a => a.admin).id
  return f
}

async function linked(t, settings = {}, extra) {
  const f = await workspace(t, extra)
  const connected = await f.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true, ...settings})
  const code = new URL(connected.linkUrl).searchParams.get('start')
  f.api.batches.push([dm(ownerChat, '/start ' + code)])
  await f.inbox.poll()
  f.api.calls.length = 0
  return {...f, connected, code}
}

const posts = db => db.prepare('SELECT url,text,state,creator FROM posts ORDER BY rowid').all().map(row => ({...row}))

test('only the signed-in owner can manage the inbox; members, keys and the demo cannot', async t => {
  const f = await workspace(t)
  await f.owner('POST', 'users', {username:'member', password:memberPassword, botIds:[f.telegram]})
  const member = f.client()
  await member('POST', 'login', {username:'member', password:memberPassword})
  for (const [method, path] of [['POST', 'telegram-inbox'], ['PATCH', 'telegram-inbox'], ['DELETE', 'telegram-inbox'], ['POST', 'telegram-inbox/link']]) {
    await member(method, path, {token:inboxToken, dedicated:true, mode:'auto'}, 403)
  }
  assert.equal((await member('GET', 'state')).telegramInbox, undefined)
  const {key} = await f.owner('POST', 'key')
  await f.client(key)('POST', 'telegram-inbox', {token:inboxToken, dedicated:true}, 403)
  await f.client()('POST', 'telegram-inbox', {token:inboxToken, dedicated:true}, 401)
  assert.deepEqual((await f.owner('GET', 'state')).telegramInbox, {enabled:true, connected:false})
  assert.equal(f.api.calls.length, 0)
  assert.equal(f.identityCalls.length, 0)

  const demo = await fixture(t, {demo:true})
  await demo.owner('POST', 'login', {username:'Alex', password:'relay-local-demo'})
  await demo.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true}, 403)
  assert.equal((await demo.owner('GET', 'state')).telegramInbox, undefined)
  assert.equal(demo.api.calls.length, 0)
})

test('connecting requires a dedicated bot without a webhook and keeps the token on the server', async t => {
  const f = await workspace(t)
  await f.owner('POST', 'telegram-inbox', {token:inboxToken}, 400)
  await f.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true, mode:'later'}, 400)
  await f.owner('POST', 'telegram-inbox', {token:'not a token', dedicated:true}, 400)
  const hooked = await workspace(t, {api:telegramApi({webhook:'https://elsewhere.invalid/hook'})})
  const refusal = await hooked.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true}, 400)
  assert.match(refusal.error, /webhook/)
  assert.equal((await hooked.owner('GET', 'state')).telegramInbox.connected, false)

  const connected = await f.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true})
  assert.match(connected.linkUrl, /^https:\/\/t\.me\/relay_inbox_bot\?start=[A-Za-z0-9_-]{32}$/)
  assert.ok(connected.expiresAt > Date.now() && connected.expiresAt <= Date.now() + 15 * 60_000)
  await f.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true}, 409)
  const state = await f.owner('GET', 'state')
  assert.deepEqual({...state.telegramInbox, linkExpiresAt:!!state.telegramInbox.linkExpiresAt},
    {enabled:true, connected:true, bot:'relay_inbox_bot', mode:'hold', useFxTwitter:true, linked:false,
      telegramName:null, status:null, statusAt:null, linkExpiresAt:true})
  assert.ok(!JSON.stringify(state).includes(inboxToken.split(':')[1]))
  assert.ok(!f.db.prepare('SELECT secret FROM telegram_inbox').get().secret.toString().includes(inboxToken))
  assert.equal(f.api.calls.filter(c => c.method === 'getUpdates' || c.method === 'sendMessage').length, 0)
  assert.ok(f.accounts.activity().events.some(e => e.action === 'telegram-inbox.connected' && e.detail.bot === 'relay_inbox_bot'))

  // A saved destination bot can be reused without sending its token to the browser.
  await f.owner('DELETE', 'telegram-inbox')
  const account = f.queue.bots().find(b => b.id === f.telegram).accountId
  await f.owner('POST', 'telegram-inbox', {accountId:account, token:inboxToken, dedicated:true}, 400)
  await f.owner('POST', 'telegram-inbox', {accountId:f.queue.bots().find(b => b.id === f.discord).accountId, dedicated:true}, 400)
  await f.owner('POST', 'telegram-inbox', {accountId:account, dedicated:true, mode:'auto'})
  assert.equal(f.identityCalls.at(-1), savedToken)
  assert.ok(f.api.calls.at(-1).url.includes('/bot' + savedToken + '/getWebhookInfo'))
})

test('only the private chat that opens the one-time link is accepted', async t => {
  const f = await workspace(t)
  const {linkUrl} = await f.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true})
  const code = new URL(linkUrl).searchParams.get('start')
  f.api.batches.push([
    dm(strangerChat, 'https://x.com/someone/status/1'),
    dm(strangerChat, '/start ' + 'A'.repeat(32)),
    dm(ownerChat, '/start ' + code, {chat:{id:-1001, type:'supergroup'}}),
    dm(ownerChat, '/start ' + code, {bot:true}),
  ])
  await f.inbox.poll()
  assert.deepEqual(f.api.sent(), [])
  assert.equal((await f.owner('GET', 'state')).telegramInbox.linked, false)

  f.api.batches.push([dm(ownerChat, '/start@relay_inbox_bot ' + code), dm(strangerChat, '/start ' + code)])
  await f.inbox.poll()
  const sent = f.api.sent()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].chat, ownerChat)
  assert.match(sent[0].text, /^Connected to Relay as Owner\./)
  const view = (await f.owner('GET', 'state')).telegramInbox
  assert.equal(view.linked, true)
  assert.equal(view.telegramName, '@sam_owner')
  assert.equal(view.linkExpiresAt, null)
  assert.deepEqual(posts(f.db), [])
  const linkedEvent = f.accounts.activity().events.find(e => e.action === 'telegram-inbox.linked')
  assert.deepEqual([linkedEvent.username, linkedEvent.source], ['Owner', 'telegram'])

  // Expired codes never link, even for the previously linked chat.
  const fresh = new URL((await f.owner('POST', 'telegram-inbox/link')).linkUrl).searchParams.get('start')
  f.db.prepare('UPDATE telegram_inbox SET linkExpires=?').run(Date.now() - 1)
  f.api.batches.push([dm(strangerChat, '/start ' + fresh)])
  await f.inbox.poll()
  assert.equal(f.api.sent().length, 1)
  assert.equal((await f.owner('GET', 'state')).telegramInbox.telegramName, '@sam_owner')
})

test('links from the linked owner are added on hold by default, with replies', async t => {
  const f = await linked(t)
  f.api.batches.push([
    dm(ownerChat, 'Worth sharing\nhttps://x.com/ada/status/1234?s=20'),
    dm(ownerChat, 'see x.com/grace/status/77 and https://twitter.com/linus/status/88', {entities:[
      {type:'url', offset:4, length:21}, {type:'url', offset:30, length:35},
    ]}),
    dm(ownerChat, 'https://fxtwitter.com/ada/status/1234'),
    dm(ownerChat, 'https://youtube.com/watch?v=1'),
    dm(ownerChat, 'hello'),
    dm(strangerChat, 'https://x.com/intruder/status/999'),
  ])
  await f.inbox.poll()
  assert.deepEqual(posts(f.db), [
    {url:'https://fxtwitter.com/ada/status/1234', text:'Worth sharing', state:'held', creator:f.ownerId},
    {url:'https://fxtwitter.com/grace/status/77', text:'', state:'held', creator:f.ownerId},
    {url:'https://fxtwitter.com/linus/status/88', text:'', state:'held', creator:f.ownerId},
  ])
  const replies = f.api.sent()
  assert.ok(replies.every(r => r.chat === ownerChat))
  assert.deepEqual(replies.map(r => r.text.split('\n')), [
    ['Saved on hold: https://fxtwitter.com/ada/status/1234'],
    ['Saved on hold: https://fxtwitter.com/grace/status/77', 'Saved on hold: https://fxtwitter.com/linus/status/88'],
    ['Already in Relay: https://fxtwitter.com/ada/status/1234'],
    ['Not a link to a post on X: https://youtube.com/watch?v=1'],
    [replies[4].text],
  ])
  assert.match(replies[4].text, /^Send me a link to a post on X/)
  const added = f.accounts.activity().events.filter(e => e.action === 'post.added')
  assert.equal(added.length, 3)
  assert.ok(added.every(e => e.source === 'telegram' && e.username === 'Owner'))
})

test('queue mode schedules to the owner’s destinations and FXTwitter can be turned off', async t => {
  const f = await linked(t, {mode:'auto', useFxTwitter:false})
  f.api.batches.push([dm(ownerChat, 'https://x.com/ada/status/5')])
  await f.inbox.poll()
  const [post] = posts(f.db)
  assert.deepEqual([post.url, post.state], ['https://x.com/ada/status/5', 'queued'])
  const routes = f.db.prepare('SELECT botId FROM deliveries ORDER BY botId').all().map(r => r.botId)
  assert.deepEqual(routes, [f.discord, f.telegram].sort())
  assert.match(f.api.sent()[0].text, /^Added to the queue: https:\/\/x\.com\/ada\/status\/5$/)

  await f.owner('PATCH', 'telegram-inbox', {mode:'hold'})
  await f.owner('PATCH', 'telegram-inbox', {useFxTwitter:'yes'}, 400)
  f.api.batches.push([dm(ownerChat, 'https://x.com/ada/status/6')])
  await f.inbox.poll()
  assert.equal(posts(f.db)[1].state, 'held')
})

test('an owner who loses administrator access can no longer add posts', async t => {
  const f = await linked(t)
  f.db.prepare('UPDATE accounts SET admin=0 WHERE id=?').run(f.ownerId)
  f.api.batches.push([dm(ownerChat, 'https://x.com/ada/status/7')])
  await f.inbox.poll()
  assert.deepEqual(posts(f.db), [])
  assert.deepEqual(f.api.sent(), [])
})

test('handled updates are confirmed once and survive a restart without repeats', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const f = await linked(t, {}, {db, close:false})
  const first = dm(ownerChat, 'https://x.com/ada/status/10')
  f.api.batches.push([first])
  await f.inbox.poll()
  assert.equal(f.api.calls.find(c => c.method === 'getUpdates').body.offset, first.update_id)

  // A new process continues from the stored offset and skips replays.
  const restarted = await fixture(t, {db, api:telegramApi(), close:false})
  restarted.api.batches.push([first, dm(ownerChat, 'https://x.com/ada/status/11')])
  await restarted.inbox.poll()
  assert.equal(restarted.api.calls[0].body.offset, first.update_id + 1)
  assert.deepEqual(posts(db).map(p => p.url), ['https://fxtwitter.com/ada/status/10', 'https://fxtwitter.com/ada/status/11'])
  assert.equal(restarted.api.sent().length, 1)
})

test('updates that arrive for a disconnected or replaced inbox are discarded', async t => {
  const f = await linked(t)
  const original = f.api.fetch
  f.inbox.fetch = async (url, options) => {
    if (url.endsWith('/getUpdates')) {
      await f.owner('DELETE', 'telegram-inbox')
      return ok([dm(ownerChat, 'https://x.com/ada/status/20')])
    }
    return original(url, options)
  }
  await f.inbox.poll()
  assert.deepEqual(posts(f.db), [])
  assert.equal((await f.owner('GET', 'state')).telegramInbox.connected, false)
  assert.equal(await f.inbox.poll(), 5000)
})

test('provider failures are reported without the token and back off', async t => {
  const f = await linked(t)
  f.api.failures.push(409)
  assert.equal(await f.inbox.poll(), 30_000)
  let view = (await f.owner('GET', 'state')).telegramInbox
  assert.match(view.status, /Another app or a webhook/)
  assert.ok(!view.status.includes(inboxToken))
  f.api.failures.push(401)
  assert.equal(await f.inbox.poll(), 300_000)
  assert.match((await f.owner('GET', 'state')).telegramInbox.status, /rejected this bot token/)
  f.api.batches.push([])
  await f.inbox.poll()
  view = (await f.owner('GET', 'state')).telegramInbox
  assert.deepEqual([view.status, view.statusAt], [null, null])
})

test('the poller stops promptly and never polls without a connected inbox', async t => {
  const f = await workspace(t)
  const idle = f.inbox.start()
  await new Promise(resolve => setTimeout(resolve, 20))
  await idle()
  assert.equal(f.api.calls.length, 0)

  await f.owner('POST', 'telegram-inbox', {token:inboxToken, dedicated:true})
  const stop = f.inbox.start()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(f.api.calls.filter(c => c.method === 'getUpdates').length, 1)
  const started = Date.now()
  await stop()
  assert.ok(Date.now() - started < 1000)
})

test('the server flag can turn the inbox off and it is always off in demo and manual mode', () => {
  const base = {PORT:'3999'}
  assert.equal(runtime(base).telegramInbox, true)
  assert.equal(runtime({...base, RELAY_TELEGRAM_INBOX:'false'}).telegramInbox, false)
  assert.equal(runtime({...base, RELAY_MANUAL_ONLY:'true'}).telegramInbox, false)
  assert.equal(runtime(base, true).telegramInbox, false)
  assert.throws(() => runtime({...base, RELAY_TELEGRAM_INBOX:'off'}))
})
