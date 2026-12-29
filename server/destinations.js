import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { BotError, checkIdentity, discordGuildName, discoverDiscordChannels, discoverTelegramTopics } from './bots.js'

export function fail(status, message) {
  throw Object.assign(new Error(message), {status})
}

export function seal(token, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
}

export function unseal(secret, key) {
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, secret.subarray(0, 12))
    cipher.setAuthTag(secret.subarray(12, 28))
    return cipher.update(secret.subarray(28), undefined, 'utf8') + cipher.final('utf8')
  } catch {
    throw new Error('Cannot open bot configuration. Restore the matching bot.key.')
  }
}

const label = (group, threadId) => threadId == null ? group : group + ' · Topic ' + threadId
const stale = () => fail(409,'This connection changed. Refresh and review it again.')
const scanLifetime = 5 * 60_000

// A destination ID is a durable routing and permission key. Account credentials
// live separately so adding a channel never copies its secret into the browser.
export class Destinations {
  constructor(queue, identity = checkIdentity) {
    this.queue = queue
    this.db = queue.db
    this.identity = identity
    this.scans = new Map()
  }

  migrate() {
    const db = this.db
    const has = (table,column) => db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===column)
    db.exec(`CREATE TABLE IF NOT EXISTS bot_accounts (
      id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL, providerId TEXT,
      secret BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 0
    )`)
    if (!has('bots','accountId')) {
      db.exec(`DROP INDEX IF EXISTS bot_target;
        ALTER TABLE bots ADD COLUMN accountId TEXT REFERENCES bot_accounts(id);
        ALTER TABLE bots ADD COLUMN threadId INTEGER;
        ALTER TABLE bots ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
        DROP VIEW IF EXISTS permitted_deliveries;`)
      const add = db.prepare('INSERT INTO bot_accounts(id,platform,name,secret) VALUES(?,?,?,?)')
      const link = db.prepare('UPDATE bots SET accountId=?,secret=NULL WHERE id=?')
      // Group legacy destinations by their actual credential, never by a display name.
      for (const row of db.prepare('SELECT * FROM bots WHERE secret IS NOT NULL ORDER BY rowid').all()) {
        const token = unseal(row.secret,this.queue.key)
        const match = this.findAccount(row.platform,token)
        const id = match?.id ?? randomUUID()
        if (!match) add.run(id,row.platform,row.name,row.secret)
        link.run(id,row.id)
      }
    }
    if (!has('deliveries','sentLabel')) {
      db.exec(`ALTER TABLE deliveries ADD COLUMN sentLabel TEXT;
        UPDATE deliveries SET sentLabel=(SELECT "group" FROM bots WHERE id=deliveries.botId) WHERE status='sent'`)
    }
    // One bot can belong to several servers and one server can use several
    // bots. Never infer a server from the bot label or connection order.
    if (!has('bots','guildId')) db.exec('ALTER TABLE bots ADD COLUMN guildId TEXT')
    db.exec('CREATE TABLE IF NOT EXISTS discord_guilds(id TEXT PRIMARY KEY, name TEXT NOT NULL)')
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS active_route ON bots(platform,target,COALESCE(threadId,0))
      WHERE accountId IS NOT NULL`)
    for (const {secret} of db.prepare('SELECT secret FROM bot_accounts').iterate()) unseal(secret,this.queue.key)
  }

  list() {
    return this.db.prepare(`SELECT b.id,b.accountId,b.platform,b.target,a.name,b."group",b.threadId,
      b.revision,b.dailyLimit,a.revision AS accountRevision,b.guildId,g.name AS guildName
      FROM bots b JOIN bot_accounts a ON a.id=b.accountId LEFT JOIN discord_guilds g ON g.id=b.guildId
      ORDER BY b.rowid`).all()
  }

  account(id) {
    const account = typeof id==='string' && this.db.prepare('SELECT * FROM bot_accounts WHERE id=?').get(id)
    if (!account) fail(404,'Bot account not found.')
    return account
  }

  findAccount(platform,token) {
    return this.db.prepare('SELECT * FROM bot_accounts WHERE platform=?').all(platform)
      .find(a => unseal(a.secret,this.queue.key) === token)
  }

  token(accountId) {
    return unseal(this.account(accountId).secret,this.queue.key)
  }

  resolve(input) {
    const {accountId,platform} = input
    if (accountId === undefined) return input
    const account = this.account(accountId)
    if (account.platform !== platform || input.token !== undefined) fail(400,'Choose one bot account on the selected platform.')
    return {...input,token:unseal(account.secret,this.queue.key),accountRevision:account.revision}
  }

  async verify(input) {
    const {platform,token,target,threadId} = input
    if (!['discord','telegram'].includes(platform) || typeof token!=='string' || !token.trim() ||
        typeof target!=='string' || !target.trim() || target.length>256) fail(400,'Enter a bot and destination.')
    try {
      const route = {platform, token:token.trim(), target:target.trim(), threadId}
      let info
      if (this.queue.demo) {
        const topic = threadId == null || threadId === '' ? null : Number(threadId)
        if (topic != null && (platform !== 'telegram' || !Number.isInteger(topic) || topic<1 || topic>2147483647)) {
          throw new BotError('Choose a positive Telegram topic ID.')
        }
        info = {name:'Demo bot',group:route.target,threadId:topic}
      } else {
        info = await this.queue.check(route)
      }
      return {...info,target:info.target || route.target,group:label(info.group,info.threadId)}
    } catch (error) {
      fail(400,error instanceof BotError ? error.message : 'Could not verify this destination.')
    }
  }

  // Telegram's General topic (1) and the parent chat address the same
  // audience. Do not permit a second, unrestricted route around a main.
  assertUniqueMain({id,platform,target,threadId}) {
    if (platform !== 'telegram' || (threadId != null && threadId !== 1)) return
    if (this.list().some(b=>b.id!==id && b.platform===platform && b.target===target &&
        (b.threadId==null || b.threadId===1))) {
      fail(409,'General and the main chat reach the same destination. Keep just one before making it the main destination.')
    }
  }

  assertFree(platform,info,exceptId = null) {
    const match = this.db.prepare(`SELECT id FROM bots WHERE accountId IS NOT NULL AND
      platform=? AND target=? AND threadId IS ?`).get(platform,info.target,info.threadId ?? null)
    if (match && match.id !== exceptId) fail(409,'This destination is already connected.')
    const main = this.queue.mainDestination()
    if (main?.platform==='telegram' && platform==='telegram') {
      if (main.id===exceptId) this.assertUniqueMain({id:exceptId,platform,...info})
      else if (main.target===info.target && (main.threadId==null || main.threadId===1) &&
               (info.threadId==null || info.threadId===1)) {
        fail(409,'General is already protected by the main destination.')
      }
    }
  }

  async connect(body) {
    const input = this.resolve(body)
    const {platform,accountId} = input
    const info = await this.verify(input)
    const token = this.queue.demo ? 'simulated' : input.token.trim()
    return this.queue.atomic(() => {
      this.assertFree(platform,info)
      const account = accountId ? this.account(accountId) : !this.queue.demo && this.findAccount(platform,token)
      if (accountId && account.revision !== input.accountRevision) stale()
      if (account && account.providerId && info.providerId && account.providerId!==info.providerId) stale()
      const linked = account?.id || randomUUID()
      if (!account) {
        if (info.providerId && this.db.prepare('SELECT 1 FROM bot_accounts WHERE platform=? AND providerId=?').get(platform,info.providerId)) {
          fail(409,'This account already exists. Edit its credential or add a destination from Settings.')
        }
        this.db.prepare('INSERT INTO bot_accounts(id,platform,name,providerId,secret) VALUES(?,?,?,?,?)')
          .run(linked,platform,info.name,info.providerId ?? null,seal(token,this.queue.key))
      } else {
        this.db.prepare('UPDATE bot_accounts SET providerId=coalesce(providerId,?),revision=revision+1 WHERE id=?')
          .run(info.providerId ?? null,linked)
      }
      return this.insert(linked,platform,info)
    })
  }

  insert(accountId,platform,info) {
    const id = randomUUID()
    this.db.prepare('INSERT INTO bots(id,accountId,platform,target,name,"group",threadId,guildId) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,accountId,platform,info.target,info.name,info.group,info.threadId ?? null,info.guildId ?? null)
    return id
  }

  // Update labels only for saved IDs confirmed by this server's directory.
  // Limits, selections, grants and delivery revisions stay intact.
  rememberGuild(source,{guildId,guildName,channels}) {
    if (source.guildId && source.guildId!==guildId) stale()
    if (guildName) this.db.prepare(`INSERT INTO discord_guilds(id,name) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name`).run(guildId,guildName)
    const targets=[source.target,...channels.map(channel=>channel.id)]
    this.db.prepare(`UPDATE bots SET guildId=? WHERE platform='discord' AND guildId IS NULL AND accountId IS NOT NULL
      AND target IN (SELECT value FROM json_each(?))`).run(guildId,JSON.stringify(targets))
  }

  async discordDirectory(token,target) {
    try {
      const result=await discoverDiscordChannels({token,target},this.queue.botFetch)
      const guildName=await discordGuildName({token,guildId:result.guildId},this.queue.botFetch)
      return {...result,...(guildName && {guildName})}
    } catch (error) {
      if (error instanceof BotError) fail(400,error.message)
      throw error
    }
  }

  async identifyServer(id,input,owner) {
    if (this.queue.demo || !this.queue.scope(owner).admin) fail(403,'Only the owner can look up Discord servers.')
    if (Object.keys(input).some(k=>!['revision','accountRevision'].includes(k))) fail(400,'Choose a saved Discord channel.')
    const source=this.source(id,input)
    if (source.platform!=='discord') fail(400,'Choose a saved Discord channel.')
    const result=await this.discordDirectory(this.token(source.accountId),source.target)
    return this.queue.atomic(()=>{
      this.source(id,source)
      if (!this.queue.scope(owner).admin) fail(403,'Administrator access required.')
      this.rememberGuild(source,result)
      return {guildId:result.guildId,guildName:result.guildName}
    })
  }

  source(id, {revision,accountRevision}) {
    const route = this.list().find(b=>b.id===id)
    if (!route) fail(404,'Destination not found.')
    if (route.revision !== revision || route.accountRevision !== accountRevision) stale()
    return route
  }

  // Only an existing destination can select the server/chat and bot. Hold a
  // short-lived list of provider-confirmed choices so saving needs no second
  // Telegram poll and the browser cannot supply names, credentials or routes.
  async discover(id, input, owner, telegramLookup) {
    if (this.queue.demo) fail(403,'The demo uses sample destinations only.')
    if (Object.keys(input).some(k=>!['revision','accountRevision','dedicated'].includes(k))) {
      fail(400,'Choose a saved destination.')
    }
    const source = this.source(id,input)
    const {platform,target,accountId} = source
    const token = this.token(accountId)
    let result
    try {
      result = platform === 'discord'
        ? await this.discordDirectory(token,target)
        : await telegramLookup(token,()=>discoverTelegramTopics({token,target,dedicated:input.dedicated},this.queue.botFetch))
    } catch (error) {
      if (error instanceof BotError) fail(400,error.message)
      throw error
    }
    this.source(id,source)
    if (!this.queue.scope(owner).admin) fail(403,'Administrator access required.')
    const choices = new Map()
    if (platform === 'discord') {
      for (const channel of result.channels) choices.set(channel.id,{target:channel.id,group:channel.name})
    } else {
      for (const {threadId,name,closed} of result.topics) {
        if (!closed) choices.set(String(threadId),{target,threadId,group:label(name ? result.title+' · '+name : result.title,threadId)})
      }
    }
    const scanId = randomUUID()
    clearTimeout(this.scans.get(id)?.timer)
    const timer = setTimeout(()=>this.scans.delete(id),scanLifetime).unref()
    this.scans.set(id,{scanId,owner,source,choices,timer,expires:this.queue.now()+scanLifetime,
      guild:platform==='discord' ? result : null})
    return {scanId,...result}
  }

  addDiscovered(id, input, owner, record) {
    if (this.queue.demo) fail(403,'The demo uses sample destinations only.')
    const {scanId,ids} = input
    if (Object.keys(input).length !== 2 || !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) {
      fail(400,'Select one or more different destinations.')
    }
    const scan = this.scans.get(id)
    if (!scan || scan.owner !== owner || scan.scanId !== scanId || scan.expires <= this.queue.now()) {
      fail(409,'These results expired. Scan again before adding destinations.')
    }
    const botIds = this.queue.atomic(()=>{
      const {accountId,platform,name} = this.source(id,scan.source)
      const added = ids.map(choice=>{
        const route = scan.choices.get(choice)
        if (!route) fail(400,'Select only available destinations from these results.')
        this.assertFree(platform,route)
        return this.insert(accountId,platform,{...route,name})
      })
      if (scan.guild) this.rememberGuild(scan.source,scan.guild)
      this.db.prepare('UPDATE bot_accounts SET revision=revision+1 WHERE id=?').run(accountId)
      for (const botId of added) record('destination.connected',{botId})
      return added
    })
    clearTimeout(scan.timer)
    this.scans.delete(id)
    return {botIds}
  }

  assertIdle(accountId) {
    if (this.db.prepare(`SELECT 1 FROM bots b JOIN deliveries d ON d.botId=b.id
      JOIN posts p ON p.id=d.postId WHERE b.accountId=? AND p.state='sending'`).get(accountId)) {
      fail(409,'Wait for delivery to finish.')
    }
  }

  disconnect(id) {
    const row = this.list().find(b=>b.id===id)
    if (!row) fail(404,'Destination not found.')
    this.assertIdle(row.accountId)
    this.db.prepare('UPDATE bots SET accountId=NULL,revision=revision+1 WHERE id=?').run(id)
    this.db.prepare('DELETE FROM member_destinations WHERE botId=?').run(id)
    this.db.prepare('UPDATE bot_accounts SET revision=revision+1 WHERE id=?').run(row.accountId)
    this.db.prepare('DELETE FROM bot_accounts WHERE id=? AND NOT EXISTS (SELECT 1 FROM bots WHERE accountId=?)')
      .run(row.accountId,row.accountId)
  }

  async editAccount(id, {name,token,accountRevision}) {
    const account = this.account(id)
    if (accountRevision !== account.revision) stale()
    if (typeof name!=='string' || !name.trim() || name.trim().length>64 || /[\x00-\x1f\x7f]/.test(name)) {
      fail(400,'Choose a bot label of 1 to 64 characters.')
    }
    if (token !== undefined && typeof token!=='string') fail(400,'Enter a bot token or leave the field blank.')
    const replacement = token?.trim()
    let secret = account.secret
    let providerId = account.providerId
    if (replacement) {
      if (this.queue.demo) fail(400,'The demo does not store bot tokens.')
      const platform = account.platform
      try {
        // Old installs may not have recorded the provider ID. Resolve it with
        // the old credential before considering a replacement.
        providerId ??= (await this.identity({platform,token:this.token(id)})).providerId
        const incoming = await this.identity({platform,token:replacement})
        if (!providerId || incoming.providerId !== providerId) throw new BotError('Use a token for the same bot account.')
        for (const route of this.list().filter(b=>b.accountId===id)) {
          const info = await this.verify({...route,token:replacement})
          if (info.target!==route.target || (info.threadId ?? null)!==route.threadId ||
              (info.providerId && info.providerId!==providerId)) throw new BotError('Check that this bot can reach every destination.')
        }
      } catch (e) {
        fail(400,e instanceof BotError ? e.message : 'Could not verify this bot and all its destinations. The saved token is unchanged.')
      }
      secret = seal(replacement,this.queue.key)
    }
    this.assertIdle(id)
    const changed = this.db.prepare(`UPDATE bot_accounts SET name=?,secret=?,providerId=?,revision=revision+1
      WHERE id=? AND revision=?`).run(name.trim(),secret,providerId,id,accountRevision)
    if (!changed.changes) stale()
  }

  async editRoute(id, input) {
    const before = this.list().find(b=>b.id===id)
    if (!before) fail(404,'Destination not found.')
    if (before.revision!==input.revision || before.accountRevision!==input.accountRevision) stale()
    if (input.token!==undefined || input.accountId!==undefined && input.accountId!==before.accountId ||
        input.platform!==undefined && input.platform!==before.platform) fail(400,'Edit this bot’s destination only.')
    const info = await this.verify({platform:before.platform,token:this.token(before.accountId),
      target:input.target,threadId:input.threadId === undefined ? before.threadId : input.threadId})
    this.queue.atomic(() => {
      if (this.account(before.accountId).revision!==input.accountRevision) stale()
      this.assertIdle(before.accountId)
      this.assertFree(before.platform,info,id)
      const guildId=info.guildId ?? (before.target===info.target ? before.guildId : null)
      const changed = this.db.prepare(`UPDATE bots SET target=?, "group"=?, threadId=?,guildId=?,revision=revision+1
        WHERE id=? AND accountId=? AND revision=?`)
        .run(info.target,info.group,info.threadId ?? null,guildId,id,before.accountId,before.revision)
      if (!changed.changes) stale()
      this.db.prepare('UPDATE bot_accounts SET revision=revision+1 WHERE id=?').run(before.accountId)
    })
  }
}
