import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { extname, resolve, sep } from 'node:path'
import { Accounts } from './accounts.js'
import { Pipeline, fail } from './pipeline.js'
import { BotError, checkBot, checkIdentity, discoverTelegramChats } from './bots.js'
import { isIP } from 'node:net'
import { TelegramInbox } from './inbox.js'

const root = fileURLToPath(new URL('../dist/', import.meta.url))
const types = { '.css':'text/css', '.js':'text/javascript', '.html':'text/html', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.webp':'image/webp', '.txt':'text/plain; charset=utf-8' }

async function serveFile(path, res) {
  const full = resolve(root, path === '/' ? 'index.html' : path.slice(1))
  const type = path === '/relay-extension.zip' ? 'application/zip' : types[extname(full)]
  if (!full.startsWith(root) || !type || full.includes(sep+'..')) fail(404, 'Page not found.')
  const file = await readFile(full).catch(() => fail(404, 'Page not found.'))
  res.setHeader('Content-Type', type)
  res.end(file)
}

async function readJSON(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) fail(415, 'Expected JSON.')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 160000) fail(413, 'Request too large.')
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks)) } catch {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Expected a JSON object.')
  return data
}

export function clientAddress(req, trustLoopbackProxy) {
  const remote = req.socket.remoteAddress
  const forwarded = req.headers['x-real-ip']
  if (trustLoopbackProxy && ['127.0.0.1','::1'].includes(remote) && typeof forwarded === 'string' && isIP(forwarded)) return forwarded
  return remote
}

export async function createApp(db, options) {
  const { demo = false, origin, setup, trustLoopbackProxy, offline } = options
  if (offline && (options.production || demo || setup || options.deliveryEnabled !== false || options.telegramInbox ||
      options.botFetch !== offline.fixtureFetch || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
      db.prepare('PRAGMA database_list').get().file !== '')) {
    throw new Error('Offline fixtures require an isolated, delivery-disabled memory workspace.')
  }
  const accounts = new Accounts(db)
  const queue = new Pipeline(db, { ...options, accounts,
    check:options.check ?? (bot => checkBot(bot, options.botFetch)),
    checkIdentity:options.checkIdentity ?? (bot => checkIdentity(bot, options.botFetch)),
  })
  const inbox = new TelegramInbox(queue, { fetch:options.botFetch, enabled:!!options.telegramInbox,
    identity:options.checkIdentity ?? (bot => checkIdentity(bot, options.botFetch)) })
  let findingChats = false
  // A second getUpdates call can interrupt a running poll. Serialize the
  // two lookup forms and inbox setup, and never poll an inbox bot here.
  async function telegramLookup(token, action) {
    if (findingChats) fail(409, 'A Telegram lookup is already running. Please wait.')
    if (inbox.usesBot(token)) fail(409, 'The Telegram inbox reads this bot’s updates. Enter a chat ID or topic link manually.')
    findingChats = true
    try { return await action() } finally { findingChats = false }
  }
  if (demo && !accounts.count()) await (await import('./demo.js')).seed(accounts, queue)
  let setupCode = options.setupCode
  if (setup) {
    if (accounts.count()) setup.clear()
    else setupCode = setup.read()
  }
  const attempts = new Map()
  // One per-IP bucket for every password guess: setup, login, redemption and changes.
  const throttle = req => {
    const ip = clientAddress(req, trustLoopbackProxy)
    const now = Date.now()
    for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k)
    const tracker = attempts.get(ip) || { until: now + 60000, count: 0 }
    if (++tracker.count > 15) fail(429, 'Too many attempts. Wait a minute and try again.')
    attempts.set(ip, tracker)
    return ip
  }
  const cookie = demo ? 'relay_demo' : 'relay'
  const setSession = (res, value) => res.setHeader('Set-Cookie',
    cookie + '=' + value + '; HttpOnly; Path=/; SameSite=Strict; Max-Age=' + (value ? 1209600 : 0) +
    (origin?.startsWith('https:') ? '; Secure' : ''))

  async function api(req, res, path) {
    const method = req.method
    const { authorization, origin: source } = req.headers
    const session = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(cookie+'='))?.slice(cookie.length+1)
    const isKey = authorization !== undefined
    if (!isKey && method !== 'GET' && source && source !== (origin || 'http://'+req.headers.host)) {
      fail(403, 'Open the portal at its configured address.')
    }
    const body = method === 'GET' ? {} : await readJSON(req)
    // Resolve the principal after the last asynchronous body read. Removal,
    // key revocation, or grant changes while uploading take effect here.
    const user = offline ? offline.localActor(req,path,body,origin)
      : isKey ? accounts.fromKey(/^Bearer (\S+)$/i.exec(authorization)?.[1]) : accounts.session(session)
    if (isKey && !user) fail(401, 'Invalid extension key. Reconnect in extension options.')
    const record = (action, detail) => accounts.record(user,action,detail,isKey ? 'extension' : 'portal')
    const postDetail = id => queue.postDetail(id)
    const memberDetail = id => ({memberId:id,member:accounts.list().find(a=>a.id===id)?.username})
    const undo = path.match(/^\/api\/posts\/([a-f0-9-]+)\/undo$/)
    if (method === 'GET' && path === '/api/extension' && isKey) return { username: user.username }
    if (isKey && method === 'GET' && path === '/api/extension/saved') {
      return {posts:queue.extensionSaved(queue.scope(user.id))}
    }
    if (isKey && method === 'POST' && path === '/api/extension/pair') {
      const {firstId,secondId} = body
      if (![firstId,secondId].every(id => typeof id==='string' && /^[a-f0-9-]{36}$/.test(id))) {
        fail(400, 'Invalid post identifiers.')
      }
      queue.pair(firstId,secondId,user.id)
      record('post.paired',{...postDetail(secondId),firstId})
      return {}
    }
    if (isKey && method === 'POST' && path === '/api/extension/remove') {
      const {id,statusId} = body
      if (typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id) ||
          typeof statusId!=='string' || !/^\d{1,22}$/.test(statusId)) fail(400, 'Invalid post identifiers.')
      const detail = postDetail(id)
      queue.remove(id,user.id,{statusId})
      record('post.removed',detail)
      return {}
    }
    if (method === 'POST' && user && path === '/api/posts') {
      const { url, links, authorName, handle, text, imageUrl, avatarUrl, targets, targetRevisions, hold, pairWith, highlighted, mainBotId, mainRevision } = body
      const result = queue.add({ url, links, authorName, handle, text, imageUrl, avatarUrl, targets, targetRevisions, hold, pairWith, highlighted, mainBotId, mainRevision },
        user.id, isKey ? 'extension' : 'portal')
      const detail = postDetail(result.post.id)
      record('post.added',detail)
      if (highlighted) record('post.highlighted',detail)
      if (pairWith) record('post.paired',{...detail,firstId:pairWith})
      return result
    }
    if (method === 'POST' && user && undo) {
      const detail = postDetail(undo[1])
      queue.undo(undo[1], body.undoToken, user.id)
      record('post.undone',detail)
      return {}
    }
    if (isKey) fail(403, 'Sign in to the portal for this action.')
    if (method === 'GET' && path === '/api/state') {
      const info = { user, demo, ...(offline && {offline:true}), setup: !accounts.count(), needsCode: !accounts.count() && !!setupCode }
      if (!user) return info
      const scope = queue.scope(user.id)
      const bots = queue.bots().filter(bot => scope.ids.has(bot.id))
      if (new URLSearchParams(req.url.split('?')[1]).get('view') === 'history') {
        // Provide just the labels for the history picker. Never include the
        // owner-only configuration or a destination outside the current scope.
        const labels = bots.map(({id,platform,group})=>({id,platform,group}))
        return {...info,historyOnly:true,bots:labels,...queue.reader.board(scope,true)}
      }
      const main = queue.mainDestination()
      const canHighlight = !main || scope.ids.has(main.id)
      const mainBotId = canHighlight ? main?.id ?? null : null
      const {buffer,paused,daily,deliveryEnabled,manualOnly} = queue.config()
      const board = queue.reader.board(scope)
      return { ...info, buffer, paused, daily, deliveryEnabled, manualOnly, mainBotId, canHighlight, hasKey: accounts.hasKey(user.id),
        ...queue.defaults.view(scope,bots,mainBotId),
        // Workspace-wide, like the daily limit it is measured against.
        ...(user.admin && daily && {sentToday:queue.sentToday()}),
        users: user.admin ? accounts.list().map(member => ({...member,botIds:[...queue.scope(member.id).ids]})) : [],
        ...(user.admin && {mainImpact:queue.mainImpact(board.posts),
          invites:accounts.listInvites(),resets:accounts.listResets(),activity:accounts.activity(),
          ...(!demo && !offline && {telegramInbox:inbox.view()})}),
        ...board, pairCandidate:queue.pairCandidate(scope,{allowWeb:true})?.id,
        ...(user.admin ? queue.channels.summary(bots,board.posts,mainBotId) : {
          bots:bots.map(({id,platform,group,revision}) => ({id,platform,group,...(id===mainBotId && {revision})}))
        }) }
    }
    if (method === 'POST' && ['/api/setup','/api/login','/api/invites/redeem','/api/password-reset/redeem'].includes(path)) {
      const ip = throttle(req)
      if (path === '/api/password-reset/redeem') {
        if (user) fail(409, 'Sign out before using a reset link.')
        const login = await accounts.redeemReset(body.token,body.password)
        attempts.delete(ip)
        setSession(res,login.session)
        return {}
      }
      if (path === '/api/invites/redeem') {
        if (user) fail(409, 'Sign out before accepting an invitation.')
        const login = await accounts.redeemInvite(body.token,body.username,body.password)
        attempts.delete(ip)
        setSession(res,login.session)
        return {}
      }
      if (path === '/api/setup') {
        if (accounts.count()) fail(409, 'An administrator already exists.')
        if (!setupCode || body.code !== setupCode) fail(403, 'Enter the code from the private setup file.')
        await accounts.create(body.username, body.password, { firstOnly:true })
        setupCode = undefined
        setup?.clear()
      }
      const login = await accounts.login(body.username, body.password)
      accounts.record(login.user,'account.login')
      attempts.delete(ip)
      accounts.logout(session)
      setSession(res, login.session)
      return {}
    }
    if (!user) fail(401, 'Sign in to continue.')
    if (method === 'GET' && path === '/api/history') {
      const query = new URLSearchParams(req.url.split('?')[1])
      if (query.getAll('botId').length>1 || query.getAll('highlightedOnly').length>1 ||
          (query.has('highlightedOnly') && !['0','1'].includes(query.get('highlightedOnly')))) {
        fail(400,'Choose one destination and a valid highlight filter.')
      }
      return queue.reader.history(queue.scope(user.id),{
        q:query.get('q') ?? '', before:query.get('before'),
        botId:query.get('botId'),highlightedOnly:query.get('highlightedOnly')==='1',
      })
    }
    if (method === 'POST' && path === '/api/password') {
      if (demo) fail(403, 'The demo account password can’t be changed.')
      const ip = throttle(req)
      await accounts.changePassword(user,session,body.currentPassword,body.newPassword)
      attempts.delete(ip)
      return {}
    }
    if (method === 'POST' && path === '/api/posts/highlights') {
      return queue.changeHighlights(body,user.id,record)
    }
    if (method === 'POST' && path === '/api/posts/pair') {
      queue.pairExisting(body,user.id)
      record('post.paired',{...postDetail(body.second.id),firstId:body.first.id})
      return {}
    }
    const immediate = path.match(/^\/api\/posts\/([a-f0-9-]+)\/send-now$/)
    if (method === 'POST' && immediate) {
      try {
        const result = await queue.sendNow(immediate[1],user.id,body)
        record('post.sent',postDetail(immediate[1]))
        return result
      } catch (error) {
        if (error.status === 502) record('post.send-unconfirmed',postDetail(immediate[1]))
        throw error
      }
    }
    if (method === 'POST' && path === '/api/logout') {
      accounts.logout(session)
      setSession(res, '')
      record('account.logout')
    } else if (path === '/api/key' && method === 'POST') {
      const key = accounts.issueKey(user.id)
      record('key.issued')
      return { key }
    } else if (path === '/api/key' && method === 'DELETE') {
      accounts.revokeKey(user.id)
      record('key.revoked')
    } else if (path === '/api/settings/default-destinations' && method === 'PATCH') {
      queue.defaults.save(body,user.id,record)
    } else if (path === '/api/settings/channel-limits' && method === 'PATCH') {
      queue.channels.configure(body,user.id,record)
    } else if (path === '/api/settings/highlights' && method === 'PATCH') {
      queue.configureHighlights(body,user.id,record)
    } else if (path === '/api/settings' && method === 'PATCH') {
      if (!user.admin) fail(403, 'Only the owner can change pipeline settings.')
      queue.settings(body)
      const {buffer,paused,daily} = queue.config()
      record('settings.updated',{buffer,paused,daily})
    } else if (/^\/api\/posts\/[a-f0-9-]+$/.test(path) && ['PATCH','DELETE'].includes(method)) {
      const id = path.split('/').pop()
      if (method === 'DELETE') {
        const detail = postDetail(id)
        queue.remove(id,user.id,null,body.review)
        record('post.removed',detail)
      } else {
        queue.edit(id,body,user.id)
        const action = body.highlighted !== undefined ? (body.highlighted ? 'post.highlighted' : 'post.unhighlighted')
          : body.unpair === true ? 'post.unpaired' : 'post.updated'
        record(action,{...postDetail(id),mode:body.mode,...(body.day !== undefined && {day:body.day})})
        // The new time tells the portal whether the post actually changed day.
        if (body.day !== undefined) return {scheduledAt:queue.post(id).scheduledAt}
      }
    } else {
      if (!user.admin) fail(403, 'Administrator access required.')
      const delivery = path.match(/^\/api\/history\/([a-f0-9-]+)\/deliveries\/([a-f0-9-]+)$/)
      if (method === 'DELETE' && delivery) {
        if (body.confirm !== true || Object.keys(body).length !== 1) fail(400, 'Confirm one message to delete.')
        const [,postId,botId] = delivery
        const detail = postDetail(postId)
        detail.destinations = detail.destinations.filter(d=>d.id===botId)
        try {
          const result = await queue.deleteDelivery(postId,botId,user.id)
          record('message.deleted',detail)
          return result
        } catch (error) {
          if (error.status === 502) record('message.delete-unconfirmed',detail)
          throw error
        }
      }
      if (method === 'GET' && path === '/api/activity') {
        const before = new URLSearchParams(req.url.split('?')[1]).get('before')
        return accounts.activity(before === null ? null : Number(before))
      }
      if (method === 'POST' && path === '/api/invites') return accounts.createInvite(user,body.botIds)
      const invite = path.match(/^\/api\/invites\/([a-f0-9-]+)$/)
      if (invite && method === 'DELETE') {
        accounts.revokeInvite(user,invite[1])
        return {}
      }
      const discovery = path.match(/^\/api\/bots\/([a-f0-9-]+)\/(discover|add|server)$/)
      if (method === 'POST' && discovery) {
        const [,id,action] = discovery
        if (action === 'discover') return queue.destinations.discover(id,body,user.id,telegramLookup)
        if (action === 'server') return queue.destinations.identifyServer(id,body,user.id)
        return queue.destinations.addDiscovered(id,body,user.id,record)
      }
      if (method === 'POST' && ['/api/bots/telegram/chats','/api/bots/check'].includes(path)) {
        if (demo) fail(403, 'The demo uses sample destinations only.')
        try {
          if (path === '/api/bots/telegram/chats') {
            const input = queue.destinations.resolve({...body,platform:'telegram'})
            return await telegramLookup(input.token,()=>discoverTelegramChats(input,options.botFetch))
          }
          const {group,target,threadId,forum} = await queue.destinations.verify(queue.destinations.resolve(body))
          return {group,target,...(threadId!=null && {threadId}),...(forum && {forum:true})}
        } catch (e) {
          if (e.status) throw e
          fail(400, e instanceof BotError ? e.message : 'Could not check this destination. Try again.')
        }
      }
      // Owner-only. The token stays on the server, like every other bot credential.
      if (path === '/api/telegram-inbox') {
        if (method === 'POST') return telegramLookup(null,()=>inbox.connect(user,body))
        if (method === 'PATCH') { inbox.update(user,body); return {} }
        if (method === 'DELETE') { inbox.disconnect(user); return {} }
      }
      if (path === '/api/telegram-inbox/link' && method === 'POST') return inbox.createLink(user)
      const reset = path.match(/^\/api\/users\/([a-f0-9-]+)\/reset$/)
      if (reset && method === 'POST') return accounts.createReset(user,reset[1])
      if (reset && method === 'DELETE') {
        accounts.revokeReset(user,reset[1])
        return {}
      }
      const access = path.match(/^\/api\/users\/([a-f0-9-]+)\/access$/)
      const account = path.match(/^\/api\/bot-accounts\/([a-f0-9-]+)$/)
      const destination = path.match(/^\/api\/bots\/([a-f0-9-]+)$/)
      if (access && method === 'PATCH') {
        queue.changeAccess(access[1],body.botIds,body.previousBotIds,body.targetRevisions)
        record('member.access-updated',{...memberDetail(access[1]),botIds:body.botIds})
      } else if (account && method === 'PATCH') {
        await queue.destinations.editAccount(account[1],body)
        record('bot.account-updated',{accountId:account[1]})
      } else if (destination && method === 'PATCH') {
        await queue.destinations.editRoute(destination[1],body)
        record('destination.updated',{botId:destination[1]})
      } else if (path === '/api/users' && method === 'POST') {
        const member = await accounts.create(body.username, body.password,{botIds:body.botIds})
        record('member.added',{memberId:member.id,member:member.username,botIds:body.botIds ?? []})
      } else if (path === '/api/bots' && method === 'POST') {
        const botId = await queue.connect(body)
        record('destination.connected',{botId})
        return {botId}
      } else if (/^\/api\/users\/[a-f0-9-]+$/.test(path) && method === 'DELETE') {
        const id = path.split('/').pop()
        const detail = memberDetail(id)
        queue.removeMember(id)
        record('member.removed',detail)
      } else if (/^\/api\/bots\/[a-f0-9-]+$/.test(path) && method === 'DELETE') {
        const botId = path.split('/').pop()
        queue.disconnect(botId)
        record('destination.disconnected',{botId})
      }
      else fail(404, 'Unknown request.')
    }
    return {}
  }

  const server = createServer(async (req, res) => {
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    const images = offline ? "'self'" : "'self' https://pbs.twimg.com"
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src "+images+"; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
    try {
      const path = req.url.split('?')[0]
      if (offline && req.headers.host !== new URL(origin).host) fail(403,'Use the local offline address.')
      if (demo && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host)) fail(403,'Local demo only.')
      if (path === '/healthz' && ['GET','HEAD'].includes(req.method)) {
        const ready = db.prepare('SELECT 1 FROM settings WHERE id=1').get()
        json(ready ? 200 : 503, { status:ready ? 'ok' : 'unavailable' })
      } else if (path.startsWith('/api/')) json(200, await api(req, res, path))
      else await serveFile(path, res)
    } catch (err) {
      if (!err.status) console.error('Unexpected request failure', err.code || err.name)
      json(err.status || 500, { error: err.status ? err.message : 'Unexpected server error.' })
    }
  })
  return { server, queue, accounts, inbox }
}
