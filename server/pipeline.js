import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { BotError, checkBot, deleteMessage, sendPost } from './bots.js'
import { Accounts } from './accounts.js'
import { localDate, parseDaily, scheduleEnd, shiftDate, spreadTimes } from './daily.js'
import { Destinations } from './destinations.js'
import { ChannelLimits } from './channels.js'
import { CaptureDefaults } from './defaults.js'
import { PostReader } from './history.js'
import { preview, xStatus, parseLinks } from './links.js'

export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

const minute = 60_000
const pairWindow = 5 * minute
const digest = token => createHash('sha256').update(token).digest('hex')
const roundUp = value => Math.ceil(value / minute) * minute

export class Pipeline {
  constructor(db, { key, accounts = new Accounts(db), demo = false, deliveryEnabled = true, manualOnly = false, now = Date.now, send = sendPost, check = checkBot, checkIdentity, botFetch }) {
    this.db = db
    this.pairOffers = new Map()
    this.accounts = accounts
    this.key = key
    this.demo = demo
    this.deliveryEnabled = deliveryEnabled
    this.manualOnly = manualOnly
    this.now = now
    this.send = send
    this.botFetch = botFetch
    this.deleting = new Set()
    this.check = check
    this.destinations = new Destinations(this,checkIdentity)
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY, buffer INTEGER, paused INTEGER, lastRun INTEGER
      );
      INSERT OR IGNORE INTO settings (id, buffer, paused, lastRun) VALUES (1,5,0,0);
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY, platform TEXT, target TEXT, name TEXT, "group" TEXT, secret BLOB
      );
      CREATE TABLE IF NOT EXISTS member_destinations (
        memberId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        botId TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        PRIMARY KEY(memberId, botId)
      );
      CREATE TABLE IF NOT EXISTS posts (
        id TEXT PRIMARY KEY, url TEXT, handle TEXT, authorName TEXT, text TEXT, avatarUrl TEXT, imageUrl TEXT,
        creator TEXT, createdAt INTEGER, undoHash TEXT, undoUntil INTEGER,
        state TEXT, scheduledAt INTEGER, manual INTEGER, completedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS queue ON posts(state, scheduledAt);
      CREATE INDEX IF NOT EXISTS active_captures ON posts(creator,id,url,state) WHERE state!='sent';
      CREATE INDEX IF NOT EXISTS recent_captures ON posts(creator,createdAt);
      CREATE TABLE IF NOT EXISTS post_pairs (
        firstId TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
        secondId TEXT UNIQUE NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        CHECK(firstId != secondId)
      );
      -- The earliest local date an automatic post may go out, chosen with Next day.
      CREATE TABLE IF NOT EXISTS post_days (
        postId TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
        notBefore TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        postId TEXT REFERENCES posts(id) ON DELETE CASCADE, botId TEXT REFERENCES bots(id),
        status TEXT, error TEXT, authorizedBy TEXT, PRIMARY KEY(postId, botId)
      );
    `)
    this.atomic(() => {
      if (!db.prepare('PRAGMA table_info(settings)').all().some(column => column.name === 'daily')) {
        db.exec('ALTER TABLE settings ADD COLUMN daily TEXT')
      }
      if (!db.prepare('PRAGMA table_info(posts)').all().some(column => column.name === 'links')) {
        db.exec('ALTER TABLE posts ADD COLUMN links TEXT')
      }
      if (!db.prepare('PRAGMA table_info(settings)').all().some(c=>c.name==='mainBotId')) {
        db.exec('ALTER TABLE settings ADD COLUMN mainBotId TEXT REFERENCES bots(id)')
      }
      if (!db.prepare('PRAGMA table_info(posts)').all().some(c=>c.name==='highlighted')) {
        db.exec('ALTER TABLE posts ADD COLUMN highlighted INTEGER NOT NULL DEFAULT 0 CHECK(highlighted IN (0,1))')
      }
      this.destinations.migrate()
      this.reader = new PostReader(this)
      this.channels = new ChannelLimits(this)
      this.defaults = new CaptureDefaults(this)
      // Legacy rows only identify the original submitter. No implicit grants.
      if (!db.prepare("PRAGMA table_info(deliveries)").all().some(column => column.name === 'authorizedBy')) {
        db.exec(`ALTER TABLE deliveries ADD COLUMN authorizedBy TEXT;
          UPDATE deliveries SET authorizedBy=(SELECT creator FROM posts WHERE id=deliveries.postId)`)
      }
      // Upgrade older workspaces too. This view is checked immediately before
      // every provider call, including retries, paired posts and Send now.
      db.exec(`DROP VIEW IF EXISTS permitted_deliveries;
        CREATE VIEW permitted_deliveries AS
        SELECT d.postId,d.botId FROM deliveries d
          JOIN accounts a ON a.id=d.authorizedBy
          JOIN bots b ON b.id=d.botId AND b.accountId IS NOT NULL
          JOIN posts p ON p.id=d.postId
          JOIN settings s ON s.id=1
        WHERE (b.id IS NOT s.mainBotId OR p.highlighted=1)
          AND (a.admin=1 OR EXISTS (SELECT 1 FROM member_destinations m
            WHERE m.memberId=a.id AND m.botId=d.botId))`)
      // A one-post maintenance session must not implicitly recover another
      // interrupted job or cancel legacy routes that have not been reviewed.
      if (this.manualOnly && (db.prepare("SELECT 1 FROM posts WHERE state='sending'").get() ||
          db.prepare(`SELECT 1 FROM deliveries d WHERE d.status='sending' OR
            (d.status IN ('pending','failed') AND NOT EXISTS (
              SELECT 1 FROM permitted_deliveries p WHERE p.postId=d.postId AND p.botId=d.botId
            ))`).get())) {
        throw new Error('Manual-only startup stopped. Review pending permissions or interrupted work before upgrading.')
      }
      // All providers may already have confirmed a send before finalization was interrupted.
      const completed = db.prepare(`UPDATE posts SET state='sent', scheduledAt=NULL, completedAt=?
        WHERE state='sending' AND EXISTS (SELECT 1 FROM deliveries WHERE postId=posts.id)
        AND NOT EXISTS (SELECT 1 FROM deliveries WHERE postId=posts.id AND status!='sent')`).run(now())
      db.exec(`UPDATE deliveries SET status='failed', error='Server restarted during delivery. Check the group before retrying.'
        WHERE status='sending'`)
      const interrupted = db.prepare("UPDATE posts SET state='failed',scheduledAt=NULL WHERE state='sending'").run()
      // Never dispatch a follow-up on its own after an uncertain first send.
      if (completed.changes || interrupted.changes) {
        for (const {firstId} of db.prepare(`SELECT firstId FROM post_pairs
          JOIN posts ON id=firstId WHERE state!='queued'`).all()) this.finishPair(firstId)
      }
      this.cancelRevoked()
      if (completed.changes || interrupted.changes) {
        db.prepare('UPDATE settings SET lastRun=?').run(now())
        this.reschedule()
      }
    })
  }

  atomic(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  config() {
    const { buffer, paused, lastRun, daily } = this.db.prepare('SELECT * FROM settings').get()
    return { buffer, paused: !!paused, lastRun, daily: JSON.parse(daily), deliveryEnabled:this.deliveryEnabled, manualOnly:this.manualOnly }
  }

  settings({ buffer, paused, daily }) {
    const current = this.config()
    const window = daily === undefined ? current.daily : parseDaily(daily)
    if (this.busy && window?.timeZone!==current.daily?.timeZone) fail(409,'Wait for the current delivery to finish.')
    if (buffer === undefined) buffer = current.buffer
    if (paused === undefined) paused = current.paused
    if (typeof paused !== 'boolean' || !Number.isInteger(buffer) || buffer < 1 || buffer > 10080) {
      fail(400, 'Choose a buffer between 1 and 10,080 minutes.')
    }
    this.atomic(() => {
      this.db.prepare('UPDATE settings SET buffer=?,paused=?,daily=?').run(buffer, +paused, window && JSON.stringify(window))
      if (window) this.db.prepare('UPDATE settings SET limitTimeZone=? WHERE id=1').run(window.timeZone)
      const changed = JSON.stringify(window) !== JSON.stringify(current.daily)
      const missed = current.paused && !paused && this.db.prepare(
        "SELECT 1 FROM posts WHERE state='queued' AND manual=0 AND scheduledAt<? LIMIT 1"
      ).get(this.now())
      if (!window || changed || missed) this.reschedule({resetBuffer:!!current.daily && !window})
    })
  }

  bots() { return this.destinations.list() }

  mainDestination() {
    return this.db.prepare(`SELECT b.id,b.revision,b.platform,b.target,b.threadId FROM settings s
      JOIN bots b ON b.id=s.mainBotId AND b.accountId IS NOT NULL WHERE s.id=1`).get()
  }

  // Switching the main route cancels ordinary pending copies. Let the owner
  // review exactly that set even if another tab captures work before Save.
  // Moving an automatic slot or editing an unrelated card is harmless.
  mainImpact(posts) {
    const byBot=new Map()
    for (const [i,post] of posts.entries()) {
      if (post.highlighted) continue
      const routes=post.deliveries.filter(d=>d.status==='pending' || d.status==='failed')
      if (!routes.length) continue
      const other=post.pairPosition ? posts[i+(post.pairPosition===1 ? 1 : -1)]?.id : null
      const row=createHash('sha256').update(JSON.stringify([post.id,post.state,post.manual,other,
        post.deliveries.map(d=>[d.botId,d.status,d.revision])])).digest('base64url')
      for (const {botId} of routes) {
        if (!byBot.has(botId)) byBot.set(botId,[])
        byBot.get(botId).push(row)
      }
    }
    return Object.fromEntries([...byBot].map(([id,rows])=>[id,
      createHash('sha256').update(rows.sort().join('\n')).digest('base64url')]))
  }

  configureHighlights({mainBotId,previousMainBotId,revision,review},userId,record) {
    const scope=this.scope(userId)
    if (!scope.admin) fail(403,'Only the owner can change the main destination.')
    if (this.busy || this.db.prepare("SELECT 1 FROM posts WHERE state='sending'").get()) {
      fail(409,'Wait for delivery to finish before changing the main destination.')
    }
    const current=this.mainDestination()
    if (previousMainBotId !== (current?.id ?? null) ||
        (review!==undefined && review?.previousRevision!==(current?.revision ?? null))) {
      fail(409,'The main destination changed. Review it again.')
    }
    const bots = this.bots()
    if (mainBotId !== null) {
      const next = bots.find(b=>b.id===mainBotId)
      if (!next || next.revision !== revision) fail(409,'This destination changed. Review it again.')
      this.destinations.assertUniqueMain(next)
    } else if (revision !== null) fail(400,'Choose a destination or turn off highlights-only delivery.')
    this.atomic(()=>{
      if (review!==undefined) {
        const affected=mainBotId ? this.mainImpact(this.list(scope))[mainBotId] ?? null : null
        if (review.affected!==affected) fail(409,'The affected posts changed. Review them again before saving.')
      }
      this.db.prepare('UPDATE settings SET mainBotId=? WHERE id=1').run(mainBotId)
      if (mainBotId) this.defaults.forget(mainBotId)
      // No retroactive additions. Remove only ineligible unsent copies using
      // the same hold and pair handling as a revoked destination grant.
      this.cancelRevoked()
      if (this.channels.active()) this.reschedule()
      if (record) {
        const label=id=>{
          const bot=bots.find(b=>b.id===id)
          return bot ? {platform:bot.platform,group:bot.group} : null
        }
        record('highlights.updated',{botId:mainBotId,previousMainBotId,
          previousMain:label(previousMainBotId),main:label(mainBotId)})
      }
    })
  }

  checkHighlightRoute(scope,{mainBotId,mainRevision}) {
    const main = this.mainDestination()
    if (main && !scope.ids.has(main.id)) fail(403,'You do not have permission to change highlights.')
    if (mainBotId !== (main?.id ?? null) || mainRevision !== (main?.revision ?? null)) {
      fail(409,'The main destination changed. Review the post again.')
    }
    return main
  }

  scope(userId) {
    const account = this.db.prepare('SELECT admin FROM accounts WHERE id=?').get(userId)
    if (!account) fail(401, 'Sign in to continue.')
    const admin = !!account.admin
    const ids = admin ? this.bots().map(b => b.id) : this.db.prepare(`
      SELECT b.id FROM bots b JOIN member_destinations m ON m.botId=b.id
      WHERE m.memberId=? AND b.accountId IS NOT NULL ORDER BY b.rowid`).all(userId).map(b => b.id)
    return { id:userId, admin, ids:new Set(ids) }
  }

  changeAccess(userId, botIds, previousBotIds, targetRevisions) {
    this.atomic(() => {
      // Another owner tab may have revoked a grant since this form opened.
      if (previousBotIds!==undefined) {
        const current=this.scope(userId).ids
        if (!Array.isArray(previousBotIds) || previousBotIds.length!==current.size ||
            new Set(previousBotIds).size!==current.size || previousBotIds.some(id=>!current.has(id))) {
          fail(409,'Destination access changed. Reopen the member and review their current access.')
        }
      }
      if (targetRevisions!==undefined) this.checkTargetRevisions(botIds,targetRevisions)
      this.accounts.replaceDestinations(userId, botIds)
      this.defaults.prune(userId)
      this.cancelRevoked()
    })
  }

  removeMember(userId) {
    this.atomic(() => {
      this.accounts.remove(userId)
      this.cancelRevoked()
    })
  }

  // Never resume canceled work automatically on a future regrant. An already
  // dispatched provider request may finish, but each later send is checked again.
  cancelRevoked(postId = null, member = null, reflow = true) {
    const removed = this.db.prepare(`DELETE FROM deliveries
      WHERE ${postId === null ? '' : 'postId=? AND '}status IN ('pending','failed') AND NOT EXISTS (
        SELECT 1 FROM permitted_deliveries p WHERE p.postId=deliveries.postId AND p.botId=deliveries.botId
      ) RETURNING postId`).all(...(postId===null ? [] : [postId]))
    let changed = false
    for (const id of new Set(removed.map(row => row.postId))) {
      this.db.prepare('UPDATE posts SET undoHash=NULL WHERE id=?').run(id)
      const {state} = this.post(id)
      if (state !== 'sending' && this.settleIfEmpty(id) && state === 'queued') {
        this.unlink(id)
        changed = true
      }
    }
    if (changed && reflow && (this.config().daily || this.channels.active())) this.reschedule({member})
    return changed
  }

  settleIfEmpty(id) {
    const remaining = this.db.prepare('SELECT status,sentAt,historyAt FROM deliveries WHERE postId=?').all(id)
    if (remaining.some(d => d.status !== 'sent')) return false
    const sent = remaining.length > 0
    // Retiring a failed leg must not date an old delivery to the upgrade
    // or grant change. Pre-receipt workspaces only have the attempt date.
    const legacy=sent && remaining.every(d=>d.sentAt==null && d.historyAt!=null)
    const completedAt=legacy ? Math.max(...remaining.map(d=>d.historyAt)) : sent ? this.now() : null
    this.db.prepare('UPDATE posts SET state=?,scheduledAt=NULL,manual=0,completedAt=?,rolloverAt=NULL WHERE id=?')
      .run(sent ? 'sent' : 'held', completedAt, id)
    return true
  }

  async connect(input) {
    return this.destinations.connect(input)
  }

  disconnect(id) {
    this.atomic(() => {
      this.destinations.disconnect(id)
      this.defaults.forget(id)
      this.db.prepare('UPDATE settings SET mainBotId=NULL WHERE mainBotId=?').run(id)
      this.cancelRevoked()
    })
  }

  // Posts sent so far on the workspace's current local date.
  sentToday() {
    const {daily} = this.config()
    if (!daily) return null
    return this.channels.postTimes(daily.timeZone).length
  }

  // Fixed times take priority. Fit automatic items into the gaps, preserving their order.
  reschedule({member, sentTo, resetBuffer = false, newPair, unpairedSecond = null} = {}) {
    const config = this.config()
    const { buffer, lastRun, daily } = config
    const capacity = this.channels.calendar()
    const gap = buffer * minute
    // A pair occupies one slot, after both undo windows. A follower whose
    // first post is in flight also stays out of unrelated reflows.
    const queue = this.db.prepare(`SELECT p.id,p.creator,p.manual,p.scheduledAt,p.rolloverAt,pair.secondId,
        f.creator AS secondCreator,f.rolloverAt AS secondOrder,day.notBefore,
        CASE WHEN f.id IS NULL THEN p.undoUntil ELSE max(p.undoUntil,f.undoUntil) END AS undoUntil
      FROM posts p LEFT JOIN post_pairs pair ON pair.firstId=p.id LEFT JOIN posts f ON f.id=pair.secondId
        LEFT JOIN post_days day ON day.postId=p.id
      WHERE p.state='queued' AND NOT EXISTS (SELECT 1 FROM post_pairs WHERE secondId=p.id)
      ORDER BY coalesce(p.rolloverAt,p.scheduledAt) IS NULL,coalesce(p.rolloverAt,p.scheduledAt),p.id=?,p.rowid`).all(unpairedSecond)
    // Only the owner's changes may move other people's posts. A member
    // can redistribute their own fully managed automatic posts in daily mode.
    const fixed = []
    const auto = []
    const reservations = []
    const routes = this.db.prepare('SELECT botId,status FROM deliveries WHERE postId IN (?,?)')
    const remember = this.db.prepare('UPDATE posts SET rolloverAt=? WHERE id IN (?,?)')
    let previousOrder = 0
    for (const post of queue) {
      // Member-triggered delivery drift can be corrected only on routes that
      // were actually sent. Keep other queues' reserved slots in place.
      const protectedTime = sentTo && routes.all(post.id,post.secondId).some(d => d.status==='pending' && !sentTo.has(d.botId))
      // Pairing itself is an explicit schedule change for both selected posts.
      // Later changes by a member must respect both creators' reservations.
      const preserveExisting = member && (!daily ||
        (post.id !== newPair && (post.creator !== member.id || (post.secondId && post.secondCreator !== member.id))) ||
        routes.all(post.id,post.secondId).some(d => !member.ids.has(d.botId)))
      // A pair sends two posts from one slot. Both count toward a daily limit.
      post.weight = post.secondId ? 2 : 1
      if (capacity) {
        post.channels = this.channels.pending(post.id,post.secondId)
        if (post.secondId && capacity.next(this.now(),post.channels)===null) {
          this.holdPair(post.id,post.secondId)
          continue
        }
      }
      // Keep a stable order across channels. A post with only one full
      // destination may be moved to tomorrow before its first dispatch.
      // Sorting by that new slot lets every later mixed post jump the line.
      // Start with existing reservations, append new work in capture order,
      // and treat both posts in a pair as one unit until they are separated.
      if (!post.manual) {
        const order = capacity ? Math.max(previousOrder+1,post.rolloverAt ?? post.scheduledAt ?? this.now()) : null
        if (order!==post.rolloverAt || (post.secondId && post.secondOrder!==order)) {
          remember.run(order,post.id,post.secondId)
        }
        previousOrder = order ?? 0
      }
      const locked = (preserveExisting || protectedTime) && post.scheduledAt !== null
      if (post.manual || locked) {
        // Ignore legacy times outside the supported calendar when planning
        // unrelated posts. Leave the affected custom time for owner review.
        if (post.scheduledAt >= scheduleEnd) continue
        const time = Math.max(this.now(),post.scheduledAt)
        fixed.push({time, weight:post.weight})
      } else auto.push(post)
      if (capacity) reservations.push({post,locked})
    }
    if (capacity) this.channels.reserveFixed(capacity,reservations)
    const update = this.db.prepare('UPDATE posts SET scheduledAt=? WHERE id IN (?,?)')
    if (daily) {
      // Posts already sent today use up that day's allowance.
      const sent = daily.limit ? this.channels.postTimes(daily.timeZone) : []
      const times = spreadTimes(config,this.now(),auto,fixed,sent,capacity)
      auto.forEach((post,i) => {
        if (post.scheduledAt !== times[i]) update.run(times[i],post.id,post.secondId)
      })
      return
    }
    // Keep the exact gap after a tick, even if the timer ran a fraction of a second late.
    let slot = Math.max(lastRun ? lastRun + gap : resetBuffer ? roundUp(this.now()) : auto[0]?.scheduledAt || 0, this.now())
    if (capacity && !lastRun) slot = roundUp(this.now())
    if (member && !capacity) {
      for (const p of queue) if (!p.manual && p.scheduledAt !== null) slot = Math.max(slot, p.scheduledAt + gap)
    }
    for (const post of auto) {
      if (capacity) {
        // A full channel must not push an unrelated post into tomorrow.
        const earliest = Math.max(slot,roundUp(post.undoUntil),sentTo ? post.scheduledAt || 0 : 0)
        let at = earliest
        for (;;) {
          if (post.secondId) at = capacity.next(at,post.channels)
          else if (post.channels.length) at = Math.min(...post.channels.map(id=>capacity.next(at,[id])))
          const collision = fixed.find(({time})=>Math.abs(time-at)<gap)
          if (!collision) break
          at = roundUp(collision.time+gap)
        }
        for (const id of post.channels) capacity.reserve(at,[id])
        if (at===earliest && (!sentTo || (post.scheduledAt ?? 0)<=slot)) slot = at+gap
        else fixed.push({time:at})
        update.run(at,post.id,post.secondId)
        continue
      }
      if (sentTo && post.scheduledAt !== null) slot = Math.max(slot,post.scheduledAt)
      if (slot < post.undoUntil) slot = roundUp(post.undoUntil)
      for (const {time} of fixed) {
        if (time >= slot + gap) break
        if (time > slot - gap) slot = roundUp(time + gap)
      }
      update.run(slot, post.id, post.secondId)
      slot += gap
    }
  }

  post(id) {
    const row = this.db.prepare('SELECT * FROM posts WHERE id=?').get(id)
    if (!row) fail(404, 'This post is no longer in the pipeline.')
    return {...parseLinks(row),highlighted:!!row.highlighted}
  }

  // Non-secret summary for the activity log.
  postDetail(id) {
    const post = this.db.prepare('SELECT url,state,scheduledAt FROM posts WHERE id=?').get(id)
    // A web link may carry a private sharing token in its path or query.
    if (post?.url && !xStatus(post.url)) post.url = new URL(post.url).origin
    const destinations = this.db.prepare(`SELECT b.id,b.platform,COALESCE(d.sentLabel,b."group") AS "group"
      FROM deliveries d JOIN bots b ON d.botId=b.id WHERE d.postId=?`).all(id)
    return {postId:id,...post,destinations}
  }

  // Empty drafts belong to their creator. Shared posts require at least one
  // visible route; touching the whole post requires visibility of every route.
  access(scope, post, routes) {
    if (scope.admin) return { visible:routes, canManage:true }
    const visible = routes.filter(d => scope.ids.has(d.botId))
    if (!visible.length && (routes.length || post.creator !== scope.id)) return null
    return { visible, canManage:visible.length === routes.length }
  }

  // Use the same active/history split as the board. A failure on someone
  // else's destination must not keep an already delivered link in our queue.
  activeAccess(scope, post, routes) {
    const access = this.access(scope,post,routes)
    if (access && !access.canManage && access.visible.every(d=>d.status==='sent')) return null
    return access
  }

  list(scope) {
    return this.reader.board(scope).posts
  }

  // Match X links locally in the extension. Never send the user's browsing
  // history to Relay or expose the board, other creators or route details.
  extensionSaved(scope, statusId = null) {
    const rows = this.db.prepare(`SELECT p.id,p.url,p.state,p.creator,d.botId,d.status,d.authorizedBy
      FROM posts p LEFT JOIN deliveries d ON d.postId=p.id
      WHERE p.creator=? AND p.state!='sent' ${statusId === null ? '' : 'AND p.url LIKE ?'}`)
      .iterate(scope.id,...(statusId === null ? [] : ['%/status/'+statusId]))
    const posts = new Map()
    for (const {id,url,state,creator,...route} of rows) {
      if (!posts.has(id)) posts.set(id,{id,url,state,creator,routes:[]})
      if (route.botId !== null) posts.get(id).routes.push(route)
    }
    const saved = new Map()
    for (const post of posts.values()) {
      const access = this.activeAccess(scope,post,post.routes)
      if (!access) continue
      const xId = xStatus(post.url)
      if (!xId) continue
      // Previously disjoint captures can become visible together after a
      // grant change. Do not choose one of them for removal on the user's behalf.
      if (saved.has(xId)) {
        saved.get(xId).removable = false
        continue
      }
      const removable = access.canManage && ['queued','held'].includes(post.state) &&
        post.routes.every(d=>d.status==='pending' && d.authorizedBy===scope.id && scope.ids.has(d.botId))
      saved.set(xId,{id:post.id,statusId:xId,removable})
    }
    return [...saved.values()]
  }

  // The portal can offer the most recent post before creation. Once the
  // next post exists, recheck the exact two latest captures in one transaction.
  pairCandidate(scope, {secondId,allowWeb = false} = {}) {
    if (this.manualOnly) return
    const count = secondId ? 2 : 1
    const recent = this.db.prepare(`SELECT id,url,state,manual,createdAt,undoHash,scheduledAt FROM posts
      WHERE creator=? ORDER BY createdAt DESC,rowid DESC LIMIT ?`).all(scope.id,count)
    const first = recent.at(-1)
    if (recent.length !== count || (secondId && recent[0].id !== secondId) ||
        recent[0].createdAt - first.createdAt > pairWindow || this.now() - recent[0].createdAt > pairWindow) return
    const paired = this.db.prepare('SELECT 1 FROM post_pairs WHERE firstId=? OR secondId=?')
    const routes = this.db.prepare('SELECT botId,status,authorizedBy FROM deliveries WHERE postId=? ORDER BY botId')
    let targets
    for (const p of recent) {
      if (p.state !== 'queued' || p.manual || !p.undoHash || (!allowWeb && !xStatus(p.url)) || paired.get(p.id,p.id)) return
      const current = routes.all(p.id)
      if (!current.length || current.some(d=>d.status!=='pending' || d.authorizedBy!==scope.id || !scope.ids.has(d.botId))) return
      if (targets && (targets.length !== current.length || current.some((d,i)=>d.botId !== targets[i].botId))) return
      targets = current
    }
    return {id:first.id,statusId:xStatus(first.url),scheduledAt:first.scheduledAt}
  }

  pair(firstId, secondId, userId) {
    this.atomic(() => this.#link(firstId,secondId,this.scope(userId),false))
  }

  // The portal confirms two existing cards, in delivery order. Keep this
  // separate from the short-lived capture prompt available to extension keys.
  pairExisting({first,second}, userId) {
    if (this.manualOnly) fail(409, 'Pairing requires automatic delivery.')
    if (![first,second].every(p => typeof p?.id === 'string' && /^[a-f0-9-]{36}$/.test(p.id) &&
        p.revisions && typeof p.revisions === 'object' && !Array.isArray(p.revisions)) || first.id === second.id) {
      fail(400, 'Select two different posts to pair.')
    }
    this.atomic(() => {
      const scope = this.scope(userId)
      const paired = this.db.prepare('SELECT 1 FROM post_pairs WHERE firstId=? OR secondId=?')
      const day = this.db.prepare('SELECT notBefore FROM post_days WHERE postId=?')
      const route = this.db.prepare(`SELECT b.revision FROM permitted_deliveries d
        JOIN bots b ON b.id=d.botId WHERE d.postId=? AND d.botId=?`)
      const posts = [first,second].map(snapshot => {
        const {id,revisions} = snapshot
        const {post,visible,canManage} = this.requireAccess(id,scope)
        if (!canManage) fail(403, 'Access to both posts and all their destinations is required.')
        const choice = post.state === 'queued' ? day.get(id)?.notBefore ?? null : null
        if (!['queued','held'].includes(post.state) || paired.get(id,id) || post.state !== snapshot.state ||
            !!post.manual !== snapshot.manual || post.scheduledAt !== snapshot.scheduledAt || choice !== snapshot.dayChoice ||
            !visible.length || visible.length !== Object.keys(revisions).length ||
            visible.some(d => d.status !== 'pending' || !Object.hasOwn(revisions,d.botId) ||
              revisions[d.botId] !== route.get(id,d.botId)?.revision)) {
          fail(409, 'These posts changed or can no longer be paired. Review the pipeline again.')
        }
        return post
      })
      // A member's existing buffer slots are fixed. Never reuse a slot that
      // would let the first post leave before the second undo window closes.
      const ready = Math.max(...posts.map(p=>p.undoUntil))
      const slot = posts.find(p=>p.state==='queued' && !p.manual && p.scheduledAt >= ready)?.scheduledAt ?? null
      const ids = [first.id,second.id]
      this.db.prepare('INSERT INTO post_pairs(firstId,secondId) VALUES(?,?)').run(...ids)
      this.channels.checkPair(first.id)
      this.db.prepare("UPDATE posts SET state='queued',manual=0,scheduledAt=?,undoHash=NULL,rolloverAt=NULL WHERE id IN (?,?)")
        .run(slot,...ids)
      this.db.prepare('UPDATE deliveries SET authorizedBy=? WHERE postId IN (?,?)').run(userId,...ids)
      // Next day is a lower bound. Neither post should move before that date
      // when paired, or lose it again if the pair is separated.
      const latest = [first.dayChoice,second.dayChoice].filter(Boolean).sort().at(-1)
      this.setDayChoice(ids,latest)
      this.reschedule({member:scope.admin ? null : scope,newPair:first.id})
    })
  }

  #link(firstId, secondId, scope, allowWeb) {
    const first = this.pairCandidate(scope,{secondId,allowWeb})
    if (!first || first.id !== firstId) fail(409, 'These posts can no longer be paired. Check the pipeline in Relay.')
    const second = this.post(secondId)
    this.db.prepare('INSERT INTO post_pairs(firstId,secondId) VALUES(?,?)').run(firstId,secondId)
    this.channels.checkPair(firstId)
    // Member captures in buffer mode cannot move other reserved times.
    // Use the later reservation if the first falls in the second undo window.
    const later = !scope.admin && !this.config().daily && first.scheduledAt < second.undoUntil
    this.db.prepare('UPDATE posts SET scheduledAt=? WHERE id=?')
      .run(later ? second.scheduledAt : first.scheduledAt,later ? firstId : secondId)
    this.reschedule({member:scope.admin ? null : scope})
  }

  visiblePair(id, scope) {
    const pair = this.db.prepare('SELECT * FROM post_pairs WHERE firstId=? OR secondId=?').get(id,id)
    if (!pair) return
    const position = pair.firstId === id ? 1 : 2
    const other = this.post(position === 1 ? pair.secondId : pair.firstId)
    const routes = this.db.prepare('SELECT botId FROM deliveries WHERE postId=?').all(other.id)
    const access = this.access(scope,other,routes)
    if (access) return {...pair,position,canManageOther:access.canManage}
  }

  unlink(id) {
    this.db.prepare('DELETE FROM post_pairs WHERE firstId=? OR secondId=?').run(id,id)
  }

  holdPair(first,second) {
    this.unlink(first)
    this.db.prepare("UPDATE posts SET state='held',scheduledAt=NULL,undoHash=NULL WHERE id IN (?,?)").run(first,second)
  }

  finishPair(firstId) {
    const pair = this.db.prepare('DELETE FROM post_pairs WHERE firstId=? RETURNING secondId').get(firstId)
    if (!pair) return
    const second = this.post(pair.secondId)
    if (second.state !== 'queued') return
    if (this.post(firstId).state === 'sent') return second
    // A link without its preceding demo could be misleading. Leave it
    // available for explicit review when the first delivery was uncertain.
    this.db.prepare("UPDATE posts SET state='held',scheduledAt=NULL WHERE id=?").run(second.id)
  }

  // A non-X URL can also end in /status/123. Only X aliases share an ID.
  matchingPosts(url) {
    const statusId = xStatus(url)
    const rows = this.db.prepare(`SELECT id,creator,url FROM posts
      WHERE state!='sent' AND url ${statusId ? 'LIKE' : '='} ?`).all(statusId ? '%/status/'+statusId : url)
    return statusId ? rows.filter(row => xStatus(row.url) === statusId) : rows
  }

  validateTargets(targets, scope) {
    if (!Array.isArray(targets) || new Set(targets).size !== targets.length ||
        !targets.every(id => typeof id === 'string' && scope.ids.has(id))) {
      fail(403, 'Select only destinations available to this login.')
    }
  }

  // A saved destination can move to another channel without changing its ID.
  // Compare the exact set shown in the portal after checking access.
  checkTargetRevisions(targets,revisions) {
    const stale=()=>fail(409,'A destination changed. Review the current channels before trying again.')
    if (!Array.isArray(targets) || !revisions || typeof revisions!=='object' || Array.isArray(revisions) ||
        Object.keys(revisions).length!==targets.length) stale()
    const route=this.db.prepare('SELECT revision FROM bots WHERE id=? AND accountId IS NOT NULL')
    for (const id of targets) {
      if (typeof id!=='string' || !Object.hasOwn(revisions,id) ||
          !Number.isInteger(revisions[id]) || revisions[id]!==route.get(id)?.revision) stale()
    }
  }

  add(input, userId, source) {
    const allowWeb = source === 'portal'
    if (input.pairWith !== undefined && !allowWeb) fail(400, 'Use the pairing prompt on X.')
    const scope = this.scope(userId)
    if (input.highlighted !== undefined && typeof input.highlighted !== 'boolean') fail(400,'Choose whether to highlight this post.')
    if (input.highlighted && !allowWeb) fail(403,'Only the portal can mark highlights.')
    const main = input.highlighted ? this.checkHighlightRoute(scope,input) : this.mainDestination()
    const post = preview(input,allowWeb)
    const id = randomUUID()
    const token = randomBytes(24).toString('base64url')
    const now = this.now()
    const targets = input.targets === undefined ? this.defaults.forCapture(scope,main,input.highlighted) : input.targets
    this.validateTargets(targets,scope)
    this.atomic(() => {
      if (input.targetRevisions!==undefined) this.checkTargetRevisions(targets,input.targetRevisions)
      for (const other of this.matchingPosts(post.url)) {
        const routes = this.db.prepare('SELECT botId,status FROM deliveries WHERE postId=?').all(other.id)
        if (this.activeAccess(scope,other,routes)) fail(409, 'This post is already in Relay.')
      }
      this.db.prepare(`INSERT INTO posts
        (id,url,handle,authorName,text,avatarUrl,imageUrl,creator,createdAt,undoHash,undoUntil,links,state,manual,highlighted)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'held',0,?)`)
        .run(id, post.url, post.handle, post.authorName, post.text, post.avatarUrl, post.imageUrl, userId, now,
          digest(token), now + 10_000, post.links?.join('\n') || null, input.highlighted ? 1 : 0)
      this.update(id, { targets, mode: input.hold || !targets.length ? 'hold' : 'auto' }, scope)
      if (input.pairWith !== undefined) this.#link(input.pairWith,id,scope,true)
    })
    const saved = this.post(id)
    const receipt = { post: { id, state:saved.state }, undoToken:token }
    if (source === 'extension') {
      const first = this.pairCandidate(scope,{secondId:id})
      if (first) {
        receipt.pairCandidate = {id:first.id,statusId:first.statusId}
        // Give the prompt time to be answered if the first post comes due
        // during the second's undo window. No change to either undo token.
        if (this.deliveryEnabled && !this.config().paused && first.scheduledAt < saved.undoUntil) {
          this.pairOffers.set(first.id,saved.undoUntil)
        }
      }
    }
    return receipt
  }

  undo(id, token, userId) {
    const p = this.post(id)
    if (typeof token !== 'string' || digest(token) !== p.undoHash || userId !== p.creator || this.now() >= p.undoUntil) {
      fail(409, 'The undo window has closed.')
    }
    this.remove(id,userId)
  }

  requireAccess(id,scope) {
    const post = this.post(id)
    const routes = this.db.prepare('SELECT botId,status FROM deliveries WHERE postId=?').all(id)
    const access = this.access(scope,post,routes)
    if (!access) fail(404, 'This post is no longer in the pipeline.')
    if (['sent','sending'].includes(post.state)) fail(409, 'Delivery has already started.')
    return {post,...access}
  }

  remove(id,userId,extension = null,review) {
    const scope = this.scope(userId)
    this.atomic(() => {
      if (extension) {
        // A stale checkmark must never remove a newer capture of the same URL.
        const [saved] = this.extensionSaved(scope,extension.statusId)
        if (!saved?.removable || saved.id!==id) fail(409, 'This post changed. Check the pipeline in Relay.')
      }
      const {post,visible,canManage} = this.requireAccess(id,scope)
      if (!canManage) fail(403, 'You cannot remove this post.')
      if (review!==undefined) this.checkScheduleReview(post,scope,visible,[],review)
      this.db.prepare('DELETE FROM posts WHERE id=?').run(id)
      if (post.state === 'queued' && (scope.admin || this.config().daily)) {
        this.reschedule({member:scope.admin ? null : scope})
      }
    })
  }

  edit(id, body, userId) {
    const scope = this.scope(userId)
    this.atomic(() => {
      if (body.highlighted !== undefined) {
        this.setHighlight(id,body,scope)
      } else if (body.unpair === true) {
        const {canManage} = this.requireAccess(id,scope)
        if (!canManage) fail(403, 'Access to the entire post is required.')
        const pair = this.visiblePair(id,scope)
        const partnerId = pair?.position === 1 ? pair.secondId : pair?.firstId
        if (!pair || (body.partnerId !== undefined && body.partnerId !== partnerId)) {
          fail(409, 'These posts are no longer paired.')
        }
        this.unlink(id)
        if (pair.canManageOther) this.db.prepare('UPDATE posts SET undoHash=NULL WHERE id=?').run(partnerId)
        // A member releasing an existing reservation must explicitly
        // authorize the new slot, just as for an individual reschedule.
        const release = pair.canManageOther ? pair.secondId : id
        if (!scope.admin && (!this.config().daily || this.post(release).creator !== scope.id)) {
          this.db.prepare('UPDATE posts SET scheduledAt=NULL WHERE id=?').run(release)
          this.db.prepare("UPDATE deliveries SET authorizedBy=? WHERE postId=? AND status='pending'").run(userId,release)
        }
        // Break the shared-time tie by chosen order, even if the follower is older.
        this.reschedule({member:scope.admin ? null : scope,unpairedSecond:pair.secondId})
      } else this.update(id,body,scope)
      // An old extension receipt cannot erase later portal decisions.
      this.db.prepare('UPDATE posts SET undoHash=NULL WHERE id=?').run(id)
    })
  }

  // Check the entire selection before the first edit, so that unpairing or
  // reflowing one selected post cannot invalidate another post in the batch.
  changeHighlights({posts,...change},userId,record) {
    if (!Array.isArray(posts) || !posts.length || posts.length>50 ||
        new Set(posts.map(p=>p?.id)).size!==posts.length || typeof change.highlighted!=='boolean') {
      fail(400,'Select between 1 and 50 different posts.')
    }
    return this.atomic(()=>{
      const scope=this.scope(userId)
      const main=this.checkHighlightRoute(scope,change)
      const day=this.db.prepare('SELECT notBefore FROM post_days WHERE postId=?')
      const route=this.db.prepare(`SELECT b.revision FROM permitted_deliveries d
        JOIN bots b ON b.id=d.botId WHERE d.postId=? AND d.botId=?`)
      for (const snapshot of posts) {
        if (typeof snapshot?.id!=='string' || !/^[a-f0-9-]{36}$/.test(snapshot.id) ||
            !snapshot.revisions || typeof snapshot.revisions!=='object' || Array.isArray(snapshot.revisions)) {
          fail(400,'Review the selected posts again.')
        }
        const {id,revisions}=snapshot
        const {post,visible,canManage}=this.requireAccess(id,scope)
        if (!canManage) fail(403,'Access to every selected post and its destinations is required.')
        const pair=this.visiblePair(id,scope)
        const partnerId=pair ? (pair.position===1 ? pair.secondId : pair.firstId) : null
        if (!['queued','held'].includes(post.state) || post.highlighted===change.highlighted ||
            post.highlighted!==snapshot.highlighted || post.state!==snapshot.state ||
            !!post.manual!==snapshot.manual || post.scheduledAt!==snapshot.scheduledAt ||
            (post.state==='queued' ? day.get(id)?.notBefore ?? null : null)!==snapshot.dayChoice ||
            (pair?.position ?? null)!==snapshot.pairPosition || partnerId!==(snapshot.partnerId ?? null) ||
            visible.length!==Object.keys(revisions).length || visible.some(d=>d.status!=='pending' ||
              !Object.hasOwn(revisions,d.botId) || revisions[d.botId]!==route.get(id,d.botId)?.revision)) {
          fail(409,'The selection changed. Review the posts again. No highlights were changed.')
        }
      }
      let held=0
      const clearUndo=this.db.prepare('UPDATE posts SET undoHash=NULL WHERE id=?')
      for (const {id} of posts) {
        if (this.setHighlight(id,change,scope,false)) held++
        clearUndo.run(id)
      }
      if (main && (this.channels.active() || (held && this.config().daily))) {
        this.reschedule({member:scope.admin ? null : scope})
      }
      for (const {id} of posts) record(change.highlighted?'post.highlighted':'post.unhighlighted',this.postDetail(id))
      return {updated:posts.length,held}
    })
  }

  setHighlight(id,body,scope,reflow=true) {
    if (typeof body.highlighted !== 'boolean' ||
        Object.keys(body).some(key=>!['highlighted','mainBotId','mainRevision','review'].includes(key))) {
      fail(400,'Change the highlight separately from scheduling and destination edits.')
    }
    const {post,visible,canManage} = this.requireAccess(id,scope)
    if (!canManage) fail(403,'Access to the entire post is required.')
    if (!['queued','held'].includes(post.state) || visible.some(d=>d.status!=='pending')) {
      fail(409,'Only unsent scheduled or held posts can change highlights.')
    }
    const main = this.checkHighlightRoute(scope,body)
    if (body.review!==undefined) this.checkScheduleReview(post,scope,visible,[],body.review)
    if (post.highlighted === body.highlighted) fail(409,'The highlight changed. Review the post again.')
    this.db.prepare('UPDATE posts SET highlighted=? WHERE id=?').run(+body.highlighted,id)
    if (!main) return false
    let held=false
    if (body.highlighted) {
      this.checkPairAddition(id,[main.id],scope,canManage)
      this.checkAssignments(post,[main.id],scope)
      this.db.prepare("INSERT INTO deliveries(postId,botId,status,authorizedBy) VALUES(?,?,'pending',?)")
        .run(id,main.id,scope.id)
      this.channels.checkPair(id)
    } else held=this.cancelRevoked(id,null,false)
    if (reflow && (this.channels.active() || (held && this.config().daily))) this.reschedule({member:scope.admin ? null : scope})
    return held
  }

  // A capped destination can delay both halves of a linked pair. A member
  // must control both posts before adding that scheduling constraint.
  checkPairAddition(id,added,scope,canManage) {
    if (scope.admin || !added.length) return
    const linked = this.db.prepare('SELECT 1 FROM post_pairs WHERE firstId=? OR secondId=?').get(id,id)
    if (!linked || (canManage && this.visiblePair(id,scope)?.canManageOther)) return
    if (this.bots().some(b=>b.dailyLimit!=null && added.includes(b.id))) {
      fail(403,'This change could affect a protected schedule. Ask the owner to update the destinations.')
    }
  }

  checkAssignments(post,targets,scope) {
    // Separate captures can coexist for disjoint destinations.
    for (const other of this.matchingPosts(post.url)) {
      if (other.id === post.id) continue
      const routes = this.db.prepare('SELECT botId,status FROM deliveries WHERE postId=?').all(other.id)
      if (this.activeAccess(scope,other,routes) && routes.some(d => targets.includes(d.botId))) {
        fail(409, 'This post is already assigned to that destination.')
      }
    }
  }

  setDayChoice(ids,target) {
    const set = this.db.prepare('INSERT INTO post_days(postId,notBefore) VALUES(?,?) ON CONFLICT(postId) DO UPDATE SET notBefore=excluded.notBefore')
    const clear = this.db.prepare('DELETE FROM post_days WHERE postId=?')
    for (const id of ids) {
      if (target) set.run(id,target)
      else clear.run(id)
    }
  }

  // Next day and Earlier day keep a post automatic. Relay still picks its
  // minute; it only sets the first local date the post may go out.
  moveDay(post, day, scope, canManage) {
    const {daily} = this.config()
    if (!daily) fail(400, 'Turn on Spread over day to move posts between days.')
    if (!['next','previous','auto'].includes(day)) fail(400, 'Unknown day option.')
    const pair = this.db.prepare('SELECT * FROM post_pairs WHERE firstId=? OR secondId=?').get(post.id,post.id)
    const other = pair && this.post(pair.firstId === post.id ? pair.secondId : pair.firstId)
    if (!canManage || (other && !this.access(scope,other,this.db.prepare('SELECT botId FROM deliveries WHERE postId=?').all(other.id))?.canManage)) {
      fail(403, 'Access to the entire post is required.')
    }
    // Members may move only their own automatic posts, like any other daily reflow.
    const posts = other ? [post,other] : [post]
    if (!scope.admin && posts.some(p=>p.creator !== scope.id)) fail(403, 'Only the owner can move other people’s posts between days.')
    if (posts.some(p=>p.state !== 'queued' || p.manual || p.scheduledAt === null)) {
      fail(409, 'Only posts with an automatic time can move between days.')
    }
    const today = localDate(daily.timeZone, this.now())
    const current = localDate(daily.timeZone, post.scheduledAt)
    let target = day === 'auto' ? null : shiftDate(current, day === 'next' ? 1 : -1)
    if (target !== null && target <= today) target = null
    this.setDayChoice(posts.map(p=>p.id),target)
    this.reschedule({member:scope.admin ? null : scope})
  }

  // Compare only visible routes, including for a partial member edit. A
  // concurrent edit must not restore a dropped route or undo a hold. The
  // scheduler may move an automatic slot without changing this approval.
  checkScheduleReview(post,scope,visible,targets,review) {
    const stale=()=>fail(409,'This post or its destinations changed. Review the current post and try again.')
    if (!review || !Array.isArray(targets)) stale()
    const {deliveries,targetRevisions}=review
    if (!deliveries || typeof deliveries!=='object' || Array.isArray(deliveries)) stale()
    const pair=this.visiblePair(post.id,scope)
    const partnerId=pair ? (pair.position===1 ? pair.secondId : pair.firstId) : null
    // Losing the last destination can leave an old day row on a held draft.
    // Only queued posts have a day choice on the board.
    const dayChoice=post.state==='queued' ? this.db.prepare('SELECT notBefore FROM post_days WHERE postId=?').get(post.id)?.notBefore ?? null : null
    if (post.state!==review.state || !!post.manual!==review.manual || post.highlighted!==review.highlighted ||
        (post.manual ? post.scheduledAt : null)!==review.manualTime || partnerId!==review.partnerId ||
        dayChoice!==review.dayChoice || Object.keys(deliveries).length!==visible.length) stale()
    const route=this.db.prepare('SELECT revision FROM bots WHERE id=?')
    for (const {botId,status} of visible) {
      if (!Object.hasOwn(deliveries,botId) || deliveries[botId]?.status!==status ||
          deliveries[botId]?.revision!==route.get(botId)?.revision) stale()
    }
    this.checkTargetRevisions(targets,targetRevisions)
  }

  update(id, { mode, targets, scheduledAt, day, review }, scope) {
    const {post,visible,canManage} = this.requireAccess(id,scope)
    if (review!==undefined) {
      if (!canManage && (mode!==undefined || scheduledAt!==undefined || targets===undefined || day!==undefined)) {
        fail(403,'Access to the entire post is required.')
      }
      const requested=mode==='hold' && targets===undefined ? [] : targets
      this.validateTargets(requested,scope)
      this.checkScheduleReview(post,scope,visible,requested,review)
    }
    if (day !== undefined) {
      if (mode !== undefined || targets !== undefined || scheduledAt !== undefined) fail(400, 'Move a post between days on its own.')
      return this.moveDay(post, day, scope, canManage)
    }
    // Any new scheduling decision replaces an earlier day choice.
    if (mode !== undefined && canManage) {
      this.db.prepare('DELETE FROM post_days WHERE postId=?').run(id)
      this.db.prepare('UPDATE posts SET rolloverAt=NULL WHERE id=?').run(id)
    }
    if (!canManage && (mode !== undefined || scheduledAt !== undefined || targets === undefined || post.state === 'failed')) {
      fail(403, 'Only destination choices can be changed on this post.')
    }
    if (targets !== undefined) {
      this.validateTargets(targets,scope)
      if (!post.highlighted && targets.includes(this.mainDestination()?.id)) {
        fail(400,'Mark this post as a highlight before selecting the main destination.')
      }
      this.checkAssignments(post,targets,scope)
      if (mode===undefined) this.checkPairAddition(id,targets.filter(t=>!visible.some(d=>d.botId===t)),scope,canManage)
      // A target list replaces only visible, unsent selections. Retain the
      // original authorizer for unchanged legs and every confirmed receipt.
      const drop = this.db.prepare("DELETE FROM deliveries WHERE postId=? AND botId=? AND status!='sent'")
      for (const d of visible) if (!targets.includes(d.botId)) drop.run(id,d.botId)
      const insert = this.db.prepare(`INSERT OR IGNORE INTO deliveries
        (postId,botId,status,authorizedBy) VALUES(?,?,'pending',?)`)
      for (const t of targets) insert.run(id,t,scope.id)
      if (mode===undefined) this.channels.checkPair(id)
    }
    if (!canManage) {
      this.settleIfEmpty(id)
      return
    }
    const empty = this.settleIfEmpty(id)
    if (empty && mode && mode !== 'hold') fail(400, 'Choose a destination first.')
    if (post.state === 'queued' && (empty || mode !== undefined)) this.unlink(id)
    if (!empty && (mode === 'hold' || (!mode && post.state === 'failed' && targets))) {
      this.db.prepare("UPDATE posts SET state='held',scheduledAt=NULL,manual=0 WHERE id=?").run(id)
    } else if (mode === 'auto' || mode === 'manual') {
      const manual = mode === 'manual'
      if (manual && (!Number.isSafeInteger(scheduledAt) || scheduledAt < Math.max(post.undoUntil, this.now() + 1000) || scheduledAt >= scheduleEnd)) {
        fail(400, 'Choose a future time, allowing at least ten seconds for undo.')
      }
      // Scheduling or explicitly retrying is a new decision by this actor.
      this.db.prepare("UPDATE deliveries SET status='pending',error=NULL,authorizedBy=? WHERE postId=? AND status!='sent'").run(scope.id,id)
      this.db.prepare("UPDATE posts SET state='queued',scheduledAt=?,manual=? WHERE id=?").run(manual ? scheduledAt : null, +manual, id)
    } else if (mode !== undefined && mode !== 'hold') fail(400, 'Unknown scheduling option.')
    if (this.channels.active() || !this.config().daily || mode === 'manual' || mode === 'auto' || (post.state === 'queued' && (empty || mode === 'hold'))) {
      this.reschedule({member:scope.admin ? null : scope})
    }
  }

  async tick() {
    if (!this.deliveryEnabled || this.manualOnly || this.busy || this.config().paused) return
    const now = this.now()
    for (const [id,until] of this.pairOffers) if (until <= now) this.pairOffers.delete(id)
    const due = this.db.prepare(`SELECT * FROM posts WHERE state='queued' AND scheduledAt<=?
      AND undoUntil<=? AND NOT EXISTS (SELECT 1 FROM post_pairs WHERE secondId=posts.id)
      ORDER BY coalesce(rolloverAt,scheduledAt),rowid`).iterate(now,now)
    let post
    for (const row of due) {
      if (!row.manual && this.pairOffers.has(row.id)) continue
      post = row
      break
    }
    // A sleeping or restarted worker can miss an entire window. Re-plan
    // overdue automatic work instead of flushing the backlog after closing.
    if (post && !post.manual) {
      const {daily} = this.config()
      // Send now or a late custom send may have consumed the remaining
      // allowance since the schedule was planned. Recheck at dispatch.
      const used = daily?.limit ? this.sentToday()+this.channels.customCount(daily.timeZone,now) : 0
      const slotsLeft = daily?.limit ? daily.limit-used : Infinity
      const pairNeedsRoom = used>0 && slotsLeft===1 && this.db.prepare(
        'SELECT 1 FROM post_pairs WHERE firstId=?').get(post.id)
      if (daily && (now>=post.scheduledAt+minute || slotsLeft<=0 || pairNeedsRoom)) {
        this.atomic(() => this.reschedule())
        return
      }
    }
    if (post) await this.#deliver(parseLinks(post))
  }

  async sendNow(id, userId, {targets,scheduledAt,revisions,pairPosition}) {
    if (!this.deliveryEnabled) fail(403, 'Delivery is disabled on the server.')
    const scope = this.scope(userId)
    if (this.manualOnly && !scope.admin) fail(403, 'Only the owner can send in manual mode.')
    const {post,visible,canManage} = this.requireAccess(id,scope)
    if (!canManage) fail(403, 'Access to the entire post is required.')
    if (this.config().paused) fail(409, 'The pipeline is paused.')
    if (this.busy) fail(409, 'A delivery is already in progress. Please wait.')
    if (post.state !== 'queued' || !Number.isSafeInteger(scheduledAt) || scheduledAt !== post.scheduledAt ||
        this.visiblePair(id,scope)?.position !== pairPosition) {
      fail(409, 'The queue changed. Review the post again.')
    }
    if (this.now() < post.undoUntil) fail(409, 'Wait for the undo window to close.')
    // Confirmation is an exact snapshot, never a new routing instruction.
    this.validateTargets(targets,scope)
    const pending = visible.filter(d => d.status === 'pending')
    const allowed = this.db.prepare('SELECT b.revision FROM permitted_deliveries p JOIN bots b ON b.id=p.botId WHERE p.postId=? AND p.botId=?')
    if (!pending.length || pending.length !== targets.length ||
        pending.some(d => !targets.includes(d.botId) || (revisions?.[d.botId] ?? 0) !== allowed.get(id,d.botId)?.revision)) {
      fail(409, 'The destinations changed. Review the post again.')
    }
    const capacity = this.channels.calendar()
    if (capacity && !capacity.fits(this.now(),targets)) {
      fail(409,'A selected destination has reached its daily limit. Leave the post scheduled or change its destinations.')
    }
    this.unlink(id)
    const confirmed = await this.#deliver(post,userId)
    if (confirmed !== pending.length || this.post(id).state !== 'sent') {
      fail(502, 'Delivery was not fully confirmed. Review the post and destinations before retrying.')
    }
    return {state:'sent'}
  }

  deletionBlock(receipt) {
    if (receipt.deletedAt != null) return 'This message was already deleted.'
    if (!receipt.sentMessageId || !receipt.sentTarget || receipt.sentAt == null) {
      return 'Relay has no message ID for this delivery. Delete it in the original chat.'
    }
    if (!receipt.sentAccountId || receipt.sentAccountId !== receipt.accountId) return 'The original bot is disconnected.'
    if (receipt.platform === 'telegram' && this.now() - receipt.sentAt >= 48 * 60 * minute) {
      return 'Telegram’s 48-hour deletion window has closed.'
    }
    if (!this.deliveryEnabled) return 'Delivery is disabled on the server.'
    return ''
  }

  // A delivery is immutable once in History. The browser identifies the copy
  // by its Relay IDs and can never supply a provider message ID or destination.
  async deleteDelivery(postId, botId, userId) {
    if (!this.scope(userId).admin) fail(403, 'Only the owner can delete a bot message.')
    const receipt = this.db.prepare(`SELECT d.*,b.platform,b.accountId FROM deliveries d
      JOIN posts p ON p.id=d.postId JOIN bots b ON b.id=d.botId
      WHERE d.postId=? AND d.botId=? AND p.state='sent' AND d.status='sent'`).get(postId,botId)
    if (!receipt) fail(404, 'Sent message not found.')
    const blocked = this.deletionBlock(receipt)
    if (blocked) fail(409,blocked)
    const key = postId+'/'+botId
    if (this.deleting.has(key)) fail(409, 'Deletion is already in progress.')
    this.deleting.add(key)
    try {
      if (!this.demo) {
        const bot = {platform:receipt.platform,target:receipt.sentTarget,token:this.destinations.token(receipt.sentAccountId)}
        await deleteMessage(bot,receipt.sentMessageId,this.botFetch)
      }
      // Keep the sent receipt, delivery count and retry protection intact.
      const deletedAt = this.now()
      this.db.prepare('UPDATE deliveries SET deletedAt=? WHERE postId=? AND botId=?').run(deletedAt,postId,botId)
      return {deletedAt}
    } catch (e) {
      fail(502, e instanceof BotError ? e.message : 'Deletion was not confirmed. Check the original chat before retrying.')
    } finally {
      this.deleting.delete(key)
    }
  }

  async #deliver(post, requestedBy = null, following = false) {
    const now = this.now()
    const automaticId = !requestedBy && !post.manual ? post.id : null
    this.busy = true
    try {
      // A manual send or late worker can use a slot after the schedule was
      // calculated. A linked pair still needs room for both posts together.
      const pair = this.db.prepare('SELECT secondId FROM post_pairs WHERE firstId=?').get(post.id)
      if (pair) {
        const capacity = this.channels.calendar({automaticId,now})
        const next = capacity ? capacity.next(now,this.channels.pending(post.id,pair.secondId)) : now
        if (next !== now) {
          this.atomic(()=>{
            if (next===null) this.holdPair(post.id,pair.secondId)
            else this.db.prepare('UPDATE posts SET scheduledAt=NULL WHERE id IN (?,?)').run(post.id,pair.secondId)
            this.reschedule({sentTo:new Set()})
          })
          return 0
        }
      }
      this.db.prepare("UPDATE posts SET state='sending' WHERE id=?").run(post.id)
      const targets = this.db.prepare(`SELECT botId FROM deliveries
        WHERE postId=? AND status='pending' ORDER BY rowid`).all(post.id)
      const permitted = this.db.prepare(`SELECT b.*, a.admin AS byOwner FROM permitted_deliveries p
        JOIN deliveries d ON d.postId=p.postId AND d.botId=p.botId
        JOIN accounts a ON a.id=d.authorizedBy
        JOIN bots b ON b.id=p.botId WHERE p.postId=? AND p.botId=?`)
      const mark = this.db.prepare('UPDATE deliveries SET status=?,error=? WHERE postId=? AND botId=?')
      const attempted = new Set()
      let memberJob = false
      let deferred = false
      let confirmed = 0
      const canSend = this.db.prepare(`SELECT 1 FROM accounts a WHERE a.id=? AND
        (a.admin=1 OR EXISTS(SELECT 1 FROM member_destinations WHERE memberId=a.id AND botId=?))`)
      for (const {botId} of targets) {
        // Grants may change during a previous await. Never send from a cached
        // bot list or cache decrypted tokens across provider requests.
        const bot = permitted.get(post.id,botId)
        if (!bot) continue
        if (requestedBy && (!this.deliveryEnabled || this.config().paused || !canSend.get(requestedBy,botId))) {
          mark.run('failed','Manual delivery stopped. Review access and pipeline status.',post.id,botId)
          continue
        }
        if (!bot.byOwner) memberJob = true
        const at = this.now()
        // The pair already acquired its joint reservation before either
        // post started. A custom time added while the first send is in
        // flight must wait. Recheck actual receipts and permissions anyway.
        const reserveFor = pair || following ? null : automaticId
        if (bot.dailyLimit!=null && !this.channels.calendar({automaticId:reserveFor,now:at}).fits(at,[botId])) {
          deferred = true
          continue
        }
        attempted.add(botId)
        mark.run('sending', null, post.id, bot.id)
        let messageId
        try {
          messageId = this.demo ? 'simulated' : await this.send({ ...bot, token: this.destinations.token(bot.accountId) }, post, this.botFetch)
        } catch (e) {
          mark.run('failed', e.message, post.id, bot.id)
          continue
        }
        const sentAt = this.now()
        this.atomic(()=>{
          this.db.prepare(`UPDATE deliveries SET status='sent',error=NULL,sentLabel=?,sentMessageId=?,
            sentAccountId=?,sentTarget=?,sentAt=?,historyAt=? WHERE postId=? AND botId=?`)
            .run(bot.group,typeof messageId === 'string' ? messageId : null,bot.accountId,bot.target,sentAt,sentAt,post.id,bot.id)
          this.channels.record(post.id,bot,sentAt)
        })
        confirmed++
      }
      const followUp = this.atomic(() => {
        this.cancelRevoked(post.id)
        let requeue = false
        if (!this.settleIfEmpty(post.id)) {
          requeue = deferred && !!this.db.prepare("SELECT 1 FROM deliveries WHERE postId=? AND status='pending'").get(post.id)
          if (requeue) {
            // Leave only unsent copies pending. Confirmed destinations are
            // immutable and won't be retried when the next day starts.
            // Preserve the original due time for FIFO ordering when several
            // posts spill over, even after a restart or a later reflow.
            this.db.prepare(`UPDATE posts SET state='queued',rolloverAt=coalesce(rolloverAt,scheduledAt),
              scheduledAt=NULL,manual=0 WHERE id=?`).run(post.id)
          } else this.db.prepare("UPDATE posts SET state='failed',scheduledAt=NULL,completedAt=? WHERE id=?").run(this.now(),post.id)
        }
        // An explicit send does not consume an automatic slot, move another
        // post or wake an overdue backlog.
        if (!requestedBy && attempted.size) {
          this.db.prepare('UPDATE settings SET lastRun=?').run(now)
          // Daily slots already account for this send. Keep the promised
          // times stable until a queue change or a missed slot requires a reflow.
          if (!requeue && !this.config().daily) this.reschedule({sentTo:memberJob ? attempted : undefined})
        }
        // Re-read after all provider awaits. Removing, holding or separately
        // scheduling the follower while the first sends cancels the link.
        const follow = !requestedBy && this.finishPair(post.id)
        if (requeue) {
          const affected = new Set([...attempted,...this.channels.pending(post.id)])
          this.reschedule({sentTo:memberJob ? affected : undefined})
        }
        return follow
      })
      if (followUp && this.deliveryEnabled && !this.config().paused && this.now() >= followUp.undoUntil) {
        await this.#deliver(followUp,null,true)
      }
      return confirmed
    } finally {
      this.busy = false
    }
  }
}
