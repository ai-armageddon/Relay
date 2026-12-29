import { createHash } from 'node:crypto'
import { linkMessage } from './links.js'

// Only errors written by this adapter are suitable for display. Fetch errors,
// Telegram URLs and response descriptions may contain credentials.
export class BotError extends Error {}

function validateTelegramToken(token) {
  if (typeof token !== 'string' || !/^[1-9]\d{0,19}:[A-Za-z0-9_-]{1,256}$/.test(token)) {
    throw new BotError('Enter the bot token from Telegram’s BotFather.')
  }
}

function validateIdentity({ platform, token }) {
  if (platform === 'telegram') return validateTelegramToken(token)
  if (platform !== 'discord') throw new BotError('Choose Discord or Telegram.')
  if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/.test(token)) {
    throw new BotError('Enter the raw Discord bot token without the Bot prefix.')
  }
}

const discordId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)

function topicId(value) {
  if (value == null || value === '') return null
  const text = typeof value === 'string' ? value.trim() : value
  if ((typeof text !== 'number' && typeof text !== 'string') ||
      !/^[1-9]\d{0,9}$/.test(text) || Number(text) > 2147483647) {
    throw new BotError('Enter a positive numeric Telegram topic ID.')
  }
  return Number(text)
}

// Only the provider can authenticate a token. Reject mistakes and unsafe URL or
// header characters locally before making any requests.
export function validateBot(bot) {
  const { platform, target, threadId } = bot ?? {}
  validateIdentity(bot ?? {})
  const topic = topicId(threadId)
  if (platform === 'discord') {
    if (topic != null) throw new BotError('Topic IDs apply only to Telegram forum groups.')
    if (!discordId(target)) {
      throw new BotError('Enter a Discord channel ID or channel link.')
    }
  } else if (typeof target !== 'string' || !(/^-[1-9]\d{0,15}$/.test(target) && chatId(Number(target))) &&
      !/^@[A-Za-z0-9_]{1,32}$/.test(target)) {
    throw new BotError('Enter a negative Telegram group ID or a public @username.')
  }
}

function providerError(service, status, retryAfter) {
  if (status === 429) {
    const error = new BotError(`${service} rate limit reached. Try again later.`)
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds > 0) error.retryAfterSeconds = Math.ceil(seconds)
    return error
  }
  if (status === 401) return new BotError(`${service} rejected this bot token.`)
  if (status === 403) return new BotError(`Check that the ${service} bot can view and post in this destination.`)
  if (status === 400 || status === 404) return new BotError(`Check the ${service} bot token and destination ID.`)
  return new BotError(`${service} did not confirm the request. Check the destination before retrying.`)
}

async function request(bot, path, body, fetchImpl, { timeout = 12_000, signal, method = body ? 'POST' : 'GET' } = {}) {
  const discord = bot.platform === 'discord'
  const service = discord ? 'Discord' : 'Telegram'
  const url = discord
    ? `https://discord.com/api/v10/${path}`
    : `https://api.telegram.org/bot${bot.token}/${path}`
  const headers = {}
  if (discord) {
    headers.Authorization = `Bot ${bot.token}`
    headers['User-Agent'] = 'DiscordBot (http://localhost:3912, 1.0) Relay'
  }
  if (body) headers['Content-Type'] = 'application/json'

  let response
  let data
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    })
    // Discord confirms a single deletion with an empty 204 response.
    if (method === 'DELETE' && response.status === 204) return true
    data = await response.json().catch(() => null)
  } catch {
    // Network exceptions may contain Telegram's token-bearing request URL.
    throw new BotError(`Could not reach ${service}. Check the destination before retrying.`)
  }

  if (!response.ok || !data || method === 'DELETE' || (!discord && data.ok !== true)) {
    const status = response.ok ? data?.error_code : response.status
    const retryAfter = data?.parameters?.retry_after ?? data?.retry_after ?? response.headers.get('retry-after')
    let error
    if (path === 'getUpdates' && status === 409) {
      error = new BotError('Another service is receiving bot updates. Enter the chat ID manually or use a dedicated bot.')
    } else if (path === 'sendMessage' && body?.message_thread_id && (status === 400 || status === 404)) {
      error = new BotError('Telegram rejected this topic. Check the group, topic ID and posting permissions.')
    } else if ((method === 'DELETE' || path === 'deleteMessage') && [400,403,404].includes(status)) {
      error = new BotError(`${service} could not delete the message. Check that it still exists and the bot can delete it.` +
        (discord ? '' : ' Telegram only allows deletion within 48 hours.'))
    } else error = providerError(service, status, retryAfter)
    // Only the numeric status is kept. Provider descriptions may echo request details.
    if (Number.isInteger(status)) error.providerStatus = status
    throw error
  }
  return discord ? data : data.result
}

// For the private Telegram inbox: a validated token and an explicit method only.
export function telegramCall(token, method, body, fetchImpl = fetch, {timeout,signal} = {}) {
  validateTelegramToken(token)
  if (!['getMe','getWebhookInfo','getUpdates','sendMessage'].includes(method)) throw new BotError('Unsupported Telegram request.')
  return request({platform:'telegram', token}, method, body, fetchImpl, {timeout,signal})
}

const supportedChats = new Set(['group','supergroup','channel'])
const chatId = value => Number.isSafeInteger(value) && value < 0

// Process only the immediate chat of a group/channel update. Never copy entire
// objects, sender details, nested forwarded messages, titles or update IDs.
function chatChoices(updates) {
  const seen = new Set()
  const chats = []
  function remember(id, type, unavailable) {
    if (!chatId(id) || !supportedChats.has(type) || seen.has(id)) return
    seen.add(id)
    if (!unavailable) chats.push({id:String(id),type})
  }
  for (const update of updates.slice(0,100).reverse()) {
    const membership = update?.my_chat_member
    const event = membership ?? update?.message ?? update?.channel_post ?? update?.edited_message ?? update?.edited_channel_post
    const chat = event?.chat
    if (!chatId(chat?.id) || !supportedChats.has(chat.type)) continue
    if (chatId(event.migrate_to_chat_id)) {
      seen.add(chat.id)
      remember(event.migrate_to_chat_id,'supergroup',false)
      continue
    }
    if (chatId(event.migrate_from_chat_id)) seen.add(event.migrate_from_chat_id)
    const member = membership?.new_chat_member
    remember(chat.id,chat.type,member?.status === 'left' || member?.status === 'kicked' || member?.is_member === false)
  }
  return chats
}

function discoveryBot(token, dedicated) {
  if (dedicated !== true) throw new BotError('Confirm this bot has no other update reader before looking for chats or topics.')
  const bot = {platform:'telegram', token:typeof token === 'string' ? token.trim() : ''}
  validateTelegramToken(bot.token)
  return bot
}

async function pendingUpdates(bot, fetchImpl) {
  const hook = await request(bot, 'getWebhookInfo', undefined, fetchImpl)
  if (hook?.url !== '') {
    throw new BotError('Relay could not confirm this bot is free of webhooks. Keep the existing integration and enter the ID manually.')
  }
  // One explicit, non-blocking read. Supplying offset could acknowledge or
  // discard updates. Supplying allowed_updates would change provider settings.
  const updates = await request(bot, 'getUpdates', {limit:100,timeout:0}, fetchImpl)
  if (!Array.isArray(updates)) throw new BotError('Telegram did not return an update list. Enter the ID manually.')
  return updates
}

export async function discoverTelegramChats({token, dedicated}, fetchImpl = fetch) {
  const updates = await pendingUpdates(discoveryBot(token,dedicated),fetchImpl)
  return {chats:chatChoices(updates), limited:updates.length >= 100}
}

function directoryName(value) {
  if (typeof value !== 'string' || value.length > 256 || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return
  return value.trim() || undefined
}

// The guild ID comes from a verified Discord channel. The name is optional:
// losing access to the guild overview must not break an existing destination.
export async function discordGuildName({token,guildId},fetchImpl=fetch) {
  const bot={platform:'discord',token}
  validateIdentity(bot)
  if (!discordId(guildId)) throw new BotError('Choose a verified Discord server.')
  try {
    const guild=await request(bot,'guilds/'+guildId,undefined,fetchImpl,{timeout:4000})
    if (guild?.id===guildId) return directoryName(guild.name)
  } catch (error) {
    if (!(error instanceof BotError)) throw error
  }
}

// The Bot API has no complete topic directory. Inspect only topic events in
// this chat, in update order so that a rename or reopen supersedes an old one.
export async function discoverTelegramTopics({token, target, dedicated}, fetchImpl = fetch) {
  const bot = discoveryBot(token,dedicated)
  const id = typeof target === 'string' && Number(target)
  if (!chatId(id) || String(id) !== target) throw new BotError('Choose a connected Telegram group by its numeric ID.')
  const chat = await request(bot, 'getChat', {chat_id:target}, fetchImpl)
  const title = directoryName(chat?.title)
  if (!title || chat.id !== id || chat.type !== 'supergroup' || chat.is_forum !== true) {
    throw new BotError('Choose a Telegram supergroup with forum topics enabled.')
  }
  const updates = await pendingUpdates(bot,fetchImpl)
  const topics = new Map()
  const inForum = m => m?.chat?.id === id && m.chat.type === 'supergroup' && m.chat.is_forum !== false
  const service = object => object && typeof object === 'object' && !Array.isArray(object)
  for (const update of updates.slice(0,100)) {
    const message = update?.message ?? update?.edited_message
    if (!inForum(message)) continue
    const {forum_topic_created:created,forum_topic_edited:edited,forum_topic_closed:closed,forum_topic_reopened:reopened} = message
    if (message.is_topic_message !== true && ![created,edited,closed,reopened].some(service)) continue
    // Only the creation message itself has a message ID equal to the topic
    // ID. General (1) is already addressed by the parent chat.
    const threadId = message.message_thread_id ?? (directoryName(created?.name) && message.message_id)
    if (!Number.isInteger(threadId) || threadId <= 1 || threadId > 2147483647) continue
    const topic = topics.get(threadId) ?? {threadId}
    const name = directoryName(edited?.name ?? created?.name)
    if (name) topic.name = name
    // A direct command can reference the topic's creation message. Only use
    // its original name as a fallback for the same verified thread and chat.
    const root = message.reply_to_message
    if (!topic.name && inForum(root) && root.message_id === threadId) {
      const original = directoryName(root.forum_topic_created?.name)
      if (original) topic.name = original
    }
    if (service(closed)) topic.closed = true
    if (service(reopened)) delete topic.closed
    topics.set(threadId,topic)
  }
  return {title,topics:[...topics.values()],limited:updates.length >= 100}
}

// Resolve the guild from a saved channel, never from a client-supplied server
// ID. Discord lists visible guild channels here, excluding threads. Sending
// still requires the bot's posting permission at delivery time.
export async function discoverDiscordChannels({token, target}, fetchImpl = fetch) {
  const bot = {platform:'discord',token,target}
  validateBot(bot)
  const source = await request(bot,'channels/'+target,undefined,fetchImpl)
  const guildId = source.guild_id
  if (source.id !== target || !discordId(guildId)) throw new BotError('Could not confirm the Discord server for this channel.')
  const list = await request(bot,'guilds/'+guildId+'/channels',undefined,fetchImpl)
  if (!Array.isArray(list)) throw new BotError('Discord did not return a channel list.')
  const categories = new Map()
  const channels = new Map()
  for (const item of list) {
    if (!discordId(item?.id) || (item.guild_id !== undefined && item.guild_id !== guildId)) continue
    const name = directoryName(item.name)
    if (!name) continue
    if (item.type === 4) categories.set(item.id,name)
    if ([0,5].includes(item.type) && !channels.has(item.id)) {
      channels.set(item.id,{id:item.id,name,parent:item.parent_id})
    }
  }
  return {guildId,channels:[...channels.values()].map(({id,name,parent}) =>
    ({id,name,...(categories.has(parent) && {category:categories.get(parent)})}))}
}

// t.me links are parsed locally, never fetched. A topic root ends in its ID.
// For a linked message use the path's thread component or the thread query
// parameter, never the message ID as a substitute for an explicit thread.
function telegramLink(target) {
  const invalid = () => { throw new BotError('Use a Telegram group or topic link without an invitation, comment or reply.') }
  const match = target.match(/^(?:https:\/\/)?t\.me\/(c\/[1-9]\d{0,12}|[A-Za-z][A-Za-z0-9_]{3,31})(?:\/([1-9]\d{0,9})(?:\/([1-9]\d{0,9}))?)?\/?(?:\?([^#\s]+))?$/i)
  if (!match) invalid()
  const [, address, first, second, query] = match
  const internal = address.includes('/')
  if ((internal && !first) || /^(joinchat|addlist|share|proxy|login|addstickers|addemoji|boost|invoice|contact|resolve)$/i.test(address)) invalid()
  // Telegram's channel namespace is an arithmetic offset. A "-100" prefix
  // only gives the same answer for ten-digit internal IDs.
  if (internal && Number(address.slice(2)) > 997852516352) invalid()
  const chat = internal ? String(-1000000000000 - Number(address.slice(2))) : '@' + address
  const firstId = topicId(first)
  if (second) topicId(second) // Validate the message ID before ignoring it.
  let fromQuery = null
  if (query) {
    if (!first) invalid()
    for (const part of query.split('&')) {
      if (part === 'single') continue
      if (fromQuery != null || !/^thread=[1-9]\d{0,9}$/.test(part)) invalid()
      fromQuery = topicId(part.slice(7))
    }
  }
  if (second && fromQuery != null && firstId !== fromQuery) invalid()
  return { target:chat, threadId:fromQuery ?? firstId }
}

function normalizeDestination(input) {
  const platform = input?.platform
  const token = typeof input?.token === 'string' ? input.token.trim() : ''
  let target = typeof input?.target === 'string' ? input.target.trim() : ''
  let threadId = topicId(input?.threadId)
  // Parse links locally. Only IDs can reach the channel endpoints below.
  if (platform === 'discord') {
    const link = target.match(/^https:\/\/discord\.com\/channels\/[1-9]\d{0,19}\/([1-9]\d{0,19})\/?$/i)
    if (link) target = link[1]
  } else if (platform === 'telegram') {
    if (chatId(input.target)) target = String(input.target)
    if (/^(?:https:\/\/)?t\.me\//i.test(target)) {
      const link = telegramLink(target)
      if (link.threadId != null && threadId != null && threadId !== link.threadId) {
        throw new BotError('The topic ID does not match the Telegram link.')
      }
      target = link.target
      threadId ??= link.threadId
    }
  }
  return {platform,token,target,threadId}
}

async function identity(bot, fetchImpl) {
  const discord = bot.platform === 'discord'
  const service = discord ? 'Discord' : 'Telegram'
  const me = await request(bot, discord ? 'users/@me' : 'getMe', undefined, fetchImpl)
  if ((discord ? me?.bot : me?.is_bot) !== true || typeof me.username !== 'string' || !me.username.trim()) {
    throw new BotError(`Use a ${service} bot account.`)
  }
  if (me.id == null) return {name:me.username}
  if (!(typeof me.id === 'string' || Number.isSafeInteger(me.id)) || !/^[1-9]\d{0,19}$/.test(me.id)) {
    throw new BotError(`Could not verify the ${service} bot identity.`)
  }
  return {name:me.username,providerId:String(me.id)}
}

export async function checkIdentity(input, fetchImpl = fetch) {
  const bot = {platform:input?.platform,token:typeof input?.token === 'string' ? input.token.trim() : ''}
  validateIdentity(bot)
  const result = await identity(bot,fetchImpl)
  if (!result.providerId) throw new BotError('Could not verify the bot account ID.')
  return result
}

// Read-only checks verify identity and group visibility. Posting still requires
// the bot to retain send permission at delivery time.
export async function checkBot(input, fetchImpl = fetch) {
  const bot = normalizeDestination(input)
  validateBot(bot)
  const me = await identity(bot, fetchImpl)
  if (bot.platform === 'discord') {
    const channel = await request(bot, `channels/${bot.target}`, undefined, fetchImpl)
    if ((channel.id!=null && channel.id!==bot.target) ||
        typeof channel.name !== 'string' || !channel.name || ![0, 5, 10, 11, 12].includes(channel.type)) {
      throw new BotError('Choose a Discord text channel, announcement channel or thread.')
    }
    const guildId=channel.id===bot.target && discordId(channel.guild_id) ? channel.guild_id : null
    return { ...me, group:channel.name, ...(guildId && {guildId}), ...(bot.target !== input.target && {target:bot.target}) }
  }
  const chat = await request(bot, 'getChat', { chat_id: bot.target }, fetchImpl)
  if (typeof chat?.title !== 'string' || !chat.title || !chatId(chat.id) || !supportedChats.has(chat.type) ||
      (bot.target.startsWith('-') && bot.target !== String(chat.id))) {
    throw new BotError('Choose a Telegram group or channel.')
  }
  if (bot.threadId != null && (chat.type !== 'supergroup' || chat.is_forum !== true)) {
    throw new BotError('Choose a Telegram forum supergroup for a topic destination.')
  }
  return { ...me, group: chat.title, target: String(chat.id), ...(bot.threadId != null && {threadId:bot.threadId}),
    ...(bot.threadId == null && chat.type === 'supergroup' && chat.is_forum === true && {forum:true}) }
}

export async function sendPost(bot, post, fetchImpl = fetch) {
  validateBot(bot)
  const text = linkMessage(post)
  if (bot.platform === 'discord') {
    // Discord can suppress duplicate creates after a short-lived network failure.
    const nonce = createHash('sha256').update(`${bot.target}/${post.id}`).digest('hex').slice(0, 25)
    const sent = await request(bot, `channels/${bot.target}/messages`, {
      content: text,
      allowed_mentions: { parse: [] },
      nonce,
      enforce_nonce: true,
    }, fetchImpl)
    if (!sent.id) throw providerError('Discord')
    return sent.id
  }
  const sent = await request(bot, 'sendMessage', {
    chat_id: bot.target,
    ...(topicId(bot.threadId) != null && {message_thread_id:Number(bot.threadId)}),
    text,
    link_preview_options: { url: post.url },
  }, fetchImpl)
  if (!sent?.message_id) throw providerError('Telegram')
  return String(sent.message_id)
}

// Both IDs come from the original delivery. Telegram message IDs are unique
// across topics within the same chat, and a public @username can change hands.
export async function deleteMessage(bot, messageId, fetchImpl = fetch) {
  validateBot(bot)
  if (typeof messageId !== 'string' || !/^[1-9]\d{0,19}$/.test(messageId)) {
    throw new BotError('Invalid saved message ID.')
  }
  if (bot.platform === 'discord') {
    return request(bot, `channels/${bot.target}/messages/${messageId}`, undefined, fetchImpl, {method:'DELETE'})
  }
  if (!chatId(Number(bot.target)) || Number(messageId) > 2147483647) {
    throw new BotError('Invalid saved Telegram chat or message ID.')
  }
  const deleted = await request(bot, 'deleteMessage', {
    chat_id: bot.target, message_id: Number(messageId),
  }, fetchImpl)
  if (deleted !== true) throw providerError('Telegram')
  return true
}
