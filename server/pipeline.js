import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { checkBot, sendPost } from './bots.js'
import { Accounts } from './accounts.js'
import { parseDaily, spreadTimes } from './daily.js'
import { Destinations } from './destinations.js'
import { PostReader } from './history.js'

export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

const minute = 60_000
const digest = token => createHash('sha256').update(token).digest('hex')
const roundUp = value => Math.ceil(value / minute) * minute

function preview(input) {
  let url
  try { url = new URL(input.url) } catch { fail(400, 'Paste a link to a post on X.') }
  const match = url.pathname.match(/^\/(\w{1,15}|i\/web)\/status\/(\d{1,22})(?:\/|$)/)
  if (!/^https?:$/.test(url.protocol) || (!/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname) && url.hostname !== 'fxtwitter.com') || !match) {
    fail(400, 'Use an X post URL like https://x.com/name/status/123.')
  }
  const clean = (str, max) => typeof str === 'string' ? str.trim().slice(0, max) : ''
  const media = value => {
    try {
      const src = new URL(value)
      if (src.origin === 'https://pbs.twimg.com' && !src.username && !src.password && src.href.length <= 2048) return src.href
    } catch {}
    return ''
  }
  const fallback = typeof input.handle === 'string' && /^\w{1,15}$/.test(input.handle) ? input.handle : ''
  const handle = ['i', 'i/web'].includes(match[1]) ? fallback : match[1]
  return {
    url: 'https://' + (url.hostname === 'fxtwitter.com' ? 'fxtwitter.com/' : 'x.com/') + match[1] + '/status/' + match[2],
    authorName: clean(input.authorName, 120), handle, text: clean(input.text, 26000),
    imageUrl: media(input.imageUrl), avatarUrl: media(input.avatarUrl),
  }
}

export class Pipeline {
  constructor(db, { key, accounts = new Accounts(db), demo = false, deliveryEnabled = true, manualOnly = false, now = Date.now, send = sendPost, check = checkBot, checkIdentity }) {
    this.db = db
    this.accounts = accounts
    this.key = key
    this.demo = demo
    this.deliveryEnabled = deliveryEnabled
    this.manualOnly = manualOnly
    this.now = now
    this.send = send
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
      CREATE TABLE IF NOT EXISTS deliveries (
        postId TEXT REFERENCES posts(id) ON DELETE CASCADE, botId TEXT REFERENCES bots(id),
        status TEXT, error TEXT, authorizedBy TEXT, PRIMARY KEY(postId, botId)
      );
    `)
    this.atomic(() => {
      if (!db.prepare('PRAGMA table_info(settings)').all().some(column => column.name === 'daily')) {
        db.exec('ALTER TABLE settings ADD COLUMN daily TEXT')
      }
      this.destinations.migrate()
      this.reader = new PostReader(this)
      // Legacy rows only identify the original submitter. No implicit grants.
      if (!db.prepare("PRAGMA table_info(deliveries)").all().some(column => column.name === 'authorizedBy')) {
        db.exec(`ALTER TABLE deliveries ADD COLUMN authorizedBy TEXT;
          UPDATE deliveries SET authorizedBy=(SELECT creator FROM posts WHERE id=deliveries.postId)`)
      }
      db.exec(`CREATE VIEW IF NOT EXISTS permitted_deliveries AS
        SELECT d.postId,d.botId FROM deliveries d
          JOIN accounts a ON a.id=d.authorizedBy
          JOIN bots b ON b.id=d.botId AND b.accountId IS NOT NULL
        WHERE a.admin=1 OR EXISTS (SELECT 1 FROM member_destinations m
          WHERE m.memberId=a.id AND m.botId=d.botId)`)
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
    if (buffer === undefined) buffer = current.buffer
    if (paused === undefined) paused = current.paused
    if (typeof paused !== 'boolean' || !Number.isInteger(buffer) || buffer < 1 || buffer > 10080) {
      fail(400, 'Choose a buffer between 1 and 10,080 minutes.')
    }
    this.atomic(() => {
      this.db.prepare('UPDATE settings SET buffer=?,paused=?,daily=?').run(buffer, +paused, window && JSON.stringify(window))
      const changed = JSON.stringify(window) !== JSON.stringify(current.daily)
      const missed = current.paused && !paused && this.db.prepare(
        "SELECT 1 FROM posts WHERE state='queued' AND manual=0 AND scheduledAt<? LIMIT 1"
      ).get(this.now())
      if (!window || changed || missed) this.reschedule({resetBuffer:!!current.daily && !window})
    })
  }

  bots() { return this.destinations.list() }

  scope(userId) {
    const account = this.db.prepare('SELECT admin FROM accounts WHERE id=?').get(userId)
    if (!account) fail(401, 'Sign in to continue.')
    const admin = !!account.admin
    const ids = admin ? this.bots().map(b => b.id) : this.db.prepare(`
      SELECT b.id FROM bots b JOIN member_destinations m ON m.botId=b.id
      WHERE m.memberId=? AND b.accountId IS NOT NULL ORDER BY b.rowid`).all(userId).map(b => b.id)
    return { id:userId, admin, ids:new Set(ids) }
  }

  changeAccess(userId, botIds) {
    this.atomic(() => {
      this.accounts.replaceDestinations(userId, botIds)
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
  cancelRevoked(postId = null) {
    const removed = this.db.prepare(`DELETE FROM deliveries
      WHERE ${postId === null ? '' : 'postId=? AND '}status IN ('pending','failed') AND NOT EXISTS (
        SELECT 1 FROM permitted_deliveries p WHERE p.postId=deliveries.postId AND p.botId=deliveries.botId
      ) RETURNING postId`).all(...(postId===null ? [] : [postId]))
    let changed = false
    for (const id of new Set(removed.map(row => row.postId))) {
      this.db.prepare('UPDATE posts SET undoHash=NULL WHERE id=?').run(id)
      const {state} = this.post(id)
      if (state !== 'sending' && this.settleIfEmpty(id) && state === 'queued') changed = true
    }
    if (changed && this.config().daily) this.reschedule()
  }

  settleIfEmpty(id) {
    const remaining = this.db.prepare('SELECT status FROM deliveries WHERE postId=?').all(id)
    if (remaining.some(d => d.status !== 'sent')) return false
    const sent = remaining.length > 0
    this.db.prepare('UPDATE posts SET state=?,scheduledAt=NULL,manual=0,completedAt=? WHERE id=?')
      .run(sent ? 'sent' : 'held', sent ? this.now() : null, id)
    return true
  }

  async connect(input) {
    return this.destinations.connect(input)
  }

  disconnect(id) {
    this.atomic(() => {
      this.destinations.disconnect(id)
      this.cancelRevoked()
    })
  }

  // Fixed times take priority. Fit automatic items into the gaps, preserving their order.
  reschedule({member, sentTo, resetBuffer = false} = {}) {
    const config = this.config()
    const { buffer, lastRun, daily } = config
    const gap = buffer * minute
    const queue = this.db.prepare("SELECT id,creator,manual,scheduledAt,undoUntil FROM posts WHERE state='queued' ORDER BY scheduledAt IS NULL, scheduledAt, rowid").all()
    // Only the owner's changes may move other people's posts. A member
    // can redistribute their own fully managed automatic posts in daily mode.
    const fixed = []
    const auto = []
    const routes = this.db.prepare('SELECT botId FROM deliveries WHERE postId=?')
    for (const post of queue) {
      // Member-triggered delivery drift can be corrected only on routes that
      // were actually sent. Keep other queues' reserved slots in place.
      const protectedTime = sentTo && routes.all(post.id).some(d => !sentTo.has(d.botId))
      const preserveExisting = member && (!daily || post.creator !== member.id ||
        routes.all(post.id).some(d => !member.ids.has(d.botId)))
      if (post.manual || ((preserveExisting || protectedTime) && post.scheduledAt !== null)) {
        fixed.push(post.scheduledAt)
      } else auto.push(post)
    }
    const update = this.db.prepare('UPDATE posts SET scheduledAt=? WHERE id=?')
    if (daily) {
      const times = spreadTimes(config,this.now(),auto,fixed)
      auto.forEach((post,i) => {
        if (post.scheduledAt !== times[i]) update.run(times[i],post.id)
      })
      return
    }
    // Keep the exact gap after a tick, even if the timer ran a fraction of a second late.
    let slot = Math.max(lastRun ? lastRun + gap : resetBuffer ? roundUp(this.now()) : auto[0]?.scheduledAt || 0, this.now())
    if (member) {
      for (const p of queue) if (!p.manual && p.scheduledAt !== null) slot = Math.max(slot, p.scheduledAt + gap)
    }
    for (const post of auto) {
      if (sentTo && post.scheduledAt !== null) slot = Math.max(slot,post.scheduledAt)
      if (slot < post.undoUntil) slot = roundUp(post.undoUntil)
      for (const time of fixed) {
        if (time >= slot + gap) break
        if (time > slot - gap) slot = roundUp(time + gap)
      }
      update.run(slot, post.id)
      slot += gap
    }
  }

  post(id) {
    const row = this.db.prepare('SELECT * FROM posts WHERE id=?').get(id)
    if (!row) fail(404, 'This post is no longer in the pipeline.')
    return row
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
      const xId = post.url?.match(/\/status\/(\d{1,22})$/)?.[1]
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

  validateTargets(targets, scope) {
    if (!Array.isArray(targets) || new Set(targets).size !== targets.length ||
        !targets.every(id => typeof id === 'string' && scope.ids.has(id))) {
      fail(403, 'Select only destinations available to this login.')
    }
  }

  add(input, userId) {
    const scope = this.scope(userId)
    const post = preview(input)
    const id = randomUUID()
    const token = randomBytes(24).toString('base64url')
    const now = this.now()
    const targets = input.targets === undefined ? [...scope.ids] : input.targets
    this.validateTargets(targets,scope)
    this.atomic(() => {
      const statusId = post.url.split('/').pop()
      const samePost = this.db.prepare("SELECT id,creator FROM posts WHERE url LIKE ? AND state!='sent'").all('%/status/' + statusId)
      for (const other of samePost) {
        const routes = this.db.prepare('SELECT botId,status FROM deliveries WHERE postId=?').all(other.id)
        if (this.activeAccess(scope,other,routes)) fail(409, 'This post is already in Relay.')
      }
      this.db.prepare("INSERT INTO posts VALUES (?,?,?,?,?,?,?,?,?,?,?,'held',NULL,0,NULL)")
        .run(id, post.url, post.handle, post.authorName, post.text, post.avatarUrl, post.imageUrl, userId, now, digest(token), now + 10_000)
      this.update(id, { targets, mode: input.hold || !targets.length ? 'hold' : 'auto' }, scope)
    })
    return { post: { id, state: this.post(id).state }, undoToken: token }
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

  remove(id,userId,extension = null) {
    const scope = this.scope(userId)
    this.atomic(() => {
      if (extension) {
        // A stale checkmark must never remove a newer capture of the same URL.
        const [saved] = this.extensionSaved(scope,extension.statusId)
        if (!saved?.removable || saved.id!==id) fail(409, 'This post changed. Check the pipeline in Relay.')
      }
      const {post,canManage} = this.requireAccess(id,scope)
      if (!canManage) fail(403, 'You cannot remove this post.')
      this.db.prepare('DELETE FROM posts WHERE id=?').run(id)
      if (post.state === 'queued' && (scope.admin || this.config().daily)) {
        this.reschedule({member:scope.admin ? null : scope})
      }
    })
  }

  edit(id, body, userId) {
    const scope = this.scope(userId)
    this.atomic(() => {
      this.update(id,body,scope)
      // An old extension receipt cannot erase later portal decisions.
      this.db.prepare('UPDATE posts SET undoHash=NULL WHERE id=?').run(id)
    })
  }

  update(id, { mode, targets, scheduledAt }, scope) {
    const {post,visible,canManage} = this.requireAccess(id,scope)
    if (!canManage && (mode !== undefined || scheduledAt !== undefined || targets === undefined || post.state === 'failed')) {
      fail(403, 'Only destination choices can be changed on this post.')
    }
    if (targets !== undefined) {
      this.validateTargets(targets,scope)
      // Separate captures can coexist for disjoint destinations. Match
      // the creation check when deciding which assignments are still active.
      const others = this.db.prepare("SELECT id,creator FROM posts WHERE url LIKE ? AND state!='sent'").all('%/status/'+post.url.split('/').pop())
      for (const other of others) {
        if (other.id === id) continue
        const routes = this.db.prepare('SELECT botId,status FROM deliveries WHERE postId=?').all(other.id)
        if (this.activeAccess(scope,other,routes) && routes.some(d => targets.includes(d.botId))) {
          fail(409, 'This post is already assigned to that destination.')
        }
      }
      // A target list replaces only visible, unsent selections. Retain the
      // original authorizer for unchanged legs and every confirmed receipt.
      const drop = this.db.prepare("DELETE FROM deliveries WHERE postId=? AND botId=? AND status!='sent'")
      for (const d of visible) if (!targets.includes(d.botId)) drop.run(id,d.botId)
      const insert = this.db.prepare(`INSERT OR IGNORE INTO deliveries
        (postId,botId,status,authorizedBy) VALUES(?,?,'pending',?)`)
      for (const t of targets) insert.run(id,t,scope.id)
    }
    if (!canManage) {
      this.settleIfEmpty(id)
      return
    }
    const empty = this.settleIfEmpty(id)
    if (empty && mode && mode !== 'hold') fail(400, 'Choose a destination first.')
    if (!empty && (mode === 'hold' || (!mode && post.state === 'failed' && targets))) {
      this.db.prepare("UPDATE posts SET state='held',scheduledAt=NULL,manual=0 WHERE id=?").run(id)
    } else if (mode === 'auto' || mode === 'manual') {
      const manual = mode === 'manual'
      if (manual && (!Number.isSafeInteger(scheduledAt) || scheduledAt < Math.max(post.undoUntil, this.now() + 1000) || scheduledAt > 8.64e15)) {
        fail(400, 'Choose a future time, allowing at least ten seconds for undo.')
      }
      // Scheduling or explicitly retrying is a new decision by this actor.
      this.db.prepare("UPDATE deliveries SET status='pending',error=NULL,authorizedBy=? WHERE postId=? AND status!='sent'").run(scope.id,id)
      this.db.prepare("UPDATE posts SET state='queued',scheduledAt=?,manual=? WHERE id=?").run(manual ? scheduledAt : null, +manual, id)
    } else if (mode !== undefined && mode !== 'hold') fail(400, 'Unknown scheduling option.')
    if (!this.config().daily || mode === 'manual' || mode === 'auto' || (post.state === 'queued' && (empty || mode === 'hold'))) {
      this.reschedule({member:scope.admin ? null : scope})
    }
  }

  async tick() {
    if (!this.deliveryEnabled || this.manualOnly || this.busy || this.config().paused) return
    const now = this.now()
    const post = this.db.prepare(`SELECT * FROM posts WHERE state='queued' AND scheduledAt<=?
      AND undoUntil<=? ORDER BY scheduledAt, rowid LIMIT 1`).get(now, now)
    // A sleeping or restarted worker can miss an entire window. Re-plan
    // overdue automatic work instead of flushing the backlog after closing.
    if (post && !post.manual && now >= post.scheduledAt + minute && this.config().daily) {
      this.atomic(() => this.reschedule())
      return
    }
    if (post) await this.#deliver(post)
  }

  async sendNow(id, userId, {targets,scheduledAt,revisions}) {
    if (!this.deliveryEnabled) fail(403, 'Delivery is disabled on the server.')
    const scope = this.scope(userId)
    if (this.manualOnly && !scope.admin) fail(403, 'Only the owner can send in manual mode.')
    const {post,visible,canManage} = this.requireAccess(id,scope)
    if (!canManage) fail(403, 'Access to the entire post is required.')
    if (this.config().paused) fail(409, 'The pipeline is paused.')
    if (this.busy) fail(409, 'A delivery is already in progress. Please wait.')
    if (post.state !== 'queued' || !Number.isSafeInteger(scheduledAt) || scheduledAt !== post.scheduledAt) {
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
    const confirmed = await this.#deliver(post,userId)
    if (confirmed !== pending.length || this.post(id).state !== 'sent') {
      fail(502, 'Delivery was not fully confirmed. Review the post and destinations before retrying.')
    }
    return {state:'sent'}
  }

  async #deliver(post, requestedBy = null) {
    const now = this.now()
    this.busy = true
    try {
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
        attempted.add(botId)
        if (!bot.byOwner) memberJob = true
        mark.run('sending', null, post.id, bot.id)
        try {
          if (!this.demo) await this.send({ ...bot, token: this.destinations.token(bot.accountId) }, post)
        } catch (e) {
          mark.run('failed', e.message, post.id, bot.id)
          continue
        }
        this.db.prepare("UPDATE deliveries SET status='sent',error=NULL,sentLabel=? WHERE postId=? AND botId=?")
          .run(bot.group,post.id,bot.id)
        confirmed++
      }
      this.atomic(() => {
        this.cancelRevoked(post.id)
        if (!this.settleIfEmpty(post.id)) {
          this.db.prepare("UPDATE posts SET state='failed',scheduledAt=NULL,completedAt=? WHERE id=?").run(this.now(),post.id)
        }
        // An explicit send does not consume an automatic slot, move another
        // post or wake an overdue backlog.
        if (!requestedBy && attempted.size) {
          this.db.prepare('UPDATE settings SET lastRun=?').run(now)
          // Daily slots already account for this send. Keep the promised
          // times stable until a queue change or a missed slot requires a reflow.
          if (!this.config().daily) this.reschedule({sentTo:memberJob ? attempted : undefined})
        }
      })
      return confirmed
    } finally {
      this.busy = false
    }
  }
}
