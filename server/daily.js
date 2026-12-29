// Times are saved as wall-clock HH:MM values in the workspace's IANA zone.
// Work in whole minutes, using a UTC calendar for arithmetic on local dates.
const minute = 60_000
const day = 1440
// Calendar keys are YYYY-MM-DD. Keep a year of room for local day offsets.
export const scheduleEnd = Date.UTC(9999,0)
const clock = /^([01]\d|2[0-3]):[0-5]\d$/
const minutes = value => Number(value.slice(0,2)) * 60 + Number(value.slice(3))
// Zone offsets are deterministic for a date in this process. Bound the
// caches so repeated board polls and long queues reuse the same work.
const clocks = new Map()
const midnights = new Map()

export function parseDaily(value) {
  if (value === null) return null
  const {start,end,timeZone,limit} = value ?? {}
  if (typeof start !== 'string' || typeof end !== 'string' || !clock.test(start) || !clock.test(end) || start >= end) {
    throw Object.assign(new Error('Choose a start and a later end time on the same day.'), {status:400})
  }
  // Optional. One post per minute is the most a window can hold.
  if (limit != null && (!Number.isInteger(limit) || limit < 1 || limit > day)) {
    throw Object.assign(new Error('Choose from 1 to 1,440 posts per day, or leave the limit blank.'), {status:400})
  }
  return {start,end,timeZone:parseZone(timeZone),...(limit != null && {limit})}
}

export function parseZone(timeZone) {
  try {
    if (typeof timeZone === 'string' && timeZone.length <= 80 && /^[a-z]/i.test(timeZone)) {
      return new Intl.DateTimeFormat('en',{timeZone}).resolvedOptions().timeZone
    }
  } catch {}
  throw Object.assign(new Error('Choose a valid time zone.'), {status:400})
}

// A local calendar date, YYYY-MM-DD, in the workspace zone.
export function localDate(timeZone, time) {
  const date = new Date(Math.floor(wallClock(timeZone)(Math.floor(time / minute)) / day) * day * minute)
  return date.toISOString().slice(0, 10)
}

export const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(value + 'T00:00:00Z').toISOString().startsWith(value)

export function shiftDate(value, days) {
  return new Date(Date.parse(value + 'T00:00:00Z') + days * day * minute).toISOString().slice(0, 10)
}

// The instant a local date begins, allowing for a zone offset change that day.
export function dateStart(timeZone, value) {
  const key = timeZone+'|'+value
  if (midnights.has(key)) return midnights.get(key)
  const wall = wallClock(timeZone)
  const target = Date.parse(value + 'T00:00:00Z') / minute
  let utc = target
  for (let i = 0; i < 3; i++) utc += target - wall(utc)
  while (wall(utc - 1) >= target) utc--
  while (wall(utc) < target) utc++
  const start = utc * minute
  if (midnights.size>=4096) midnights.delete(midnights.keys().next().value)
  midnights.set(key,start)
  return start
}

// Independent daily caps per channel. Each entry in ids is one delivery, so a
// pair to the same channel lists it twice. Channels without a limit are ignored.
export function channelCalendar({timeZone, limits, sent = []}) {
  const days = new Map()
  const seen = new Map()

  // A backward clock change can cross midnight, leaving the same local
  // date in two separate intervals. Cache actual UTC minutes, not ranges
  // inferred from the first midnight. The entire cache lives for one plan.
  const dayAt = at => {
    const utc = Math.floor(at/minute)
    if (seen.has(utc)) return seen.get(utc)
    const date = localDate(timeZone, at)
    if (!days.has(date)) {
      const before = shiftDate(date, -1), after = shiftDate(date, 1)
      days.set(date, {
        start:days.get(before)?.end ?? dateStart(timeZone, date),
        end:days.get(after)?.start ?? dateStart(timeZone, after),
        used:new Map(),
      })
    }
    const entry=days.get(date)
    seen.set(utc,entry)
    return entry
  }
  const add = (used, id, count) => used.set(id, (used.get(id) ?? 0) + count)
  const needs = ids => {
    const counts = new Map()
    for (const id of ids) if (limits.has(id)) add(counts, id, 1)
    return counts
  }
  const room = (used, needed) => [...needed].every(([id, count]) => (used.get(id) ?? 0) + count <= limits.get(id))

  for (const {botId, sentAt, count=1} of sent) if (limits.has(botId)) add(dayAt(sentAt).used,botId,count)
  // Reservations only accumulate during one plan. If identical requests
  // couldn't fit on a range of days, that range can be skipped next time.
  const full = new Map()

  return {
    fits(at, ids) {
      const needed = needs(ids)
      return !needed.size || room(dayAt(at).used, needed)
    },
    // All or nothing: a refused request leaves every count unchanged.
    reserve(at, ids) {
      if (ids.length===1) {
        const id=ids[0], limit=limits.get(id)
        if (limit==null) return true
        const {used}=dayAt(at)
        if ((used.get(id) ?? 0)>=limit) return false
        add(used,id,1)
        return true
      }
      const needed = needs(ids)
      if (!needed.size) return true
      const {used} = dayAt(at)
      if (!room(used, needed)) return false
      for (const [id, count] of needed) add(used, id, count)
      return true
    },
    // The first time from at onward with room for every id, or null if the
    // request is larger than a cap. Otherwise the first unused day always fits,
    // so the search ends.
    next(at, ids) {
      const needed = needs(ids)
      if (!needed.size) return at
      if (!room(new Map(), needed)) return null
      let current=dayAt(at)
      if (room(current.used,needed)) return at
      const key=JSON.stringify([...needed])
      const known=full.get(key)
      let from=current.start
      if (known && from>=known.from && from<=known.until) {
        from=known.from
        at=Math.max(at,known.until)
        current=dayAt(at)
      }
      while (!room(current.used,needed)) {
        // Some past clock changes repeated a few minutes across midnight.
        at = current.end > at ? current.end : at + minute
        current=dayAt(at)
      }
      full.set(key,{from,until:current.start})
      return at
    },
  }
}

function wallClock(timeZone) {
  if (clocks.has(timeZone)) return clocks.get(timeZone)
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, year:'numeric', month:'numeric', day:'numeric', hour:'numeric', minute:'numeric', hourCycle:'h23',
  })
  const convert = utc => {
    const parts = {}
    for (const {type,value} of format.formatToParts(utc * minute)) parts[type] = Number(value)
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute) / minute
  }
  if (clocks.size>=16) clocks.delete(clocks.keys().next().value)
  clocks.set(timeZone,convert)
  return convert
}

// A normal day needs only two zone lookups. On a clock-change day, walk
// real minutes to skip gaps and avoid scheduling a repeated local time twice.
function available(dayStart, start, end, wall, earliest, reserved) {
  const before = wall(dayStart - day) - (dayStart - day)
  const after = wall(dayStart + 2 * day) - (dayStart + 2 * day)
  const from = dayStart + start, to = dayStart + end
  const slots = []
  let latest = from - 1
  for (let utc = Math.max(earliest,from - Math.max(before,after)); utc <= to - Math.min(before,after); utc++) {
    if (before !== after) {
      const local = wall(utc)
      if (local <= latest || local > to) continue
      latest = local
    }
    if (!reserved.has(utc)) slots.push(utc)
  }
  return slots
}

// A split post uses another workspace slot when it resumes on a later day.
// Count the actual wall-clock minutes, including gaps and repeated hours,
// with the same rules used by spreadTimes.
export function windowSlots(daily,date,earliest,reserved) {
  const dayStart=Date.parse(date+'T00:00:00Z')/minute
  return available(dayStart,minutes(daily.start),minutes(daily.end),
    wallClock(daily.timeZone),Math.ceil(earliest/minute),reserved).length
}

// Posts may carry weight (a pair sends two) and notBefore, a local date they
// must not go out before. Fixed entries are times or {time, weight}. With a
// daily limit, custom times and today's sends use up that day's allowance.
export function spreadTimes({daily,lastRun}, now, posts, fixed, sent = [], capacity = null) {
  if (!posts.length) return []
  const wall = wallClock(daily.timeZone)
  const start = minutes(daily.start), end = minutes(daily.end)
  const entries = fixed.map(entry => typeof entry === 'number' ? {time:entry, weight:1} : entry)
  const reserved = new Set(entries.map(({time}) => Math.floor(time / minute)))
  const previous = Math.floor(lastRun / minute)
  const earliest = Math.max(Math.ceil(now / minute),previous + 1)
  const today = Math.floor(wall(earliest) / day) * day
  const lastLocal = lastRun && wall(previous)
  const used = new Map()
  if (daily.limit) {
    const count = (time, weight) => {
      const date = Math.floor(wall(Math.floor(time / minute)) / day) * day
      used.set(date, (used.get(date) ?? 0) + weight)
    }
    for (const {time, weight} of entries) count(time, weight)
    for (const time of sent) count(time, 1)
  }
  const times = new Array(posts.length)
  let remaining = posts.map((post, i) => ({post, i, from:post.notBefore ? Date.parse(post.notBefore + 'T00:00:00Z') / minute : -Infinity}))
  for (let date = today; remaining.length; date += day) {
    // Ten years of empty windows means the inputs can never fit.
    if (date - today > 3660 * day) throw new Error('Could not fit the automatic schedule.')
    const eligible = remaining.filter(entry => entry.from <= date)
    if (!eligible.length) continue
    const allowance = daily.limit ? daily.limit - (used.get(date) ?? 0) : Infinity
    // Keep queue order. A pair larger than the whole allowance still gets an empty day.
    const take = []
    let weight = 0
    const dayKey = capacity && new Date(date*minute).toISOString().slice(0,10)
    const localStart = capacity && dateStart(daily.timeZone,dayKey)
    // A skipped civil date can have the same start as the following day.
    // There are no slots and no allowance to reserve on the missing date.
    if (capacity && localDate(daily.timeZone,localStart)!==dayKey) continue
    for (const entry of eligible) {
      const w = entry.post.weight ?? 1
      if (weight + w > allowance && !(!take.length && allowance === daily.limit)) break
      if (capacity && entry.post.channels.length) {
        const ids = entry.post.channels
        // A pair stays together. A single post can still reach other
        // destinations while one of its copies awaits a free day.
        if (entry.post.secondId) {
          if (!capacity.reserve(localStart,ids)) continue
        } else {
          let available = false
          for (const id of ids) if (capacity.reserve(localStart,[id])) available = true
          if (!available) continue
        }
      }
      take.push(entry)
      weight += w
    }
    if (!take.length) continue
    const first = take[0].post
    const floor = Math.max(earliest, Math.ceil(first.undoUntil / minute))
    const afterSend = lastRun && lastLocal >= date + start && lastLocal <= date + end && first.scheduledAt != null
    const slots = available(date,start,end,wall,afterSend ? previous + 1 : floor,reserved)
    let offset = slots.findIndex(time => time >= floor)
    if (offset < 0) continue
    const count = Math.min(slots.length-offset,take.length)
    if (afterSend) {
      // Anchor the next gap to the last send, not each new capture. Repeated
      // additions can move the next post earlier but must never starve it.
      const ideal = Math.round(slots.length/count)-1
      const promised = slots.findIndex(time => time*minute >= first.scheduledAt)
      offset = Math.max(offset, promised < 0 ? ideal : Math.min(ideal,promised))
    }
    const placed = new Set()
    let next = offset
    for (let i = 0; i < count; i++) {
      const index = count === 1 ? offset : offset + Math.round(i*(slots.length-1-offset)/(count-1))
      next = Math.max(next,index)
      while (next < slots.length && slots[next]*minute < take[i].post.undoUntil) next++
      if (next === slots.length) break
      times[take[i].i] = slots[next++]*minute
      placed.add(take[i])
    }
    remaining = remaining.filter(entry => !placed.has(entry))
  }
  return times
}
