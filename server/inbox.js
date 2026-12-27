import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { BotError, checkIdentity, telegramCall } from './bots.js'
import { seal, unseal } from './destinations.js'

const linkLifetime = 15 * 60_000
const maxLinks = 10
const digest = value => createHash('sha256').update(value).digest()
const fail = (status, message) => { throw Object.assign(new Error(message), {status}) }
const help = 'Send me a link to a post on X and I’ll add it to Relay. A message can include up to 10 links. With a single link, any other text in the message is saved as the post’s text.'

// Telegram marks bare domains as links. Only http(s) addresses can become posts.
function candidates(message) {
  const text = typeof message.text === 'string' ? message.text : typeof message.caption === 'string' ? message.caption : ''
  const entities = Array.isArray(message.entities) ? message.entities : Array.isArray(message.caption_entities) ? message.caption_entities : []
  const found = []
  const spans = []
  for (const entity of entities) {
    if (entity?.type === 'url' && Number.isInteger(entity.offset) && Number.isInteger(entity.length) && entity.length > 0) {
      // Entity offsets count UTF-16 code units, the same as String#slice.
      found.push(text.slice(entity.offset, entity.offset + entity.length))
      spans.push([entity.offset, entity.offset + entity.length])
    } else if (entity?.type === 'text_link' && typeof entity.url === 'string') found.push(entity.url)
  }
  if (!found.length) {
    for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>]+/gi)) {
      found.push(match[0])
      spans.push([match.index, match.index + match[0].length])
    }
  }
  let note = text
  for (const [start, end] of spans.sort((a, b) => b[0] - a[0])) note = note.slice(0, start) + ' ' + note.slice(end)
  note = note.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  return {text, links:found.map(value => /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'https://' + value), note}
}

// Mirror the extension's default: FXTwitter renders a richer preview in both apps.
function preferred(link, useFxTwitter) {
  if (!useFxTwitter) return link
  try {
    const url = new URL(link)
    if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname)) {
      url.hostname = 'fxtwitter.com'
      return url.href
    }
  } catch {}
  return link
}

const shorten = value => value.length > 100 ? value.slice(0, 99) + '…' : value
const displayName = from => typeof from.username === 'string' && /^\w{1,32}$/.test(from.username) ? '@' + from.username
  : typeof from.first_name === 'string' ? from.first_name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64) || 'Telegram user' : 'Telegram user'

// A private bot chat that lets the owner add posts from Telegram. Relay must be
// the only reader of the bot's updates: confirming them discards them for others.
export class TelegramInbox {
  constructor(queue, { fetch: fetchImpl, identity, enabled = false } = {}) {
    this.queue = queue
    this.db = queue.db
    this.accounts = queue.accounts
    this.fetch = fetchImpl ?? fetch
    this.identity = identity ?? (bot => checkIdentity(bot, this.fetch))
    this.enabled = enabled
    this.db.exec(`CREATE TABLE IF NOT EXISTS telegram_inbox (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      generation TEXT NOT NULL,
      accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      botName TEXT NOT NULL,
      providerId TEXT NOT NULL,
      secret BLOB NOT NULL,
      mode TEXT NOT NULL,
      useFxTwitter INTEGER NOT NULL,
      telegramUserId TEXT,
      telegramName TEXT,
      linkDigest BLOB,
      linkExpires INTEGER,
      nextUpdate INTEGER NOT NULL DEFAULT 0,
      status TEXT,
      statusAt INTEGER,
      createdAt INTEGER NOT NULL
    )`)
  }

  row() {
    return this.db.prepare('SELECT * FROM telegram_inbox WHERE id=1').get() ?? null
  }

  usesBot(token) {
    const row = this.row()
    if (!row || typeof token !== 'string') return false
    // A rotated Telegram token retains its numeric bot ID.
    return row.providerId === token.trim().split(':')[0] || unseal(row.secret,this.queue.key) === token.trim()
  }

  requireAdmin(actor) {
    if (!actor?.admin || !this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND admin=1').get(actor.id)) {
      fail(403, 'Administrator access required.')
    }
  }

  // Re-read the role for every message. A link never outlives administrator access.
  owner(row) {
    const account = this.db.prepare('SELECT id,username,admin FROM accounts WHERE id=? AND admin=1').get(row.accountId)
    return account ? {id:account.id, username:account.username, admin:true} : null
  }

  settings(input, current) {
    const mode = input.mode === undefined ? current.mode : input.mode
    const useFxTwitter = input.useFxTwitter === undefined ? current.useFxTwitter : input.useFxTwitter
    if (!['hold', 'auto'].includes(mode)) fail(400, 'Choose whether Telegram posts start on hold or in the queue.')
    if (typeof useFxTwitter !== 'boolean') fail(400, 'Choose whether to use FXTwitter links.')
    return {mode, useFxTwitter}
  }

  view() {
    const row = this.row()
    if (!row) return {enabled:this.enabled, connected:false}
    const now = Date.now()
    return {
      enabled:this.enabled, connected:true, bot:row.botName, mode:row.mode, useFxTwitter:!!row.useFxTwitter,
      linked:row.telegramUserId !== null, telegramName:row.telegramName, status:row.status, statusAt:row.statusAt,
      linkExpiresAt:row.linkDigest && row.linkExpires > now ? row.linkExpires : null,
    }
  }

  newLink(botName) {
    const code = randomBytes(24).toString('base64url')
    const expiresAt = Date.now() + linkLifetime
    return {code, expiresAt, link:{linkUrl:'https://t.me/' + botName + '?start=' + code, expiresAt}}
  }

  async connect(actor, body) {
    this.requireAdmin(actor)
    if (this.queue.demo) fail(403, 'The demo can’t connect a Telegram inbox.')
    if (body.dedicated !== true) fail(400, 'Confirm that no other app reads this bot’s updates.')
    const {mode, useFxTwitter} = this.settings(body, {mode:'hold', useFxTwitter:true})
    let token
    if (body.accountId !== undefined) {
      if (body.token !== undefined) fail(400, 'Choose a saved bot or enter a token, not both.')
      const account = this.queue.destinations.account(body.accountId)
      if (account.platform !== 'telegram') fail(400, 'Choose a Telegram bot.')
      token = unseal(account.secret, this.queue.key)
    } else token = typeof body.token === 'string' ? body.token.trim() : ''
    if (this.row()) fail(409, 'Disconnect the current Telegram inbox first.')
    let me
    try {
      me = await this.identity({platform:'telegram', token})
      // A webhook means another service already receives this bot's messages.
      const hook = await telegramCall(token, 'getWebhookInfo', undefined, this.fetch)
      if (hook?.url !== '') throw new BotError('This bot sends its updates to a webhook. Connect a bot that only Relay reads.')
    } catch (error) {
      fail(400, error instanceof BotError ? error.message : 'Could not verify this Telegram bot.')
    }
    if (typeof me?.name !== 'string' || !/^[A-Za-z0-9_]{5,32}$/.test(me.name) || !me.providerId) fail(400, 'Could not verify this Telegram bot.')
    const {code, expiresAt, link} = this.newLink(me.name)
    this.queue.atomic(() => {
      if (this.row()) fail(409, 'Disconnect the current Telegram inbox first.')
      this.db.prepare(`INSERT INTO telegram_inbox (id,generation,accountId,botName,providerId,secret,mode,useFxTwitter,
        linkDigest,linkExpires,createdAt) VALUES (1,?,?,?,?,?,?,?,?,?,?)`)
        .run(randomUUID(), actor.id, me.name, me.providerId, seal(token, this.queue.key), mode, +useFxTwitter, digest(code), expiresAt, Date.now())
      this.accounts.record(actor, 'telegram-inbox.connected', {bot:me.name, mode})
    })
    return {bot:me.name, ...link}
  }

  createLink(actor) {
    this.requireAdmin(actor)
    const row = this.row()
    if (!row) fail(404, 'Connect a Telegram inbox first.')
    const {code, expiresAt, link} = this.newLink(row.botName)
    this.queue.atomic(() => {
      this.db.prepare('UPDATE telegram_inbox SET linkDigest=?,linkExpires=? WHERE generation=?').run(digest(code), expiresAt, row.generation)
      this.accounts.record(actor, 'telegram-inbox.link-created', {bot:row.botName})
    })
    return link
  }

  update(actor, body) {
    this.requireAdmin(actor)
    const row = this.row()
    if (!row) fail(404, 'Connect a Telegram inbox first.')
    const {mode, useFxTwitter} = this.settings(body, {mode:row.mode, useFxTwitter:!!row.useFxTwitter})
    this.queue.atomic(() => {
      this.db.prepare('UPDATE telegram_inbox SET mode=?,useFxTwitter=? WHERE generation=?').run(mode, +useFxTwitter, row.generation)
      this.accounts.record(actor, 'telegram-inbox.updated', {mode, useFxTwitter})
    })
  }

  disconnect(actor) {
    this.requireAdmin(actor)
    this.queue.atomic(() => {
      const row = this.row()
      if (!row) fail(404, 'No Telegram inbox is connected.')
      this.db.prepare('DELETE FROM telegram_inbox WHERE id=1').run()
      this.accounts.record(actor, 'telegram-inbox.disconnected', {bot:row.botName})
    })
  }

  // Returns the replies to send. Anyone other than the linked owner, and every
  // group or channel update, is ignored without an answer.
  handle(update, row) {
    const message = update?.message
    const from = message?.from
    if (!message || message.chat?.type !== 'private' || !Number.isSafeInteger(from?.id) || from.id <= 0 ||
        from.is_bot !== false || message.chat.id !== from.id) return []
    const sender = String(from.id)
    const reply = text => ({chat:message.chat.id, message:message.message_id, text})
    const {text, links, note} = candidates(message)
    const command = text.trim().match(/^\/(start|help)(?:@\w+)?(?:\s+(\S+))?$/i)
    const code = command?.[1].toLowerCase() === 'start' && command[2]
    if (code && /^[A-Za-z0-9_-]{32}$/.test(code) && row.linkDigest && row.linkExpires > Date.now() &&
        timingSafeEqual(digest(code), row.linkDigest)) {
      const owner = this.owner(row)
      if (!owner) return []
      const name = displayName(from)
      this.db.prepare(`UPDATE telegram_inbox SET telegramUserId=?,telegramName=?,linkDigest=NULL,linkExpires=NULL
        WHERE generation=?`).run(sender, name, row.generation)
      this.accounts.record(owner, 'telegram-inbox.linked', {telegram:name}, 'telegram')
      return [reply('Connected to Relay as ' + owner.username + '. ' + help)]
    }
    if (row.telegramUserId !== sender) return []
    const owner = this.owner(row)
    if (!owner) return []
    if (command || !links.length) return [reply(help)]
    const lines = []
    const seen = new Set()
    for (const link of links.slice(0, maxLinks)) {
      const url = preferred(link, !!row.useFxTwitter)
      try {
        const {post} = this.queue.add({url, text:links.length === 1 ? note : '', hold:row.mode === 'hold'}, owner.id)
        this.accounts.record(owner, 'post.added', this.queue.postDetail(post.id), 'telegram')
        lines.push((post.state === 'held' ? 'Saved on hold: ' : 'Added to the queue: ') + this.queue.post(post.id).url)
      } catch (error) {
        if (!error.status) throw error
        const key = shorten(link)
        if (seen.has(key)) continue
        seen.add(key)
        lines.push(error.status === 409 ? 'Already in Relay: ' + key : error.status === 400 ? 'Not a link to a post on X: ' + key : error.message)
      }
    }
    if (links.length > maxLinks) lines.push('Only the first ' + maxLinks + ' links were checked.')
    return [reply(lines.join('\n'))]
  }

  setStatus(generation, status) {
    this.db.prepare('UPDATE telegram_inbox SET status=?,statusAt=? WHERE generation=? AND status IS NOT ?')
      .run(status, status === null ? null : Date.now(), generation, status)
  }

  // One long-poll cycle. Returns how long to wait before the next one.
  async poll(signal) {
    const row = this.enabled && this.row()
    if (!row) return 5000
    const token = unseal(row.secret, this.queue.key)
    const started = Date.now()
    let updates
    try {
      updates = await telegramCall(token, 'getUpdates', {...(row.nextUpdate > 0 && {offset:row.nextUpdate}), timeout:25},
        this.fetch, {timeout:35_000, signal})
      if (!Array.isArray(updates)) throw new BotError('Telegram did not return an update list.')
    } catch (error) {
      if (signal?.aborted) return 0
      return this.failure(row, error)
    }
    for (const update of updates) {
      const current = this.row()
      // Reconnected or disconnected during the request. Leave these for no one.
      if (!current || current.generation !== row.generation) return 0
      if (!Number.isSafeInteger(update?.update_id) || update.update_id < current.nextUpdate) continue
      let replies = []
      try {
        replies = this.handle(update, current)
      } catch (error) {
        console.error('Telegram inbox skipped an update', error.code || error.name)
      }
      // Confirm each update once it is handled, so a restart never adds it twice.
      this.db.prepare('UPDATE telegram_inbox SET nextUpdate=? WHERE generation=?').run(update.update_id + 1, row.generation)
      for (const {chat, message, text} of replies) {
        await telegramCall(token, 'sendMessage', {
          chat_id:chat, text:text.slice(0, 4000), link_preview_options:{is_disabled:true},
          ...(Number.isSafeInteger(message) && {reply_parameters:{message_id:message, allow_sending_without_reply:true}}),
        }, this.fetch, {signal}).catch(() => {})
      }
    }
    this.setStatus(row.generation, null)
    return updates.length || Date.now() - started > 5000 ? 0 : 1000
  }

  failure(row, error) {
    const status = error.providerStatus
    let message = 'The Telegram inbox could not reach Telegram. Relay will retry.'
    let wait = 15_000
    if (status === 409) {
      message = 'Another app or a webhook is reading this bot’s updates. Relay keeps retrying. Stop the other reader or connect a dedicated bot.'
      wait = 30_000
    } else if (status === 401 || status === 404) {
      message = 'Telegram rejected this bot token. Disconnect the inbox and connect it again with the current token.'
      wait = 300_000
    } else if (status === 429) {
      message = 'Telegram rate limit reached. Relay will retry.'
      wait = (error.retryAfterSeconds ?? 30) * 1000
    } else if (!(error instanceof BotError)) console.error('Telegram inbox request failed', error.code || error.name)
    this.setStatus(row.generation, message)
    return wait
  }

  start() {
    let stopped = false
    const controller = new AbortController()
    const running = (async () => {
      while (!stopped) {
        let wait
        try {
          wait = await this.poll(controller.signal)
        } catch (error) {
          console.error('Telegram inbox stopped a cycle', error.code || error.name)
          wait = 30_000
        }
        if (!stopped && wait) await sleep(wait, undefined, {signal:controller.signal}).catch(() => {})
      }
    })()
    return async () => {
      stopped = true
      controller.abort()
      await running
    }
  }
}
