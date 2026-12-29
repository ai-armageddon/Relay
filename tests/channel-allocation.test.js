import test from 'node:test'
import assert from 'node:assert/strict'
import { channelCalendar } from '../server/daily.js'

const zone = 'America/Los_Angeles'
const calendar = (limits, sent = [], timeZone = zone) => channelCalendar({timeZone, limits:new Map(Object.entries(limits)), sent})
const noon = Date.UTC(2026,0,1,20)
const midnight = Date.UTC(2026,0,2,8)

test('channels without a limit are ignored', () => {
  const open = calendar({}, [{botId:'a', sentAt:noon}])
  assert.equal(open.fits(noon,['a','a']), true)
  assert.equal(open.reserve(noon,['a','a']), true)
  assert.equal(open.next(noon,['a','a']), noon)
  assert.equal(open.next(noon,[]), noon)

  const mixed = calendar({a:1})
  assert.equal(mixed.reserve(noon,['a','b','b']), true)
  assert.equal(mixed.fits(noon,['b']), true)
  assert.equal(mixed.fits(noon,['a','b']), false)
})

test('each channel has its own allowance', () => {
  const caps = calendar({a:1, b:2}, [{botId:'a', sentAt:noon}, {botId:'b', sentAt:noon}])
  assert.equal(caps.fits(noon,['a']), false)
  assert.equal(caps.reserve(noon,['b']), true)
  assert.equal(caps.fits(noon,['b']), false)
  assert.equal(caps.fits(midnight,['a','b']), true)
})

test('a pair to one channel uses two and never fits a cap of one', () => {
  const single = calendar({a:1})
  assert.equal(single.fits(noon,['a','a']), false)
  assert.equal(single.reserve(noon,['a','a']), false)
  assert.equal(single.next(noon,['a','a']), null)
  assert.equal(single.fits(noon,['a']), true)

  const double = calendar({a:2}, [{botId:'a', sentAt:noon}])
  assert.equal(double.fits(noon,['a','a']), false)
  assert.equal(double.next(noon,['a','a']), midnight)
  assert.equal(double.reserve(midnight,['a','a']), true)
  assert.equal(double.fits(midnight,['a']), false)
})

test('a refused reservation leaves every channel unchanged', () => {
  const caps = calendar({a:1, b:1}, [{botId:'b', sentAt:noon}])
  assert.equal(caps.reserve(noon,['a','b']), false)
  assert.equal(caps.fits(noon,['a']), true)
})

test('next finds the first day with room for every channel without reserving it', () => {
  const caps = calendar({a:1, b:1}, [{botId:'a', sentAt:noon}, {botId:'b', sentAt:midnight}])
  const third = Date.UTC(2026,0,3,8)
  assert.equal(caps.next(noon,['b']), noon)
  assert.equal(caps.next(noon,['a']), midnight)
  assert.equal(caps.next(noon,['a','b']), third)
  assert.equal(caps.next(noon,['a','b']), third)
  assert.equal(caps.reserve(third,['a','b']), true)
  assert.equal(caps.next(noon,['a','b']), Date.UTC(2026,0,4,8))
})

test('the allowance changes exactly at local midnight', () => {
  const caps = calendar({a:1}, [{botId:'a', sentAt:midnight - 1}])
  assert.equal(caps.fits(noon,['a']), false)
  assert.equal(caps.fits(midnight - 1,['a']), false)
  assert.equal(caps.fits(midnight,['a']), true)
})

test('days that are 23 or 25 hours long keep one allowance', () => {
  for (const [start, end] of [
    [Date.UTC(2026,2,8,8), Date.UTC(2026,2,9,7)],
    [Date.UTC(2026,10,1,7), Date.UTC(2026,10,2,8)],
  ]) {
    const caps = calendar({a:1}, [{botId:'a', sentAt:start}])
    assert.equal(caps.fits(start - 1,['a']), true)
    assert.equal(caps.fits(end - 1,['a']), false)
    assert.equal(caps.next(start,['a']), end)
  }
})

test('a day whose midnight is skipped starts at its first real minute', () => {
  // Havana moves from 00:00 to 01:00 on 8 March 2026.
  const start = Date.UTC(2026,2,8,5)
  const caps = calendar({a:1}, [{botId:'a', sentAt:start - 1}], 'America/Havana')
  assert.equal(caps.next(start - 60_000,['a']), start)
  assert.equal(caps.reserve(start,['a']), true)
  assert.equal(caps.next(start,['a']), Date.UTC(2026,2,9,4))
})

test('repeated searches skip exhausted days without skipping holes or using other channels’ counts',()=>{
  const c=calendar({a:2,b:1},[{botId:'a',sentAt:noon,count:2}])
  const one=86400000
  for (const i of [1,3,4,6,7]) c.reserve(midnight+(i-1)*one,['a','a'])
  assert.equal(c.next(noon,['a']),midnight+one)
  assert.equal(c.next(midnight+2*one,['a']),midnight+4*one)
  assert.equal(c.next(noon,['a','a']),midnight+one)
  assert.ok(c.reserve(midnight+one,['a']))
  assert.equal(c.next(noon,['a','a']),midnight+4*one)
  assert.equal(c.next(noon,['a']),midnight+one)
  assert.ok(c.reserve(midnight+one,['a']))
  assert.equal(c.next(noon,['a']),midnight+4*one)
  assert.equal(c.next(noon,['b']),noon)
})
