import {channelCalendar, dateStart, localDate, scheduleEnd, shiftDate, windowSlots} from './daily.js'

// Group board posts into what the worker dispatches together: a post or a pair.
function dispatchUnits(posts, pending, now, order) {
  const units = []
  posts.forEach((post,i) => {
    let members = [post], time = post.scheduledAt
    if (post.pairPosition === 2) {
      // The first post normally brings its follower along. Once it is sending,
      // the follower goes out on its own straight after it.
      if (posts[i-1]?.pairPosition !== 1 || posts[i-1].state !== 'sending') return
      time = 0
    } else if (post.pairPosition === 1) {
      if (posts[i+1]?.pairPosition !== 2) return
      members = [post,posts[i+1]]
    }
    if (members.some(p=>p.state !== 'queued') || !Number.isFinite(time) || time >= scheduleEnd) return
    const copies = members.flatMap(p=>pending(p).map(d=>({postId:p.id,botId:d.botId})))
    if (copies.length) units.push({at:Math.max(time,now),time,priority:order?.get(post.id) ?? 0,createdAt:post.createdAt,
      i,copies,dayChoice:post.dayChoice,pair:members.length===2,following:post.pairPosition===2,manual:!!post.manual})
  })
  // Equal times go out oldest first. The board lists them newest first.
  return units.sort((a,b)=>Number(b.following)-Number(a.following) ||
    a.priority-b.priority || a.at-b.at || a.time-b.time || a.createdAt-b.createdAt || b.i-a.i)
}

// The board already has each post's first scheduled time. A copy carried into
// another day takes another slot there, which can move *other* posts again.
// Keep these projected slots entirely separate from the real queue.
function workspaceSlots({config,now,used},units) {
  const {daily,buffer,lastRun=0}=config ?? {}
  const minute=60_000
  const fixed=units.filter(u=>u.manual).map(u=>u.at)
  if (daily) {
    const zone=daily.timeZone
    const counts=new Map([[localDate(zone,now),used]])
    const reserved=new Set(fixed.map(at=>Math.floor(at/minute)))
    for (const at of fixed) {
      const day=localDate(zone,at)
      counts.set(day,(counts.get(day) ?? 0)+1)
    }
    const days=new Map()
    const minutes=new Map()
    const earliest=Math.max(now,(Math.floor(lastRun/minute)+1)*minute)
    function dayAt(at) {
      const key=Math.floor(at/minute)
      if (minutes.has(key)) return minutes.get(key)
      const day=localDate(zone,at)
      if (!days.has(day)) days.set(day,{
        remaining:(daily.limit ?? Infinity)-(counts.get(day) ?? 0),
        slots:windowSlots(daily,day,earliest,reserved),
        end:dateStart(zone,shiftDate(day,1)),
        next:[]
      })
      const value=days.get(day)
      minutes.set(key,value)
      return value
    }
    return {
      next(at,weight) {
        // Reservations only accumulate. Skip full days already checked for
        // this weight, without skipping a gap that can fit a single post.
        const full=[]
        while (at<scheduleEnd) {
          const day=dayAt(at)
          // A pair may use an otherwise empty day even under a limit of one.
          if (day.slots && (day.remaining>=weight || day.remaining===daily.limit)) break
          full.push(day)
          const next=day.next[weight] ?? day.end
          at=next>at ? next : at+minute
        }
        for (const day of full) day.next[weight]=at
        return at
      },
      reserve(at,weight) {
        const day=dayAt(at)
        day.slots--
        day.remaining-=weight
      }
    }
  }
  if (!buffer) return {next:at=>at,reserve(){}}
  const gap=buffer*minute
  const slots=fixed.sort((a,b)=>a-b)
  function index(at) {
    let lo=0,hi=slots.length
    while (lo<hi) {
      const mid=(lo+hi)>>>1
      if (slots[mid]<at) lo=mid+1
      else hi=mid
    }
    return lo
  }
  return {
    next(at) {
      at=Math.max(at,lastRun ? lastRun+gap : now)
      for (let i=index(at-gap+1);i<slots.length && slots[i]<at+gap;i++) at=slots[i]+gap
      return at
    },
    reserve(at) {slots.splice(index(at),0,at)}
  }
}

// Estimate the local day of pending copies on the main and limited channels.
// Include other channels only where the date differs from the card.
// This is a forecast from the current queue. It reserves and changes nothing.
export function channelPlan({posts,bots,mainBotId,timeZone,now,order,config,used=0}) {
  const known = new Set(bots.map(b=>b.id))
  const limits = new Map(bots.filter(b=>b.dailyLimit != null).map(b=>[b.id,b.dailyLimit]))
  const sent = bots.filter(b=>limits.has(b.id) && b.sentToday>0)
    .map(b=>({botId:b.id,sentAt:now,count:b.sentToday}))
  const calendar = channelCalendar({timeZone,limits,sent})
  // The main destination accepts highlights only, as in permitted_deliveries.
  const permitted = (post,d) => known.has(d.botId) && (d.botId !== mainBotId || post.highlighted)
  const pending = post => post.deliveries.filter(d=>d.status === 'pending' && permitted(post,d))

  // Copies being sent right now are about to use today's allowance.
  for (const post of posts) if (post.state === 'sending') {
    for (const d of post.deliveries) {
      if (['pending','sending'].includes(d.status) && permitted(post,d)) calendar.reserve(now,[d.botId])
    }
  }

  // Process earlier copies before later automatic posts, including overflow.
  // Fixed-time posts reserve their own day before automatic slots are assigned.
  const units = dispatchUnits(posts,pending,now,order)
  const workspace=workspaceSlots({config,now,used},units)
  const allocations = []
  for (const unit of units) {
    // An in-flight pair secured its allowance before a new custom time.
    if (!unit.following && (!unit.manual || unit.pair)) continue
    // One full route must not discard a reservation on another channel.
    unit.copies = unit.copies.filter(copy=>{
      if (!calendar.reserve(unit.at,[copy.botId])) return true
      allocations.push({...copy,at:unit.at,delayed:false})
      return false
    })
  }
  const firstAutomatic=units.reduce((first,u)=>u.manual ? first : Math.min(first,u.at),Infinity)
  let reflowFrom=Infinity
  for (const {at,copies,pair,manual,dayChoice} of units) {
    // Buffer reflows can use earlier gaps on the same day. Once a split
    // reshapes the queue, later automatic work can also move between days.
    let start=at
    if (config?.buffer && !config.daily && !manual && at>firstAutomatic) {
      start=Math.max(firstAutomatic,Math.min(reflowFrom,dateStart(timeZone,localDate(timeZone,at))))
    }
    // The first split triggers a new daily schedule. A displaced post can
    // free a slot for a different channel on a subsequent day. Respect any
    // explicit Next day choice when projecting into those gaps.
    if (config?.daily && !manual && at>reflowFrom) {
      start=Math.max(reflowFrom,dayChoice ? dateStart(timeZone,dayChoice) : 0)
    }
    let remaining=copies
    while (remaining.length && start<scheduleEnd) {
      // All copies that fit on this day share one workspace reservation.
      // A pair needs both posts together. A full route waits on its own.
      const ids=remaining.map(c=>c.botId)
      const available=pair ? calendar.next(start,ids) : Math.min(...ids.map(id=>calendar.next(start,[id])))
      if (available===null || available>=scheduleEnd) break
      const slot=workspace.next(available,pair ? 2 : 1)
      if (slot>available) {
        start=slot
        continue
      }
      workspace.reserve(slot,pair ? 2 : 1)
      const shift=slot!==at && localDate(timeZone,slot)!==localDate(timeZone,at)
      remaining=remaining.filter(copy=>{
        if (!calendar.reserve(slot,[copy.botId])) return true
        allocations.push({...copy,at:slot,delayed:shift && slot>at,earlier:shift && slot<at})
        return false
      })
      if (config && remaining.length && slot<reflowFrom) {
        reflowFrom=config.daily ? dateStart(timeZone,shiftDate(localDate(timeZone,slot),1)) : slot+config.buffer*60_000
      }
      start=slot
    }
  }

  const today = localDate(timeZone,now)
  const entries = []
  let day, lastTime
  for (const {postId,botId,at,delayed,earlier} of allocations.sort((a,b)=>a.at-b.at)) {
    if (!delayed && !earlier && botId!==mainBotId && !limits.has(botId)) continue
    if (at!==lastTime) {
      day = localDate(timeZone,at)
      lastTime = at
    }
    entries.push({postId,botId,day,delayed,...(earlier && {earlier:true})})
  }
  return {today,timeZone,entries}
}
