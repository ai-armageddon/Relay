import assert from 'node:assert/strict'
import test from 'node:test'
import { BotError, checkBot, deleteMessage, sendPost, validateBot } from '../server/bots.js'

const discord = { platform: 'discord', token: 'demo.discord.token', target: '112233445566778899' }
const telegram = { platform: 'telegram', token: '123456:fake_bot_token', target: '-1001234567890' }
const post = {
  id: 'post-1',
  url: 'https://x.com/ada/status/1234',
  authorName: 'Ada',
  handle: 'ada',
  text: 'Hello @everyone <@&123> [label](https://example.org)',
}

function fakeApi(...responses) {
  const calls = []
  async function fetch(url, options) {
    calls.push({ url, ...options, body: options.body && JSON.parse(options.body) })
    return responses.shift()
  }
  return { calls, fetch }
}

test('destination validation accepts only bot configuration and group addresses', () => {
  for (const bot of [discord, telegram, { ...telegram, target: '@relay_group' }]) {
    assert.doesNotThrow(() => validateBot(bot))
  }
  for (const bot of [
    null,
    { ...discord, platform: 'x' },
    { ...discord, target: '../../channels' },
    { ...discord, target: 123456789123456789 },
    { ...discord, token: 'Bot token' },
    { ...telegram, target: '12345' },
    { ...telegram, target: 'group' },
    { ...telegram, token: '123:/getUpdates' },
  ]) {
    assert.throws(() => validateBot(bot))
  }
})

test('Discord checks identity and channel without creating a message', async () => {
  const api = fakeApi(
    Response.json({ username: 'Relay', bot: true }),
    Response.json({ name: 'news', type: 0 }),
  )
  assert.deepEqual(await checkBot(discord, api.fetch), { name: 'Relay', group: 'news' })
  assert.deepEqual(api.calls.map(call => call.url), [
    'https://discord.com/api/v10/users/@me',
    `https://discord.com/api/v10/channels/${discord.target}`,
  ])
  for (const call of api.calls) {
    assert.equal(call.method, 'GET')
    assert.equal(call.headers.Authorization, `Bot ${discord.token}`)
    assert.equal(call.redirect, 'error')
    assert.ok(call.signal instanceof AbortSignal)
  }
})

test('Telegram checks bot and chat, rejecting private chats', async () => {
  const identity = () => Response.json({ ok: true, result: { is_bot: true, username: 'relay_bot' } })
  const api = fakeApi(
    identity(), Response.json({ ok: true, result: { id: -1001234567890, title: 'News', type: 'supergroup' } }),
    identity(), Response.json({ ok: true, result: { type: 'private' } }),
  )
  assert.deepEqual(await checkBot(telegram, api.fetch), { name: 'relay_bot', group: 'News', target: telegram.target })
  assert.deepEqual(api.calls.map(call => call.url.split('/').pop()), ['getMe', 'getChat'])
  assert.deepEqual(api.calls[1].body, { chat_id: telegram.target })
  await assert.rejects(checkBot(telegram, api.fetch), /group or channel/)
})

test('Discord sends only the original X link with no pings and a stable nonce for short retries', async () => {
  const api = fakeApi(Response.json({ id: '123' }), Response.json({ id: '123' }))
  assert.equal(await sendPost(discord, post, api.fetch), '123')
  await sendPost(discord, post, api.fetch)
  const { url, method, body } = api.calls[0]
  assert.equal(url, `https://discord.com/api/v10/channels/${discord.target}/messages`)
  assert.equal(method, 'POST')
  assert.equal(body.content, post.url)
  assert.deepEqual(body.allowed_mentions, { parse: [] })
  assert.equal(body.enforce_nonce, true)
  assert.equal(body.nonce.length, 25)
  assert.equal(body.nonce, api.calls[1].body.nonce)
})

test('Telegram sends only the original X link and selects it for preview', async () => {
  const api = fakeApi(Response.json({ ok: true, result: { message_id: 456 } }))
  assert.equal(await sendPost(telegram, post, api.fetch), '456')
  const { url, method, body } = api.calls[0]
  assert.equal(url, `https://api.telegram.org/bot${telegram.token}/sendMessage`)
  assert.equal(method, 'POST')
  assert.equal(body.chat_id, telegram.target)
  assert.equal(body.parse_mode, undefined)
  assert.equal(body.text, post.url)
  assert.deepEqual(body.link_preview_options, { url: post.url })
})

test('FXTwitter delivery sends only the link to Discord and Telegram', async () => {
  const fxPost = { ...post, url: 'https://fxtwitter.com/ada/status/1234' }
  const api = fakeApi(Response.json({ id: '123' }), Response.json({ ok: true, result: { message_id: 456 } }))
  await sendPost(discord, fxPost, api.fetch)
  await sendPost(telegram, fxPost, api.fetch)
  assert.equal(api.calls[0].body.content, fxPost.url)
  assert.deepEqual(api.calls[0].body.allowed_mentions, { parse: [] })
  assert.equal(api.calls[1].body.text, fxPost.url)
  assert.deepEqual(api.calls[1].body.link_preview_options, { url: fxPost.url })
})

test('manual links are one ordered message with the primary preview and no private note', async () => {
  const links = ['https://github.com/example/repo#install', 'https://docs.example.org/start?a=1&b=2']
  for (const url of ['https://example.org/demo', post.url]) {
    const item = { ...post, url, links }
    const api = fakeApi(Response.json({ id: '123' }), Response.json({ ok: true, result: { message_id: 456 } }))
    await sendPost(discord, item, api.fetch)
    await sendPost(telegram, item, api.fetch)
    assert.equal(api.calls.length, 2)
    const message = [url, ...links].join('\n')
    assert.equal(api.calls[0].body.content, message)
    assert.deepEqual(api.calls[0].body.allowed_mentions, { parse: [] })
    assert.equal(api.calls[1].body.text, message)
    assert.deepEqual(api.calls[1].body.link_preview_options, { url })
    assert.equal(api.calls[1].body.parse_mode, undefined)
  }
})

test('long captured text is omitted entirely in both link modes', async () => {
  const api = fakeApi(Response.json({ id: '1' }), Response.json({ ok: true, result: { message_id: 2 } }))
  const longPost = { ...post, text: '🌋'.repeat(5000) }
  await sendPost(discord, longPost, api.fetch)
  const fxPost = { ...longPost, url: 'https://fxtwitter.com/ada/status/1234' }
  await sendPost(telegram, fxPost, api.fetch)
  assert.equal(api.calls[0].body.content, longPost.url)
  assert.equal(api.calls[1].body.text, fxPost.url)
})

test('HTTP, network and malformed responses never expose tokens or count as deliveries', async () => {
  for (const fetch of [
    async url => { throw new Error(url) },
    async url => Response.json({ ok: false, description: url, error_code: 400 }),
    async url => Response.json({ description: url }, { status: 401 }),
    async url => new Response(url, { status: 502 }),
    async () => Response.json({ ok: true, result: {} }),
  ]) {
    await assert.rejects(sendPost(telegram, post, fetch), error => {
      assert.match(error.message, /Telegram/)
      assert.ok(!error.message.includes(telegram.token))
      return true
    })
  }
  await assert.rejects(sendPost(discord, post, async () => Response.json({})), /did not confirm/)
})

test('rate-limit hints use seconds rounded up, including from non-JSON responses', async () => {
  for (const [bot, response, delay] of [
    [discord, Response.json({ retry_after: 1.3 }, { status: 429 }), 2],
    [telegram, Response.json({ ok: false, error_code: 429, parameters: { retry_after: 17 } }), 17],
    [discord, new Response('Slow down', { status: 429, headers: { 'Retry-After': '90' } }), 90],
  ]) {
    await assert.rejects(sendPost(bot, post, async () => response), { retryAfterSeconds: delay })
  }
})

test('Discord deletes one exact message without losing ID precision or sending a body', async () => {
  const api = fakeApi(new Response(null, {status:204}))
  const id = '1234567890123456789'
  assert.equal(await deleteMessage(discord, id, api.fetch), true)
  assert.equal(api.calls.length, 1)
  const [call] = api.calls
  assert.equal(call.url, `https://discord.com/api/v10/channels/${discord.target}/messages/${id}`)
  assert.equal(call.method, 'DELETE')
  assert.equal(call.headers.Authorization, `Bot ${discord.token}`)
  assert.equal(call.body, undefined)
  assert.equal(call.redirect, 'error')
})

test('Telegram deletes the message by its saved numeric chat and message IDs, including in topics', async () => {
  const api = fakeApi(Response.json({ok:true, result:true}))
  assert.equal(await deleteMessage({...telegram,threadId:42}, '456', api.fetch), true)
  assert.equal(api.calls.length, 1)
  const [call] = api.calls
  assert.equal(call.url, `https://api.telegram.org/bot${telegram.token}/deleteMessage`)
  assert.equal(call.method, 'POST')
  assert.deepEqual(call.body, {chat_id:telegram.target, message_id:456})
  assert.equal(call.redirect, 'error')
})

test('deletion requires unambiguous stored IDs before contacting the provider', async () => {
  const api = fakeApi()
  for (const bot of [discord, telegram]) {
    for (const id of [null, 123, '0', '-2', '001', '2.5', '1/other', '1'.repeat(21)]) {
      await assert.rejects(deleteMessage(bot, id, api.fetch), BotError)
    }
  }
  await assert.rejects(deleteMessage(telegram, '2147483648', api.fetch), BotError)
  await assert.rejects(deleteMessage({...telegram,target:'@reassigned'}, '12', api.fetch), BotError)
  await assert.rejects(deleteMessage({...discord,target:'../123'}, '12', api.fetch), BotError)
  assert.equal(api.calls.length, 0)
})

test('deletion fails closed on missing confirmations, masks secrets and does not retry', async () => {
  for (const [bot, response, expected] of [
    [discord, Response.json({id:'123'}), /did not confirm/],
    [discord, Response.json({message:discord.token},{status:404}), /could not delete/],
    [telegram, Response.json({ok:true,result:false}), /did not confirm/],
    [telegram, Response.json({ok:true,result:1}), /did not confirm/],
    [telegram, Response.json({ok:false,description:telegram.token,error_code:400}), /48 hours/],
    [telegram, Response.json({description:telegram.token},{status:403}), /could not delete/],
    [telegram, new Response(null,{status:204}), /did not confirm/],
    [telegram, Response.json({parameters:{retry_after:9}},{status:429}), /rate limit/],
  ]) {
    const api = fakeApi(response)
    await assert.rejects(deleteMessage(bot, '123', api.fetch), error => {
      assert.ok(error instanceof BotError)
      assert.match(error.message, expected)
      assert.ok(!error.message.includes(bot.token))
      if (response.status === 429) assert.equal(error.retryAfterSeconds, 9)
      return true
    })
    assert.equal(api.calls.length, 1)
  }
  await assert.rejects(deleteMessage(telegram, '123', async url => { throw new Error(url) }), error =>
    error instanceof BotError && !error.message.includes(telegram.token))
})
