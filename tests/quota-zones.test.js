import test from 'node:test'
import assert from 'node:assert/strict'
import { channelCalendar, dateStart, localDate, spreadTimes, windowSlots } from '../server/daily.js'
import { channelPlan } from '../server/forecast.js'

const minute = 60_000
const at = value => Date.parse(value + 'Z')

// Boundaries are written as UTC instants, not derived from the code under test.
// Zone, date, following real date, first instant, first instant of the next date.
const days = [
  ['Asia/Kathmandu','2020-06-15','2020-06-16','2020-06-14T18:15','2020-06-15T18:15'], // +05:45
  ['Australia/Lord_Howe','2019-10-06','2019-10-07','2019-10-05T13:30','2019-10-06T13:00'], // 23.5 hours
  ['Australia/Lord_Howe','2019-04-07','2019-04-08','2019-04-06T13:00','2019-04-07T13:30'], // 24.5 hours
  ['Pacific/Chatham','2019-09-29','2019-09-30','2019-09-28T11:15','2019-09-29T10:15'], // +12:45 to +13:45
  ['Pacific/Chatham','2019-04-07','2019-04-08','2019-04-06T10:15','2019-04-07T11:15'],
  ['America/Caracas','2016-05-01','2016-05-02','2016-05-01T04:30','2016-05-02T04:00'], // -04:30 to -04:00
  ['Asia/Pyongyang','2015-08-14','2015-08-15','2015-08-13T15:00','2015-08-14T15:30'], // 23:30 repeats
  ['Asia/Pyongyang','2018-05-04','2018-05-05','2018-05-03T15:30','2018-05-04T15:00'], // 23:30 becomes midnight
  ['America/Sao_Paulo','2018-11-04','2018-11-05','2018-11-04T03:00','2018-11-05T02:00'], // no midnight
  ['America/Sao_Paulo','2018-02-17','2018-02-18','2018-02-17T02:00','2018-02-18T03:00'], // 23:00 repeats
  ['Asia/Beirut','2021-03-28','2021-03-29','2021-03-27T22:00','2021-03-28T21:00'], // no midnight, east of UTC
  ['America/Havana','2019-11-03','2019-11-04','2019-11-03T04:00','2019-11-04T05:00'], // midnight repeats
  ['Pacific/Apia','2011-12-29','2011-12-31','2011-12-29T10:00','2011-12-30T10:00'], // no 30 December
  ['Pacific/Apia','2011-12-31','2012-01-01','2011-12-30T10:00','2011-12-31T10:00'],
  ['Pacific/Fakaofo','2011-12-29','2011-12-31','2011-12-29T11:00','2011-12-30T11:00'],
].map(([zone,date,next,start,end]) => ({zone,date,next,start:at(start),end:at(end)}))

const calendar = (timeZone, sent = [], limit = 1) => channelCalendar({timeZone,limits:new Map([['a',limit]]),sent})
const allDay = {start:'00:00',end:'23:59'}
const queued = (...times) => times.map((scheduledAt,i) => ({id:'p'+i,scheduledAt,createdAt:i,state:'queued',manual:false,
  highlighted:false,deliveries:[{botId:'a',status:'pending'}]}))
const forecast = (timeZone, now, times, dailyLimit = 1, daily = null) => channelPlan({timeZone,now,posts:queued(...times),
  bots:[{id:'a',dailyLimit,sentToday:0}],mainBotId:null,config:daily && {daily:{...daily,timeZone}}})
  .entries.map(e => [e.day,e.delayed])
const spread = (timeZone, now, count, daily, capacity = null, extra = {}) => spreadTimes({daily:{...daily,timeZone},lastRun:0},now,
  Array.from({length:count},() => ({undoUntil:0,channels:['a'],...extra})),[],[],capacity)

// A failure here means the runtime's zone data differs, not the app.
function intlDate(timeZone, time) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(time).map(p => [p.type,p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

for (const {zone,date,next,start,end} of days) test(`${zone} ${date} keeps one allowance to its exact end`, () => {
  for (const [time,expected] of [[start,date],[end - 1,date],[end,next]]) {
    assert.equal(intlDate(zone,time),expected,'zone data')
    assert.equal(localDate(zone,time),expected)
  }
  assert.notEqual(intlDate(zone,start - 1),date,'zone data')
  assert.notEqual(localDate(zone,start - 1),date)
  assert.equal(dateStart(zone,date),start)
  assert.equal(dateStart(zone,next),end)

  for (const used of [start,end - 1]) {
    const caps = calendar(zone,[{botId:'a',sentAt:used}])
    assert.equal(caps.fits(start - 1,['a']),true)
    assert.equal(caps.reserve(start,['a']),false)
    assert.equal(caps.reserve(end - 1,['a']),false)
    assert.equal(caps.next(start,['a']),end)
    assert.equal(caps.reserve(end,['a']),true)
    assert.equal(caps.reserve(end,['a']),false)
  }

  // Skipped minutes are not slots, and repeated ones count once.
  assert.equal(windowSlots({...allDay,timeZone:zone},date,0,new Set()),Math.min(1440,(end - start) / minute))
  assert.deepEqual(spread(zone,start,2,{...allDay,limit:1}),[start,end])

  assert.deepEqual(forecast(zone,start,[end - 1,end]),[[date,false],[next,false]])
  assert.deepEqual(forecast(zone,start,[start,start]),[[date,false],[next,true]])
  assert.deepEqual(forecast(zone,start,[start,start],9,{...allDay,limit:1}),[[date,false],[next,true]])
})

test('a skipped civil day has no slots and is passed over by the calendar and forecast', () => {
  const zone = 'Pacific/Apia', daily = {start:'09:00',end:'17:00'}
  const now = at('2011-12-29T19:00')
  assert.equal(dateStart(zone,'2011-12-30'),dateStart(zone,'2011-12-31'))
  assert.equal(windowSlots({...daily,timeZone:zone},'2011-12-30',0,new Set()),0)
  const expected = [['2011-12-29',false],['2011-12-31',true],['2012-01-01',true]]
  assert.deepEqual(forecast(zone,now,[now,now,now]),expected)
  assert.deepEqual(forecast(zone,now,[now,now,now],1,daily),expected)
  // Moving a post to "the next day" can name the date that never happened.
  assert.deepEqual(spread(zone,now,1,daily,null,{notBefore:'2011-12-30'}),[at('2011-12-30T19:00')])
})

test('a skipped civil day does not use up the channel allowance of the day after', () => {
  const zone = 'Pacific/Apia', now = at('2011-12-29T19:00')
  assert.deepEqual(spread(zone,now,3,{start:'09:00',end:'17:00'},calendar(zone)),
    [now,at('2011-12-30T19:00'),at('2011-12-31T19:00')])
})

test('a half-hour gap or repeat gives a window only its real, distinct minutes', () => {
  const zone = 'Australia/Lord_Howe'
  const slots = (date,start,end) => windowSlots({start,end,timeZone:zone},date,0,new Set())
  assert.equal(slots('2019-10-06','01:45','02:45'),31)
  assert.equal(slots('2019-10-06','02:05','02:25'),0)
  assert.equal(slots('2019-04-07','01:15','02:15'),61)

  // 02:05 does not exist on the 6th, so the first post waits for the 7th.
  const gap = {start:'02:05',end:'02:25'}, before = at('2019-10-05T14:00')
  assert.deepEqual(spread(zone,before,2,gap,calendar(zone)),[at('2019-10-06T15:05'),at('2019-10-07T15:05')])
  assert.deepEqual(forecast(zone,before,[before],9,gap),[['2019-10-07',true]])

  // 01:30 and 01:31 happen twice on the 7th but hold two posts, not four.
  const repeat = {start:'01:30',end:'01:31'}, first = at('2019-04-06T14:30')
  assert.deepEqual(spread(zone,first,3,repeat),[first,first + minute,at('2019-04-07T15:00')])
  assert.deepEqual(forecast(zone,first,[first,first,first],9,repeat),
    [['2019-04-07',false],['2019-04-07',false],['2019-04-08',true]])
})

// St John's changed at 00:01 in 2010: one minute of the 7th, then 23:01 on
// the 6th again, then the rest of the 7th from a second midnight.
const newfoundland = 'America/St_Johns'
const firstMidnight = at('2010-11-07T02:30'), repeated = at('2010-11-07T02:45'), secondMidnight = at('2010-11-07T03:30')

test('a search from minutes repeated across midnight ends at the second midnight', () => {
  for (const [time,expected] of [[firstMidnight,'2010-11-07'],[repeated,'2010-11-06'],[secondMidnight,'2010-11-07']]) {
    assert.equal(intlDate(newfoundland,time),expected,'zone data')
    assert.equal(localDate(newfoundland,time),expected)
  }
  assert.equal(calendar(newfoundland,[{botId:'a',sentAt:repeated}]).next(repeated,['a']),secondMidnight)
})

test('minutes repeated across midnight use their own date\'s allowance after a later date is seen', () => {
  const caps = calendar(newfoundland,[{botId:'a',sentAt:firstMidnight - 15*minute}])
  assert.equal(caps.fits(secondMidnight,['a']),true)
  assert.equal(caps.reserve(repeated,['a']),false,'the 6th is already full')
})

test('the forecast labels minutes repeated across midnight with their own date', () => {
  assert.deepEqual(forecast(newfoundland,firstMidnight - 30*minute,[firstMidnight,repeated],9),
    [['2010-11-07',false],['2010-11-06',false]])
})
