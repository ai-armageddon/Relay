import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../server/app.js'
import { dateStart, localDate, parseDaily, shiftDate, spreadTimes } from '../server/daily.js'

const zone = 'America/Los_Angeles'
const daily = {start:'09:00',end:'22:00',timeZone:zone}
const now = Date.UTC(2026,0,1,14) // 6 AM in Los Angeles
const day = time => localDate(zone,time)
const auto = (count, extra = {}) => Array.from({length:count}, () => ({undoUntil:0, scheduledAt:null, ...extra}))

test('daily limits are optional whole numbers up to one per minute', () => {
  assert.deepEqual(parseDaily(daily), daily)
  assert.deepEqual(parseDaily({...daily, limit:null}), daily)
  assert.deepEqual(parseDaily({...daily, limit:8}), {...daily, limit:8})
  for (const limit of [0, 1441, 1.5, '3', -1]) assert.throws(() => parseDaily({...daily, limit}), /posts per day/)
})

test('local dates and their start instants follow the workspace zone, including clock changes', () => {
  assert.equal(day(now), '2026-01-01')
  assert.equal(day(Date.UTC(2026,0,2,7,59)), '2026-01-01')
  assert.equal(day(Date.UTC(2026,0,2,8)), '2026-01-02')
  assert.equal(dateStart(zone,'2026-01-02'), Date.UTC(2026,0,2,8))
  assert.equal(dateStart(zone,'2026-03-09'), Date.UTC(2026,2,9,7))
  assert.equal(dateStart('Asia/Tokyo','2026-01-02'), Date.UTC(2026,0,1,15))
  assert.equal(shiftDate('2026-12-31',1), '2027-01-01')
  assert.equal(shiftDate('2026-03-01',-1), '2026-02-28')
})

test('a limit carries the rest of the queue to following days, in order', () => {
  const posts = auto(5)
  const times = spreadTimes({daily:{...daily, limit:2}, lastRun:0}, now, posts, [])
  assert.deepEqual(times.map(day), ['2026-01-01','2026-01-01','2026-01-02','2026-01-02','2026-01-03'])
  assert.deepEqual([...times].sort((a,b)=>a-b), times)
  // Without a limit, every post fits today.
  assert.ok(spreadTimes({daily, lastRun:0}, now, auto(5), []).every(t => day(t) === '2026-01-01'))
})

test('custom times and posts already sent today count toward the limit', () => {
  const custom = Date.UTC(2026,0,1,20)
  const withCustom = spreadTimes({daily:{...daily, limit:3}, lastRun:0}, now, auto(3), [{time:custom, weight:1}])
  assert.deepEqual(withCustom.map(day), ['2026-01-01','2026-01-01','2026-01-02'])
  assert.ok(!withCustom.includes(custom))
  const sent = [Date.UTC(2026,0,1,9), Date.UTC(2026,0,1,10), Date.UTC(2025,11,31,20)]
  const afterSends = spreadTimes({daily:{...daily, limit:3}, lastRun:0}, now, auto(3), [], sent)
  assert.deepEqual(afterSends.map(day), ['2026-01-01','2026-01-02','2026-01-02'])
})

test('a pair counts as two posts and never splits; one larger than the limit gets a day to itself', () => {
  const single = {undoUntil:0, scheduledAt:null, weight:1}
  const pair = {undoUntil:0, scheduledAt:null, weight:2}
  assert.deepEqual(spreadTimes({daily:{...daily, limit:3}, lastRun:0}, now, [single, pair, single], []).map(day),
    ['2026-01-01','2026-01-01','2026-01-02'])
  assert.deepEqual(spreadTimes({daily:{...daily, limit:3}, lastRun:0}, now, [pair, pair], []).map(day),
    ['2026-01-01','2026-01-02'])
  assert.deepEqual(spreadTimes({daily:{...daily, limit:1}, lastRun:0}, now, [pair, single], []).map(day),
    ['2026-01-01','2026-01-02'])
})

test('a post moved to a later date frees its slot for the posts behind it', () => {
  const posts = [{undoUntil:0, scheduledAt:null, notBefore:'2026-01-02'}, ...auto(2)]
  const times = spreadTimes({daily, lastRun:0}, now, posts, [])
  assert.deepEqual(times.map(day), ['2026-01-02','2026-01-01','2026-01-01'])
  // With a limit, the moved post takes its place in the next day's allowance.
  const limited = spreadTimes({daily:{...daily, limit:1}, lastRun:0}, now,
    [{undoUntil:0, scheduledAt:null, notBefore:'2026-01-02'}, ...auto(2)], [])
  assert.deepEqual(limited.map(day), ['2026-01-02','2026-01-01','2026-01-03'])
})

// The real request handler against an in-memory workspace, with a fixed clock.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const clock = {now}
  const options = {key:Buffer.alloc(32),now:()=>clock.now,send:assert.fail,botFetch:assert.fail,
    check:async ({target})=>({name:'Fixture',group:target})}
  const {server,accounts,queue} = await createApp(db,options)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES ('owner','owner',1,zeroblob(0),zeroblob(0)),('member','member',0,zeroblob(0),zeroblob(0))`)
  const shared = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  queue.changeAccess('member',[shared])
  function client(auth) {
    return async (method,path,body={},expected=200) => {
      const headers = {'content-type':'application/json',...auth}
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      Object.assign(req,{method,url:'/api/'+path,headers})
      const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await server.listeners('request')[0](req,res)
      assert.equal(res.status,expected,method+' '+path+': '+JSON.stringify(res.data))
      return res.data
    }
  }
  const owner = client({cookie:'relay='+accounts.newSession('owner')})
  const member = client({cookie:'relay='+accounts.newSession('member')})
  let seq = 0
  const add = (request=owner,fields={}) => request('POST','posts',{url:'https://x.com/news/status/'+(++seq),...fields})
  const board = async (request=owner) => Object.fromEntries((await request('GET','state')).posts.map(p=>[p.id,p]))
  return {db,queue,clock,owner,member,add,board}
}

test('the owner sets a daily limit and the queue overflows to the next day', async t => {
  const {owner,member,add,board} = await fixture(t)
  for (const limit of [0, 1441, 2.5]) await owner('PATCH','settings',{daily:{...daily,limit}},400)
  await member('PATCH','settings',{daily:{...daily,limit:2}},403)
  await owner('PATCH','settings',{daily:{...daily,limit:2}})
  const ids = []
  for (let i = 0; i < 3; i++) ids.push((await add()).post.id)
  let posts = await board()
  assert.deepEqual(ids.map(id => day(posts[id].scheduledAt)), ['2026-01-01','2026-01-01','2026-01-02'])
  const state = await owner('GET','state')
  assert.equal(state.daily.limit, 2)
  assert.equal(state.sentToday, 0)
  assert.equal((await member('GET','state')).sentToday, undefined)
  // Raising or removing the limit pulls the overflow back.
  await owner('PATCH','settings',{daily})
  posts = await board()
  assert.ok(ids.every(id => day(posts[id].scheduledAt) === '2026-01-01'))
  assert.equal((await owner('GET','state')).daily.limit, undefined)
})

test('Next day and Earlier day move an automatic post without fixing its time', async t => {
  const {owner,add,board} = await fixture(t)
  await owner('PATCH','settings',{daily})
  const [a,b,c] = [(await add()).post.id,(await add()).post.id,(await add()).post.id]
  const moved = await owner('PATCH','posts/'+a,{day:'next'})
  assert.equal(day(moved.scheduledAt), '2026-01-02')
  let posts = await board()
  assert.equal(posts[a].dayChoice, '2026-01-02')
  assert.equal(posts[a].manual, false)
  assert.ok([b,c].every(id => day(posts[id].scheduledAt) === '2026-01-01'))
  assert.equal(day((await owner('PATCH','posts/'+a,{day:'next'})).scheduledAt), '2026-01-03')
  assert.equal(day((await owner('PATCH','posts/'+a,{day:'previous'})).scheduledAt), '2026-01-02')
  // Back to today clears the choice; Relay is free to pick again.
  assert.equal(day((await owner('PATCH','posts/'+a,{day:'previous'})).scheduledAt), '2026-01-01')
  assert.equal((await board())[a].dayChoice, undefined)
  await owner('PATCH','posts/'+a,{day:'next'})
  await owner('PATCH','posts/'+a,{day:'auto'})
  assert.equal(day((await board())[a].scheduledAt), '2026-01-01')
  // A new scheduling decision replaces the day choice.
  await owner('PATCH','posts/'+b,{day:'next'})
  await owner('PATCH','posts/'+b,{mode:'hold'})
  await owner('PATCH','posts/'+b,{mode:'auto'})
  posts = await board()
  assert.equal(posts[b].dayChoice, undefined)
  assert.equal(day(posts[b].scheduledAt), '2026-01-01')
  await owner('PATCH','posts/'+c,{day:'tomorrow'},400)
  await owner('PATCH','posts/'+c,{day:'next',mode:'auto'},400)
})

test('day moves respect the limit and stay inside the daily schedule rules', async t => {
  const {owner,member,add,board,clock} = await fixture(t)
  const off = (await add()).post.id
  await owner('PATCH','posts/'+off,{day:'next'},400)
  await owner('PATCH','settings',{daily:{...daily,limit:1}})
  const [a,b] = [(await add()).post.id,(await add()).post.id]
  let posts = await board()
  assert.deepEqual([off,a,b].map(id => day(posts[id].scheduledAt)), ['2026-01-01','2026-01-02','2026-01-03'])
  // Moving today's post lets the next one in line take today's allowance.
  await owner('PATCH','posts/'+off,{day:'next'})
  posts = await board()
  assert.deepEqual([a,off,b].map(id => day(posts[id].scheduledAt)), ['2026-01-01','2026-01-02','2026-01-03'])
  const custom = (await add()).post.id
  await owner('PATCH','posts/'+custom,{mode:'manual',scheduledAt:Date.UTC(2026,0,5,18)})
  await owner('PATCH','posts/'+custom,{day:'next'},409)
  const held = (await add(owner,{hold:true})).post.id
  await owner('PATCH','posts/'+held,{day:'next'},409)
  // Members move only their own automatic posts.
  await member('PATCH','posts/'+a,{day:'next'},403)
  const mine = (await add(member)).post.id
  const result = await member('PATCH','posts/'+mine,{day:'next'})
  assert.ok(day(result.scheduledAt) > day((await board())[a].scheduledAt))
  clock.now = Date.UTC(2026,0,2,14)
  assert.equal(typeof (await owner('GET','state')).sentToday, 'number')
})

test('a pair moves between days together, from either post', async t => {
  const {db,queue,owner,add,board} = await fixture(t)
  await owner('PATCH','settings',{daily})
  const [first,second,other] = [(await add()).post.id,(await add()).post.id,(await add()).post.id]
  db.prepare('INSERT INTO post_pairs(firstId,secondId) VALUES(?,?)').run(first,second)
  queue.atomic(() => queue.reschedule())
  await owner('PATCH','posts/'+second,{day:'next'})
  const posts = await board()
  assert.equal(day(posts[first].scheduledAt), '2026-01-02')
  assert.equal(posts[second].scheduledAt, posts[first].scheduledAt)
  assert.equal(day(posts[other].scheduledAt), '2026-01-01')
  assert.equal(posts[first].dayChoice, '2026-01-02')
})
