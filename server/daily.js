// Times are saved as wall-clock HH:MM values in the workspace's IANA zone.
// Work in whole minutes, using a UTC calendar for arithmetic on local dates.
const minute = 60_000
const day = 1440
const clock = /^([01]\d|2[0-3]):[0-5]\d$/
const minutes = value => Number(value.slice(0,2)) * 60 + Number(value.slice(3))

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
  try {
    if (typeof timeZone === 'string' && timeZone.length <= 80 && /^[a-z]/i.test(timeZone)) {
      return {start,end,timeZone:new Intl.DateTimeFormat('en',{timeZone}).resolvedOptions().timeZone,...(limit != null && {limit})}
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
  const wall = wallClock(timeZone)
  const target = Date.parse(value + 'T00:00:00Z') / minute
  let utc = target
  for (let i = 0; i < 3; i++) utc += target - wall(utc)
  while (wall(utc - 1) >= target) utc--
  while (wall(utc) < target) utc++
  return utc * minute
}

function wallClock(timeZone) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, year:'numeric', month:'numeric', day:'numeric', hour:'numeric', minute:'numeric', hourCycle:'h23',
  })
  return utc => {
    const parts = {}
    for (const {type,value} of format.formatToParts(utc * minute)) parts[type] = Number(value)
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute) / minute
  }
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

// Posts may carry weight (a pair sends two) and notBefore, a local date they
// must not go out before. Fixed entries are times or {time, weight}. With a
// daily limit, custom times and today's sends use up that day's allowance.
export function spreadTimes({daily,lastRun}, now, posts, fixed, sent = []) {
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
    for (const entry of eligible) {
      const w = entry.post.weight ?? 1
      if (weight + w > allowance && !(!take.length && allowance === daily.limit)) break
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
