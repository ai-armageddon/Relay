import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../server/app.js'

const minute = 60_000
const start = Date.UTC(2026,0,1,8)
const opens = start + 60*minute
const daily = {start:'09:00',end:'17:00',timeZone:'UTC'}

// Exercise extension receipts, portal changes and the worker in a single
// in-memory workspace. Never contact X or either provider.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = start, seq = 0
  const send = t.mock.fn(async ()=>'receipt')
  const options = {key:Buffer.alloc(32),now:()=>now,send,botFetch:assert.fail,
    check:async ({target})=>({name:'Example',group:target})}
  let {server,accounts,queue} = await createApp(db,options)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','Owner',1,zeroblob(0),zeroblob(0)),('editor','Editor',0,zeroblob(0),zeroblob(0))`)
  const discord = await queue.connect({platform:'discord',target:'123',token:'fixture'})
  const telegram = await queue.connect({platform:'telegram',target:'-456',token:'fixture'})
  queue.changeAccess('editor',[discord])
  const client = (id,portal=false)=>{
    const auth = portal ? {cookie:'relay='+accounts.newSession(id)} : {authorization:'Bearer '+accounts.issueKey(id)}
    return async (path,body={},expected=200,method='POST')=>{
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      Object.assign(req,{method,url:'/api/'+path,headers:{...auth,'content-type':'application/json'}})
      const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await server.listeners('request')[0](req,res)
      assert.equal(res.status,expected,path+' '+JSON.stringify(res.data.error))
      return res.data
    }
  }
  const owner = client('owner'), editor = client('editor'), portal = client('owner',true)
  const add = (actor=owner,fields={})=>actor('posts',{url:'https://fxtwitter.com/maker/status/'+(++seq),...fields})
  const pair = (firstId,secondId,actor=owner,expected=200)=>actor('extension/pair',{firstId,secondId},expected)
  const create = async (actor=owner)=>{
    const a = await add(actor), b = await add(actor)
    assert.equal(b.pairCandidate.id,a.post.id)
    await pair(a.post.id,b.post.id,actor)
    return [a.post.id,b.post.id]
  }
  const board = (actor='owner')=>queue.list(queue.scope(actor))
  return {db,send,owner,editor,portal,discord,telegram,add,pair,create,board,get queue(){return queue},
    get:id=>queue.post(id),at:time=>{now=time},tick:time=>{now=time;return queue.tick()},
    reopen:async ()=>{({server,queue}=await createApp(db,options))},
    attempts:()=>send.mock.calls.map(c=>[c.arguments[1].id,c.arguments[0].id])}
}

test('pairing is opt-in, private and tied to the most recent two captures within five minutes',async t=>{
  const {add,owner,editor,portal,at,pair,board,queue,telegram} = await fixture(t)
  const a = await add(owner,{text:'Private preview'})
  assert.equal(a.pairCandidate,undefined)
  assert.equal((await add(editor)).pairCandidate,undefined)
  at(start+5*minute)
  const b = await add()
  assert.deepEqual(b.pairCandidate,{id:a.post.id,statusId:'1'})
  assert.equal(board().some(p=>p.pairPosition),false)
  const first = a.post.id, second = b.post.id
  await pair(first,second,portal,404)
  await pair(first,second,editor,409)
  await pair(second,first,owner,409)
  await pair(first,first,owner,409)
  await pair(first,null,owner,400)
  const third = (await add()).post.id
  await pair(first,second,owner,409)
  await pair(second,third)
  await pair(second,third,owner,409)
  assert.equal((await add()).pairCandidate,undefined)
  at(start+10*minute+1)
  assert.equal((await add()).pairCandidate,undefined)
  assert.equal((await add(owner,{hold:true})).pairCandidate,undefined)
  assert.equal((await add()).pairCandidate,undefined)
  const other = (await add(owner,{targets:[telegram]})).post.id
  const last = await add()
  assert.equal(last.pairCandidate,undefined)
  await pair(other,last.post.id,owner,409)
  const changed = await add()
  queue.edit(last.post.id,{mode:'manual',scheduledAt:opens},'owner')
  await pair(last.post.id,changed.post.id,owner,409)
  assert.equal((await add(portal)).pairCandidate,undefined)
  await add(portal,{url:'https://example.org/status/500'})
  assert.equal((await add()).pairCandidate,undefined)
})

test('one slot survives daily reflow, buffer changes, restart and ordered back-to-back delivery',async t=>{
  const f = await fixture(t)
  const {add,create,board,get,discord,telegram,attempts,tick} = f
  const earlier = (await add()).post.id
  const [first,second] = await create()
  const later = (await add()).post.id
  const ids = [earlier,first,second,later]
  const times = ()=>ids.map(id=>get(id).scheduledAt)
  assert.deepEqual(times(),[1,6,6,11].map(n=>start+n*minute))
  f.queue.settings({daily})
  const middle = opens+240*minute
  assert.deepEqual(times(),[opens,middle,middle,opens+480*minute])
  f.queue.settings({daily:null,buffer:30})
  assert.deepEqual(times(),[1,31,31,61].map(n=>start+n*minute))
  f.queue.settings({daily})
  await f.reopen()
  assert.deepEqual(board().map(p=>p.id),ids)
  assert.deepEqual(board().map(p=>p.pairPosition),[undefined,1,2,undefined])
  assert.deepEqual(times(),[opens,middle,middle,opens+480*minute])
  await tick(opens)
  await tick(middle)
  assert.deepEqual(attempts(),[earlier,first,second].flatMap(id=>[[id,discord],[id,telegram]]))
  assert.equal(get(first).state,'sent')
  assert.equal(get(second).state,'sent')
  assert.deepEqual(board().map(p=>p.id),[later])
  assert.equal(get(later).scheduledAt,opens+480*minute)
})

test('unpairing, undo, removal and individual scheduling leave the surviving post independent',async t=>{
  const {add,create,pair,portal,owner,queue,get,board} = await fixture(t)
  queue.settings({daily})
  const a = await add(), b = await add()
  await pair(a.post.id,b.post.id)
  await owner('posts/'+b.post.id+'/undo',{undoToken:b.undoToken})
  assert.deepEqual(board().map(p=>[p.id,p.pairPosition]),[[a.post.id,undefined]])
  const [first,second] = await create()
  await portal('posts/'+second,{unpair:true},200,'PATCH')
  assert.ok(get(first).scheduledAt < get(second).scheduledAt)
  await portal('posts/'+first,{unpair:true},409,'PATCH')
  const [held,other] = await create()
  queue.edit(held,{mode:'hold'},'owner')
  assert.equal(get(held).state,'held')
  assert.equal(get(other).state,'queued')
  const [removed,survivor] = await create()
  queue.remove(removed,'owner')
  assert.equal(get(survivor).state,'queued')
  const [pinned,automatic] = await create()
  queue.edit(pinned,{mode:'manual',scheduledAt:opens+30*minute},'owner')
  assert.equal(get(pinned).manual,1)
  assert.equal(get(automatic).manual,0)
  assert.ok(board().every(p=>!p.pairPosition))
})

test('both posts respect the second undo window and fixed member reservations',async t=>{
  const {get,add,at,tick,editor,pair,queue,attempts,discord} = await fixture(t)
  const first = (await add(editor)).post.id
  const original = get(first).scheduledAt
  at(original-1000)
  const second = (await add(editor)).post.id
  await pair(first,second,editor)
  assert.equal(get(first).scheduledAt,get(second).scheduledAt)
  assert.ok(get(first).scheduledAt>=get(second).undoUntil)
  await tick(original)
  assert.deepEqual(attempts(),[])
  const protectedPost = (await add()).post.id
  const before = get(protectedPost).scheduledAt
  await tick(get(first).scheduledAt)
  assert.deepEqual(attempts(),[[first,discord],[second,discord]])
  assert.equal(get(protectedPost).scheduledAt,before)
  queue.settings({daily})
  const locked = get(protectedPost).scheduledAt
  const a = (await add(editor)).post.id, b = (await add(editor)).post.id
  await pair(a,b,editor)
  assert.equal(get(protectedPost).scheduledAt,locked)
  assert.notEqual(get(a).scheduledAt,locked)
  queue.edit(a,{unpair:true},'editor')
  assert.notEqual(get(a).scheduledAt,get(b).scheduledAt)
  assert.equal(get(protectedPost).scheduledAt,locked)
})

test('Send now rejects stale receipts and only dispatches the post explicitly confirmed',async t=>{
  const {queue,at,create,get,discord,telegram,attempts,board} = await fixture(t)
  const [first,second] = await create()
  at(start+11000)
  const snapshot = {targets:[discord,telegram],scheduledAt:get(first).scheduledAt}
  await assert.rejects(queue.sendNow(first,'owner',snapshot),{status:409})
  await queue.sendNow(first,'owner',{...snapshot,pairPosition:1})
  assert.deepEqual(attempts(),[[first,discord],[first,telegram]])
  assert.deepEqual(board().map(p=>[p.id,p.pairPosition,p.scheduledAt]),[[second,undefined,snapshot.scheduledAt]])
})

test('first delivery failure or interrupted delivery holds the unattempted follow-up',async t=>{
  for (const interrupted of [true,false]) {
    const f = await fixture(t)
    const [first,second] = await f.create()
    if (interrupted) {
      f.db.prepare("UPDATE posts SET state='sending' WHERE id=?").run(first)
      f.db.prepare("UPDATE deliveries SET status='sending' WHERE postId=?").run(first)
      await f.reopen()
    } else {
      f.send.mock.mockImplementation(async bot=>{if (bot.id===f.telegram) throw new Error('Mock error')})
      await f.tick(f.get(first).scheduledAt)
    }
    await f.tick(start+365*minute)
    assert.equal(f.get(first).state,'failed')
    assert.equal(f.get(second).state,'held')
    assert.equal(f.get(second).scheduledAt,null)
    assert.ok(f.attempts().every(([id])=>id===first))
    assert.ok(f.board().every(p=>!p.pairPosition))
  }
})

test('edits, removal, revocation and pause while sending cannot force an unwanted follow-up',async t=>{
  for (const action of ['hold','remove','revoke','pause','add']) {
    const {queue,editor,add,create,get,send,attempts,discord,tick} = await fixture(t)
    const [first,second] = await create(editor)
    const deferred = Promise.withResolvers()
    send.mock.mockImplementationOnce(()=>deferred.promise)
    const running = tick(get(first).scheduledAt)
    assert.equal(get(first).state,'sending')
    if (action==='hold') queue.edit(second,{mode:'hold'},'owner')
    if (action==='remove') queue.remove(second,'owner')
    if (action==='revoke') queue.changeAccess('editor',[])
    if (action==='pause') queue.settings({paused:true})
    if (action==='add') await add()
    await queue.tick()
    deferred.resolve()
    await running
    assert.deepEqual(attempts(),action==='add' ? [[first,discord],[second,discord]] : [[first,discord]],action)
  }
})

test('a GitHub follow-up shares its X demo’s daily slot, and stale requests roll back the new post',async t=>{
  const f = await fixture(t)
  const {owner,portal,editor,add,board,get,tick,send,discord} = f
  f.queue.settings({daily})
  const state = ()=>portal('state',{},200,'GET')
  const first = (await add()).post.id
  f.at(start+3*minute)
  const follow = {url:'https://github.com/maker/demo',links:['https://example.org/guide'],pairWith:first}
  assert.equal((await state()).pairCandidate,first)
  await owner('posts',follow,400)
  await editor('posts',{url:'https://x.com/maker/status/55',pairWith:first},400)
  await portal('posts',{...follow,targets:[discord]},409)
  await portal('posts',{...follow,hold:true},409)
  assert.equal(board().length,1)
  const second = (await portal('posts',follow)).post.id
  assert.equal((await state()).pairCandidate,undefined)
  assert.deepEqual(board().map(p=>[p.id,p.pairPosition]),[[first,1],[second,2]])
  assert.equal(get(first).scheduledAt,get(second).scheduledAt)
  assert.deepEqual((await owner('extension/saved',{},200,'GET')).posts,[{id:first,statusId:'1',removable:true}])
  await portal('posts',{url:'https://example.org/stale',pairWith:first},409)
  assert.equal(board().length,2)
  const unrelated = (await add()).post.id
  assert.deepEqual(board().map(p=>p.scheduledAt),[opens,opens,opens+480*minute])
  await tick(opens)
  assert.deepEqual(send.mock.calls.map(c=>c.arguments[1].url),[get(first).url,get(first).url,follow.url,follow.url])
  assert.deepEqual(send.mock.calls.at(-1).arguments[1].links,follow.links)
  assert.deepEqual(board().map(p=>p.id),[unrelated])
})

test('a first post coming due during the extension prompt waits only until the new undo period ends',async t=>{
  const {add,get,tick,at,attempts,discord,telegram}=await fixture(t)
  const first = (await add()).post.id
  const due = get(first).scheduledAt
  at(due-1500)
  const second = await add()
  assert.equal(second.pairCandidate.id,first)
  await tick(due)
  assert.deepEqual(attempts(),[])
  await tick(get(second.post.id).undoUntil)
  assert.deepEqual(attempts(),[[first,discord],[first,telegram]])
  assert.equal(get(second.post.id).state,'queued')
})

test('unpair by another member attributes the new reservation and invalidates its old undo receipt',async t=>{
  const {add,pair,get,queue,discord} = await fixture(t)
  const first = (await add(undefined,{targets:[discord]})).post.id
  const second = (await add(undefined,{targets:[discord]})).post.id
  await pair(first,second)
  queue.edit(first,{unpair:true},'editor')
  assert.equal(get(second).undoHash,null)
  assert.ok(get(second).scheduledAt>get(first).scheduledAt)
  queue.changeAccess('editor',[])
  assert.equal(get(first).state,'queued')
  assert.equal(get(second).state,'held')
})
