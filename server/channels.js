import {channelCalendar, dateStart, localDate, parseZone, shiftDate} from './daily.js'
import {fail} from './destinations.js'
import {channelPlan} from './forecast.js'

const serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const changed = () => fail(409,'The channel limits, destinations or time zone changed. Review them again.')

// A destination is the stable key shared by the schedule, grants and deliveries.
// The main destination uses the same quota after the highlight permission check.
export class ChannelLimits {
  constructor(queue) {
    this.queue = queue
    this.db = queue.db
    const db = this.db
    if (!db.prepare('PRAGMA table_info(settings)').all().some(c=>c.name==='limitTimeZone')) {
      db.exec('ALTER TABLE settings ADD COLUMN limitTimeZone TEXT')
    }
    if (!db.prepare('PRAGMA table_info(bots)').all().some(c=>c.name==='dailyLimit')) {
      db.exec('ALTER TABLE bots ADD COLUMN dailyLimit INTEGER CHECK(dailyLimit BETWEEN 1 AND 1440)')
    }
    if (!db.prepare('PRAGMA table_info(posts)').all().some(c=>c.name==='rolloverAt')) {
      db.exec('ALTER TABLE posts ADD COLUMN rolloverAt INTEGER')
    }
    // Keep a minimal receipt independent of the queue. Removing a partially
    // sent post or deleting its provider message must not refund capacity.
    db.exec(`CREATE TABLE IF NOT EXISTS channel_sends(postId TEXT NOT NULL, botId TEXT NOT NULL, sentAt INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS channel_sends_by_time ON channel_sends(sentAt,botId);`)
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='channel_sends_by_post'").get()) {
      // Reconcile the first version of the ledger too. It skipped confirmed
      // copies from older partial deliveries with no per-channel timestamp.
      db.exec(`CREATE INDEX channel_sends_by_post ON channel_sends(postId,botId);
        INSERT INTO channel_sends(postId,botId,sentAt)
          SELECT d.postId,d.botId,coalesce(d.sentAt,d.historyAt) FROM deliveries d
          WHERE d.status='sent' AND coalesce(d.sentAt,d.historyAt) IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM channel_sends s WHERE s.postId=d.postId AND s.botId=d.botId);`)
    }
    if (!db.prepare('PRAGMA table_info(channel_sends)').all().some(c=>c.name==='discordTarget')) {
      // A reconnected Discord channel gets a new destination ID. Only a
      // recorded send target can establish which channel received an older
      // message. Never infer it from today's editable destination or label.
      db.exec(`ALTER TABLE channel_sends ADD COLUMN discordTarget TEXT;
        UPDATE channel_sends SET discordTarget=(
          SELECT d.sentTarget FROM deliveries d JOIN bots b ON b.id=d.botId
          WHERE d.postId=channel_sends.postId AND d.botId=channel_sends.botId
            AND d.status='sent' AND b.platform='discord');`)
    }
  }

  zone() {
    return this.queue.config().daily?.timeZone ??
      this.db.prepare('SELECT limitTimeZone FROM settings WHERE id=1').get().limitTimeZone ?? serverZone
  }

  active() {
    return !!this.db.prepare('SELECT 1 FROM bots WHERE dailyLimit IS NOT NULL AND accountId IS NOT NULL LIMIT 1').get()
  }

  today(timeZone,now=this.queue.now()) {
    const date = localDate(timeZone,now)
    return [dateStart(timeZone,date),dateStart(timeZone,shiftDate(date,1))]
  }

  record(postId,bot,sentAt) {
    this.db.prepare('INSERT INTO channel_sends(postId,botId,sentAt,discordTarget) VALUES(?,?,?,?)')
      .run(postId,bot.id,sentAt,bot.platform==='discord' ? bot.target : null)
  }

  counts(bots,bounds) {
    const counts=new Map()
    const channels=new Map(bots.filter(b=>b.platform==='discord').map(b=>[b.target,b.id]))
    const rows=this.db.prepare(`SELECT botId,discordTarget,count(*) AS n FROM channel_sends
      WHERE sentAt>=? AND sentAt<? GROUP BY botId,discordTarget`)
    const add=(id,n)=>counts.set(id,(counts.get(id) ?? 0)+n)
    for (const {botId,discordTarget,n} of rows.iterate(...bounds)) {
      add(botId,n)
      const current=channels.get(discordTarget)
      if (current && current!==botId) add(current,n)
    }
    return counts
  }

  summary(bots,posts,mainBotId) {
    const limitTimeZone = this.zone()
    const now = this.queue.now()
    const counts = this.counts(bots,this.today(limitTimeZone,now))
    const summary = {limitTimeZone,bots:bots.map(b=>({...b,sentToday:counts.get(b.id) ?? 0}))}
    if (mainBotId || bots.some(b=>b.dailyLimit!=null)) {
      // Use the same order as dispatch without exposing internal priorities
      // on cards or in the API. A delayed copy can have a later displayed time.
      const order = new Map(this.db.prepare(`SELECT id FROM posts WHERE state='queued'
        ORDER BY coalesce(rolloverAt,scheduledAt),rowid`).all().map((row,i)=>[row.id,i]))
      const config=this.queue.config()
      const used=config.daily?.limit ? this.queue.sentToday() : 0
      summary.channelPlan = channelPlan({posts,bots:summary.bots,mainBotId,timeZone:limitTimeZone,now,order,config,used})
    }
    return summary
  }

  // One workspace slot per post on each day it delivered anything, even
  // when some other copies are deferred. Never count the same post twice.
  postTimes(timeZone) {
    const bounds = this.today(timeZone)
    return this.db.prepare(`SELECT min(at) AS at FROM (
        SELECT postId,sentAt AS at FROM channel_sends WHERE sentAt>=? AND sentAt<?
        UNION ALL
        SELECT id,completedAt FROM posts WHERE state='sent' AND completedAt>=? AND completedAt<?
          AND NOT EXISTS (SELECT 1 FROM channel_sends s WHERE s.postId=posts.id)
      ) GROUP BY postId`).all(...bounds,...bounds).map(row=>row.at)
  }

  // A member can reserve a custom time without moving another creator's
  // automatic slots. Include those reservations at dispatch just as the
  // daily planner does, even when the custom time is outside the window.
  customCount(timeZone,now) {
    const [,end]=this.today(timeZone,now)
    return this.db.prepare(`SELECT count(*) AS n FROM posts p
      WHERE p.state='queued' AND p.manual=1 AND p.scheduledAt<?
        AND EXISTS (SELECT 1 FROM permitted_deliveries allowed
          JOIN deliveries d ON d.postId=allowed.postId AND d.botId=allowed.botId
          WHERE allowed.postId=p.id AND d.status='pending')`).get(end).n
  }

  // Check inside the mutation, including a member's partial target edit.
  // A conflicting pair must never invalidate unrelated worker transactions.
  checkPair(id=null) {
    const conflict = this.db.prepare(`SELECT 1 FROM post_pairs pair
      JOIN deliveries a ON a.postId=pair.firstId AND a.status='pending'
      JOIN deliveries b ON b.postId=pair.secondId AND b.status='pending' AND b.botId=a.botId
      JOIN bots route ON route.id=a.botId AND route.dailyLimit=1
      WHERE ? IS NULL OR pair.firstId=? OR pair.secondId=? LIMIT 1`).get(id,id,id)
    if (conflict) fail(409,'A linked pair requires two messages in a channel limited to one per day. Unpair the posts or raise its limit.')
  }

  configure({timeZone,previousTimeZone,limits},userId,record) {
    const queue = this.queue
    if (!queue.scope(userId).admin) fail(403,'Only the owner can change channel limits.')
    if (queue.busy) fail(409,'Wait for the current delivery to finish.')
    const zone = parseZone(timeZone)
    const current = this.zone()
    if (previousTimeZone!==current || (queue.config().daily && zone!==current)) changed()
    if (!Array.isArray(limits) || !limits.length || new Set(limits.map(row=>row?.id)).size!==limits.length) {
      fail(400,'Supply one limit per destination.')
    }
    const bots = new Map(queue.bots().map(b=>[b.id,b]))
    if (limits.length!==bots.size) changed()
    queue.atomic(()=>{
      const changes=[]
      const update = this.db.prepare('UPDATE bots SET dailyLimit=? WHERE id=?')
      for (const row of limits) {
        const bot = bots.get(row?.id)
        if (!bot || bot.revision!==row.revision || bot.dailyLimit!==row.previousLimit) changed()
        const {limit} = row
        if (limit!==null && (!Number.isInteger(limit) || limit<1 || limit>1440)) {
          fail(400,'Choose a whole number from 1 to 1,440 or leave the limit blank.')
        }
        if (bot.dailyLimit!==limit) {
          changes.push({id:bot.id,platform:bot.platform,group:bot.group,previousLimit:bot.dailyLimit,limit})
          update.run(limit,bot.id)
        }
      }
      this.db.prepare('UPDATE settings SET limitTimeZone=? WHERE id=1').run(zone)
      this.checkPair()
      queue.reschedule({resetBuffer:true})
      record?.('channel-limits.updated',{timeZone:zone,previousTimeZone:current,changes})
    })
  }

  // Construct from confirmed sends each time a plan or a dispatch starts.
  // No capacity is consumed merely by a failed or unconfirmed provider call.
  calendar({automaticId,now=this.queue.now()}={}) {
    const rows = this.db.prepare('SELECT id,dailyLimit,platform,target FROM bots WHERE accountId IS NOT NULL AND dailyLimit IS NOT NULL').all()
    if (!rows.length) return null
    const timeZone = this.zone()
    const [start,end] = this.today(timeZone,now)
    const counts=this.counts(rows,[start,end])
    const sent=rows.filter(b=>counts.has(b.id)).map(b=>({botId:b.id,sentAt:now,count:counts.get(b.id)}))
    const limits = new Map(rows.map(b=>[b.id,b.dailyLimit]))
    const calendar = channelCalendar({timeZone,limits,sent})
    // The scheduler reserves each fixed-time channel copy independently.
    // Observe the same reservations when an automatic send becomes due.
    if (automaticId) {
      const custom = this.db.prepare(`SELECT d.botId FROM posts p
        JOIN deliveries d ON d.postId=p.id AND d.status='pending'
        JOIN permitted_deliveries ok ON ok.postId=d.postId AND ok.botId=d.botId
        WHERE p.state='queued' AND p.manual=1 AND p.scheduledAt<?`)
      for (const row of custom.iterate(end)) calendar.reserve(now,[row.botId])
      // A protected time can precede an older copy on the same day. The
      // newer post can still use its other channels, without taking the slot
      // promised to the earlier one. A linked pair needs room for both.
      const ahead = this.db.prepare(`SELECT p.id,pair.secondId FROM posts p
        JOIN posts current ON current.id=? LEFT JOIN post_pairs pair ON pair.firstId=p.id
        WHERE p.state='queued' AND p.manual=0 AND p.scheduledAt<?
          AND (coalesce(p.rolloverAt,p.scheduledAt),p.rowid) <
              (coalesce(current.rolloverAt,current.scheduledAt),current.rowid)
          AND NOT EXISTS (SELECT 1 FROM post_pairs WHERE secondId=p.id)
        ORDER BY coalesce(p.rolloverAt,p.scheduledAt),p.rowid`)
      for (const {id,secondId} of ahead.iterate(automaticId,end)) {
        const targets=this.pending(id,secondId)
        if (secondId) calendar.reserve(now,targets)
        else for (const route of targets) calendar.reserve(now,[route])
      }
    }
    return calendar
  }

  pending(id,secondId=null) {
    this.pendingRoutes ??= this.db.prepare(`SELECT d.botId FROM deliveries d JOIN permitted_deliveries p
      ON p.postId=d.postId AND p.botId=d.botId WHERE d.postId IN (?,?) AND d.status='pending'`)
    return this.pendingRoutes.all(id,secondId).map(r=>r.botId)
  }

  // A protected time on a mixed post may only be for its other channel.
  // Find the copies that can actually use those times, giving earlier work
  // its turn before reserving the protected copies in the new calendar.
  reserveFixed(capacity,entries) {
    const now = this.queue.now()
    const previous = entries.some(({post,locked})=>!post.manual && locked) && this.calendar({now})
    for (const {post} of entries) if (post.manual) {
      const time=Math.max(now,post.scheduledAt)
      for (const id of post.channels) {
        capacity.reserve(time,[id])
        if (previous) previous.reserve(time,[id])
      }
    }
    if (!previous) return
    for (const {post,locked} of entries) {
      if (post.manual) continue
      const time=Math.max(now,post.scheduledAt)
      const groups=post.secondId ? [post.channels] : post.channels.map(id=>[id])
      for (const group of groups) {
        const available=previous.next(time,group)
        if (available===null) continue
        previous.reserve(available,group)
        if (locked && available===time) capacity.reserve(time,group)
      }
    }
  }
}
