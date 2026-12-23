import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../server/app.js'

const daily = {start:'09:00',end:'22:00',timeZone:'America/Los_Angeles'}
const now = Date.UTC(2026,0,1,14) // 6 AM in Los Angeles
const opens = Date.UTC(2026,0,1,17)
const minute = 60_000

// Exercise portal and extension requests against an in-memory workspace.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const options = {key:Buffer.alloc(32),now:()=>now,send:assert.fail,botFetch:assert.fail,
    check:async ({target})=>({name:'Fixture',group:target})}
  let {server,accounts,queue} = await createApp(db,options)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES ('owner','owner',1,zeroblob(0),zeroblob(0)),('member','member',0,zeroblob(0),zeroblob(0))`)
  const shared = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  const privateBot = await queue.connect({platform:'telegram',target:'-202',token:'fixture'})
  queue.changeAccess('member',[shared])
  function client(auth) {
    return async (method,path,body={},expected=200) => {
      const headers = {'content-type':'application/json',...auth}
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      Object.assign(req,{method,url:'/api/'+path,headers})
      const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await server.listeners('request')[0](req,res)
      assert.equal(res.status,expected,method+' '+path)
      return res.data
    }
  }
  const owner = client({cookie:'relay='+accounts.newSession('owner')})
  const member = client({cookie:'relay='+accounts.newSession('member')})
  const extension = client({authorization:'Bearer '+accounts.issueKey('owner')})
  let seq = 0
  const add = (request=owner,fields={}) => request('POST','posts',{url:'https://x.com/news/status/'+(++seq),...fields})
  const state = () => owner('GET','state')
  const reopen = async () => {server = (await createApp(db,options)).server}
  return {owner,member,extension,add,state,reopen,privateBot}
}

test('daily settings are validated, owner-only and preserved across pause and restart',async t=>{
  const {owner,member,extension,state,reopen} = await fixture(t)
  assert.equal((await state()).daily,null)
  for (const client of [member,extension]) await client('PATCH','settings',{daily},403)
  for (const invalid of [{start:'9:00'},{end:'24:00'},{start:'09:60'},{end:'09:00'},{end:'08:59'},{timeZone:'Unknown/Place'}]) {
    await owner('PATCH','settings',{daily:{...daily,...invalid},paused:true},400)
  }
  assert.equal((await state()).paused,false)
  await owner('PATCH','settings',{buffer:17})
  await owner('PATCH','settings',{daily})
  await owner('PATCH','settings',{paused:true})
  await reopen()
  assert.deepEqual((await member('GET','state')).daily,daily)
  assert.equal((await state()).paused,true)
  await owner('PATCH','settings',{daily:null})
  const restored = await state()
  assert.equal(restored.daily,null)
  assert.equal(restored.buffer,17)
})

test('owner extension capture and undo redistribute automatic posts while preserving custom times and holds',async t=>{
  const {owner,extension,add,state} = await fixture(t)
  const fixed = (await add()).post.id
  const pinned = opens - 45 * minute
  await owner('PATCH','posts/'+fixed,{mode:'manual',scheduledAt:pinned})
  const held = (await add(owner,{hold:true})).post.id
  const ids = []
  for (let i=0;i<3;i++) ids.push((await add()).post.id)
  async function check(offsets) {
    const {posts} = await state()
    const get = id=>posts.find(p=>p.id===id)
    assert.equal(posts.length,offsets.length+2)
    assert.deepEqual(ids.map(id=>get(id).scheduledAt),offsets.map(n=>opens+n*minute))
    assert.equal(get(fixed).scheduledAt,pinned)
    assert.equal(get(fixed).manual,true)
    assert.equal(get(held).state,'held')
    assert.equal(get(held).scheduledAt,null)
  }
  await owner('PATCH','settings',{daily})
  await check([0,390,780])
  const {post,undoToken} = await add(extension)
  ids.push(post.id)
  await check([0,260,520,780])
  await extension('POST','posts/'+post.id+'/undo',{undoToken})
  ids.pop()
  await check([0,390,780])
})

test('member captures cannot move protected daily slots',async t=>{
  const {owner,member,privateBot,add,state} = await fixture(t)
  await owner('PATCH','settings',{daily})
  for (let i=0;i<3;i++) await add(owner,{targets:[privateBot]})
  const before = (await state()).posts
  assert.deepEqual(before.map(p=>p.scheduledAt),[opens,opens+390*minute,opens+780*minute])
  const {post} = await add(member)
  assert.equal(post.state,'queued')
  assert.deepEqual((await state()).posts.filter(p=>p.id!==post.id),before)
  assert.deepEqual((await member('GET','state')).posts.map(p=>p.id),[post.id])
})

test('a late capture uses the remaining time, then overflow moves to the next local window',async t=>{
  const {queue,addPost,at,times,send} = await timedFixture(t,'2026-01-02T05:57:55Z')
  const ids = Array.from({length:4},addPost)
  assert.deepEqual(times(ids),['2026-01-02T05:59','2026-01-02T06:00','2026-01-02T17:00','2026-01-03T06:00'])
  at('2026-01-02T06:05:00Z')
  await queue.tick()
  assert.equal(send.mock.callCount(),0)
  assert.deepEqual(times(ids),['2026-01-02T17:00','2026-01-02T21:20','2026-01-03T01:40','2026-01-03T06:00'])
  at('2026-01-02T17:00:01Z')
  await queue.tick()
  assert.equal(send.mock.callCount(),1)
  assert.deepEqual(times(ids.slice(1)),['2026-01-02T21:20','2026-01-03T01:40','2026-01-03T06:00'])
  at('2026-01-02T18:00:00Z')
  ids.push(addPost())
  const adjusted = times(ids.slice(1))
  assert.ok(adjusted[0] < '2026-01-02T21:20' && adjusted[0] > '2026-01-02T18:00')
  assert.equal(adjusted.at(-1),'2026-01-03T06:00')
  assert.equal(new Set(adjusted).size,4)
  assert.equal(queue.post(ids[0]).state,'sent')
})

test('reserved minutes, removing posts, and returning to the fixed buffer',async t=>{
  const {queue,addPost,times} = await timedFixture(t,'2026-01-01T15:00:00Z')
  const ids = Array.from({length:4},addPost)
  queue.edit(ids[1],{mode:'manual',scheduledAt:opens+390*minute},'owner')
  assert.deepEqual(times(ids),['2026-01-01T17:00','2026-01-01T23:30','2026-01-01T23:31','2026-01-02T06:00'])
  queue.edit(ids[1],{mode:'hold'},'owner')
  assert.equal(queue.post(ids[1]).scheduledAt,null)
  assert.equal(times([ids[2]])[0],'2026-01-01T23:30')
  queue.remove(ids[3],'owner')
  assert.equal(times([ids[2]])[0],'2026-01-02T06:00')
  queue.settings({daily:null})
  assert.deepEqual(times([ids[0],ids[2]]),['2026-01-01T15:01','2026-01-01T15:06'])
})

test('spring gaps and repeated fall hours respect the local daily window',async t=>{
  const spring = await timedFixture(t,'2026-03-08T08:00:00Z',{...daily,start:'02:15',end:'03:15'})
  const ids = [spring.addPost(),spring.addPost()]
  assert.deepEqual(spring.times(ids),['2026-03-08T10:00','2026-03-08T10:15'])
  spring.queue.settings({daily:{...daily,start:'02:00',end:'02:30'}})
  assert.deepEqual(spring.times(ids),['2026-03-09T09:00','2026-03-09T09:30'])
  const fall = await timedFixture(t,'2026-11-01T07:00:00Z',{...daily,start:'01:00',end:'01:01'})
  assert.deepEqual(fall.times(Array.from({length:3},fall.addPost)),['2026-11-01T08:00','2026-11-01T08:01','2026-11-02T09:00'])
})

async function timedFixture(t, current, window = daily) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let time = Date.parse(current)
  const send = t.mock.fn(async ()=>'sent')
  const {queue} = await createApp(db, {key:Buffer.alloc(32),now:()=>time,send,
    check:async ({target})=>({name:'Fixture',group:target})})
  db.exec("INSERT INTO accounts VALUES('owner','owner',1,zeroblob(0),zeroblob(0),NULL)")
  await queue.connect({platform:'discord',target:'101',token:'fixture'})
  queue.settings({daily:window})
  let seq = 0
  const addPost = () => queue.add({url:'https://x.com/news/status/'+(++seq)},'owner').post.id
  return {queue,send,addPost,at:value=>{time=new Date(value).getTime()},
    times:ids=>ids.map(id=>new Date(queue.post(id).scheduledAt).toISOString().slice(0,16))}
}

test('repeated captures never postpone the next slot and unrelated changes leave it alone',async t=>{
  const {queue,addPost,at} = await timedFixture(t,'2026-01-01T15:00:00Z')
  const ids = Array.from({length:10},addPost)
  at(opens)
  await queue.tick()
  const next = ()=>queue.post(ids[1]).scheduledAt
  let promised = next()
  const held = queue.add({url:'https://x.com/news/status/999',hold:true},'owner').post.id
  at(opens+10*minute)
  queue.remove(held,'owner')
  queue.settings({paused:true})
  queue.settings({paused:false})
  queue.settings({daily})
  assert.equal(next(),promised)
  for (let i=1;i<=5;i++) {
    at(opens+i*10*minute)
    addPost()
    assert.ok(next()<=promised)
    promised = next()
  }
  at(promised)
  await queue.tick()
  assert.equal(queue.post(ids[1]).state,'sent')
})
