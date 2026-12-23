// Times are saved as wall-clock HH:MM values in the workspace's IANA zone.
// Work in whole minutes, using a UTC calendar for arithmetic on local dates.
const minute = 60_000
const day = 1440
const clock = /^([01]\d|2[0-3]):[0-5]\d$/
const minutes = value => Number(value.slice(0,2)) * 60 + Number(value.slice(3))

export function parseDaily(value) {
  if (value === null) return null
  const {start,end,timeZone} = value ?? {}
  if (typeof start !== 'string' || typeof end !== 'string' || !clock.test(start) || !clock.test(end) || start >= end) {
    throw Object.assign(new Error('Choose a start and a later end time on the same day.'), {status:400})
  }
  try {
    if (typeof timeZone === 'string' && timeZone.length <= 80 && /^[a-z]/i.test(timeZone)) {
      return {start,end,timeZone:new Intl.DateTimeFormat('en',{timeZone}).resolvedOptions().timeZone}
    }
  } catch {}
  throw Object.assign(new Error('Choose a valid time zone.'), {status:400})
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

export function spreadTimes({daily,lastRun}, now, posts, fixed) {
  if (!posts.length) return []
  const wall = wallClock(daily.timeZone)
  const start = minutes(daily.start), end = minutes(daily.end)
  const reserved = new Set(fixed.map(time => Math.floor(time / minute)))
  const previous = Math.floor(lastRun / minute)
  const earliest = Math.max(Math.ceil(now / minute),previous + 1)
  const today = Math.floor(wall(earliest) / day) * day
  const lastLocal = lastRun && wall(previous)
  const times = []
  for (let date = today; times.length < posts.length; date += day) {
    const first = posts[times.length]
    const floor = Math.max(earliest, Math.ceil(first.undoUntil / minute))
    const afterSend = lastRun && lastLocal >= date + start && lastLocal <= date + end && first.scheduledAt != null
    const slots = available(date,start,end,wall,afterSend ? previous + 1 : floor,reserved)
    let offset = slots.findIndex(time => time >= floor)
    if (offset < 0) continue
    const count = Math.min(slots.length-offset,posts.length-times.length)
    if (afterSend) {
      // Anchor the next gap to the last send, not each new capture. Repeated
      // additions can move the next post earlier but must never starve it.
      const ideal = Math.round(slots.length/count)-1
      const promised = slots.findIndex(time => time*minute >= first.scheduledAt)
      offset = Math.max(offset, promised < 0 ? ideal : Math.min(ideal,promised))
    }
    let next = offset
    for (let i = 0; i < count; i++) {
      const index = count === 1 ? offset : offset + Math.round(i*(slots.length-1-offset)/(count-1))
      next = Math.max(next,index)
      while (next < slots.length && slots[next]*minute < posts[times.length].undoUntil) next++
      if (next === slots.length) break
      times.push(slots[next++]*minute)
    }
  }
  return times
}
