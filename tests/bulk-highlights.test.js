import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const start = Date.UTC(2026,0,1,12)
const daily = {start:'09:00',end:'22:00',timeZone:'UTC'}

// In-memory roles, a fixed clock and an injected sender. No logins or providers.
async function fixture(t, main=true) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = start, seq = 0
  const send = t.mock.fn(async ()=>'123')
  const {queue,accounts,server} = await createApp(db,{
    key:Buffer.alloc(32), now:()=>now, send, botFetch:assert.fail,
    check:async ({target,threadId})=>({name:'Fixture',group:'Room '+target,threadId}),
  })
  const principal = id=>accounts.list().find(a=>a.id===id)
  t.mock.method(accounts,'session',principal)
  t.mock.method(accounts,'fromKey',principal)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Member',0,zeroblob(0),zeroblob(0))`)
  const [general,news,topic] = [await queue.connect({platform:'discord',target:'101',token:'fixture'}),
    await queue.connect({platform:'discord',target:'102',token:'fixture'}),
    await queue.connect({platform:'telegram',target:'-201',threadId:42,token:'fixture'})]
  if (main) queue.configureHighlights({mainBotId:general,previousMainBotId:null,revision:0},'owner')
  async function request(method,path,body,actor='owner') {
    const headers = {'content-type':'application/json',
      ...(actor==='extension' ? {authorization:'Bearer owner'} : {cookie:'relay='+actor})}
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers,url:'/api/'+path})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await server.listeners('request')[0](req,res)
    return res
  }
  const ok = async (...args)=>{
    const res = await request(...args)
    assert.equal(res.status,200,args[0]+' '+args[1]+' '+JSON.stringify(res.data))
    return res.data
  }
  const post = id=>queue.list(queue.scope('owner')).find(p=>p.id===id)
  const snap = id=>{
    const {state,manual,scheduledAt,dayChoice=null,pairPosition=null,highlighted,deliveries} = post(id)
    const pair=queue.visiblePair(id,queue.scope('owner'))
    const partnerId=pair ? (pair.position===1 ? pair.secondId : pair.firstId) : null
    return {id,state,manual,scheduledAt,dayChoice,pairPosition,partnerId,highlighted,
      revisions:Object.fromEntries(deliveries.filter(d=>d.status==='pending').map(d=>[d.botId,d.revision]))}
  }
  const rows = ()=>['posts','deliveries','post_pairs','post_days','activity']
    .map(table=>db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
  // Every refusal, whatever its cause, must leave the queue and activity untouched.
  async function refuse(body,actor,internal=false) {
    const before = rows()
    const {status,data} = await request('POST','posts/highlights',body,actor)
    assert.ok(status>=400 && (internal || status<500),'Expected a refusal, got '+status+' '+JSON.stringify(data))
    assert.notEqual(data.error,'Unknown request.')
    assert.deepEqual(rows(),before)
    assert.equal(queue.db.isTransaction ?? false,false)
  }
  return {db,queue,general,news,topic,send,request:ok,post,snap,rows,refuse,
    ids:id=>post(id).deliveries.map(d=>d.botId).sort(),
    add:async body=>(await ok('POST','posts',{url:'https://x.com/fixture/status/'+(++seq),...body})).post.id,
    star:targets=>({highlighted:true,mainBotId:general,mainRevision:0,targets}),
    batch:(ids,highlighted=true)=>({highlighted,mainBotId:queue.mainDestination()?.id ?? null,
      mainRevision:queue.mainDestination()?.revision ?? null,posts:ids.map(snap)}),
    apply:(body,actor)=>ok('POST','posts/highlights',body,actor),
    tick:async id=>{now=post(id).scheduledAt;await queue.tick()},
  }
}

test('bulk changes on held drafts ignore a day choice from when the post was queued',async t=>{
  const f=await fixture(t)
  f.queue.settings({daily})
  const id=await f.add({targets:[f.news]})
  await f.request('PATCH','posts/'+id,{day:'next'})
  await f.request('PATCH','posts/'+id,{targets:[]})
  await f.apply(f.batch([id]))
  assert.equal(f.post(id).state,'held')
  assert.equal(f.post(id).highlighted,true)
  assert.deepEqual(f.ids(id),[f.general])
})

test('marking adds the main route, keeps other choices and never releases a hold',async t=>{
  const f=await fixture(t), {general,news,topic}=f
  const auto=await f.add({targets:[news]}), held=await f.add({targets:[news],hold:true})
  const manual=await f.add({targets:[news,topic]}), other=await f.add({targets:[news]})
  await f.request('PATCH','posts/'+manual,{mode:'manual',scheduledAt:start+3600_000})
  const activity=f.rows().at(-1).length
  assert.deepEqual(await f.apply(f.batch([auto,held,manual])),{updated:3,held:0})
  assert.deepEqual([auto,held].map(f.ids),[[general,news].sort(),[general,news].sort()])
  assert.deepEqual(f.ids(manual),[general,news,topic].sort())
  assert.deepEqual([auto,held,manual].map(id=>[f.post(id).state,f.post(id).highlighted]),[['queued',true],['held',true],['queued',true]])
  assert.equal(f.post(manual).scheduledAt,start+3600_000)
  assert.equal(f.post(other).highlighted,false)
  assert.deepEqual(f.ids(other),[news])
  assert.ok(f.rows().at(-1).length>activity)
  assert.equal(f.send.mock.callCount(),0)
})

test('clearing counts only new holds, separates an emptied pair and can be marked again',async t=>{
  const f=await fixture(t), {general,news}=f
  const mixed=await f.add(f.star([general,news])), only=await f.add(f.star([general]))
  const held=await f.add({...f.star([general]),hold:true}), partner=await f.add({targets:[news]})
  await f.request('POST','posts/pair',{first:f.snap(only),second:f.snap(partner)})
  assert.deepEqual(await f.apply(f.batch([mixed,only,held],false)),{updated:3,held:1})
  assert.deepEqual([mixed,only,held].map(id=>[f.post(id).state,f.post(id).highlighted,f.ids(id)]),
    [['queued',false,[news]],['held',false,[]],['held',false,[]]])
  assert.equal(f.post(only).scheduledAt,null)
  assert.equal(f.post(partner).state,'queued')
  assert.equal(f.post(partner).pairPosition,undefined)
  assert.deepEqual(await f.apply(f.batch([only,held])),{updated:2,held:0})
  for (const id of [only,held]) assert.deepEqual([f.post(id).state,f.ids(id)],['held',[general]])
  assert.equal(f.send.mock.callCount(),0)
})

test('without a main destination a batch only changes the local mark',async t=>{
  const f=await fixture(t,false), a=await f.add({targets:[f.news]}), b=await f.add({targets:[f.general]})
  for (const mark of [true,false]) {
    assert.deepEqual(await f.apply(f.batch([a,b],mark)),{updated:2,held:0})
    assert.deepEqual([a,b].map(id=>[f.post(id).highlighted,f.post(id).state,f.ids(id)]),
      [[mark,'queued',[f.news]],[mark,'queued',[f.general]]])
  }
})

test('invalid, oversized, repeated, unknown and mixed selections are refused',async t=>{
  const f=await fixture(t), {general,news}=f, ids=[]
  for (let i=0;i<51;i++) ids.push(await f.add({targets:[news]}))
  const body=f.batch(ids.slice(0,2)), [a,b]=body.posts
  for (const change of [{highlighted:'true'},{mainBotId:news},{mainRevision:99},{mainBotId:null,mainRevision:null},
    {posts:undefined},{posts:{}},{posts:[]},{posts:[a,null]},{posts:[a,a]},
    {posts:[a,{...b,id:'00000000-0000-4000-8000-000000000000'}]}]) await f.refuse({...body,...change})
  await f.refuse(f.batch(ids))
  const marked=await f.add(f.star([general]))
  for (const mark of [true,false]) await f.refuse(f.batch([ids[0],marked],mark))
  assert.deepEqual(await f.apply(f.batch(ids.slice(0,50))),{updated:50,held:0})
  assert.equal(f.post(ids[50]).highlighted,false)
})

test('every snapshot field and route revision must still match',async t=>{
  const f=await fixture(t), {general,news}=f
  f.queue.settings({daily})
  const a=await f.add({targets:[news]}), b=await f.add({targets:[news]})
  await f.request('PATCH','posts/'+b,{day:'next'})
  const body=f.batch([a,b]), [first,second]=body.posts
  assert.equal(second.dayChoice,'2026-01-02')
  for (const change of [{state:'held'},{manual:true},{scheduledAt:second.scheduledAt+60_000},{scheduledAt:null},
    {scheduledAt:undefined},{dayChoice:null},{dayChoice:'2026-01-03'},{pairPosition:1},{highlighted:true},
    {revisions:{}},{revisions:{[news]:1}},{revisions:{[news]:0,[general]:0}}]) {
    await f.refuse({...body,posts:[first,{...second,...change}]})
  }
  for (const [id,target] of [[news,'103'],[general,'104']]) {
    const stale=f.batch([a,b])
    await f.request('PATCH','bots/'+id,{...f.queue.bots().find(d=>d.id===id),target})
    await f.refuse(stale)
  }
  const moved=f.batch([a,b])
  await f.request('PATCH','posts/'+a,{mode:'manual',scheduledAt:start+7200_000})
  await f.refuse(moved)
  assert.deepEqual(await f.apply(f.batch([a,b])),{updated:2,held:0})
  assert.equal(f.post(b).dayChoice,'2026-01-02')
})

test('sent and failed posts are refused and receipts stay intact',async t=>{
  const f=await fixture(t), {general,news}=f
  const sent=await f.add(f.star([general,news])), before=f.snap(sent)
  await f.tick(sent)
  const failed=await f.add(f.star([general]))
  f.send.mock.mockImplementationOnce(async()=>{throw new Error('Simulated failure')})
  await f.tick(failed)
  assert.equal(f.post(failed).state,'failed')
  const good=await f.add(f.star([general])), body=f.batch([good],false)
  for (const bad of [before,{...before,state:'sent',scheduledAt:null,revisions:{}},f.snap(failed)]) {
    await f.refuse({...body,posts:[...body.posts,bad]})
  }
  const receipt=()=>f.rows().slice(0,2).map((table,i)=>table.filter(r=>[sent,failed].includes(i ? r.postId : r.id)))
  const receipts=receipt(), calls=f.send.mock.callCount()
  assert.deepEqual(await f.apply(body),{updated:1,held:1})
  assert.deepEqual(receipt(),receipts)
  assert.equal(f.send.mock.callCount(),calls)
})

test('a late routing, storage or activity failure rolls back the whole batch',async t=>{
  const f=await fixture(t), {general,news}=f, ids=[]
  for (let i=0;i<3;i++) ids.push(await f.add({targets:[news]}))
  const [free,a,b]=ids
  await f.request('POST','posts/pair',{first:f.snap(a),second:f.snap(b)})
  f.db.prepare('UPDATE bots SET dailyLimit=1 WHERE id=?').run(general)
  await f.refuse(f.batch(ids))
  t.mock.method(console,'error',()=>{})
  for (const event of [`UPDATE OF highlighted ON posts WHEN new.id='${a}'`,'INSERT ON activity']) {
    f.db.exec(`CREATE TRIGGER broken BEFORE ${event} BEGIN SELECT RAISE(ABORT,'Simulated failure'); END`)
    await f.refuse(f.batch([free,a]),'owner',true)
    f.db.exec('DROP TRIGGER broken')
  }
  assert.deepEqual(await f.apply(f.batch([free,a])),{updated:2,held:0})
  assert.deepEqual([f.post(a).pairPosition,f.post(b).pairPosition],[1,2])
})

test('new holds free their daily slots for the remaining posts',async t=>{
  const f=await fixture(t), {general,news}=f
  f.queue.settings({daily:{...daily,limit:1}})
  const a=await f.add(f.star([general])), b=await f.add(f.star([general]))
  const c=await f.add({targets:[news]}), d=await f.add(f.star([general,news]))
  const days=(...ids)=>ids.map(id=>new Date(f.post(id).scheduledAt).getUTCDate())
  assert.deepEqual(days(a,b,c,d),[1,2,3,4])
  assert.deepEqual(await f.apply(f.batch([a,b,d],false)),{updated:3,held:2})
  assert.deepEqual(days(c,d),[1,2])
})

test('only portal users who control the main route and every whole post can change a batch',async t=>{
  const f=await fixture(t), {general,news,topic}=f
  const own=await f.add({targets:[news]}), partial=await f.add({targets:[news,topic]}), hidden=await f.add({targets:[topic]})
  f.queue.changeAccess('member',[news])
  for (const actor of ['anonymous','extension','member']) await f.refuse(f.batch([own]),actor)
  f.queue.changeAccess('member',[general,news])
  for (const id of [partial,hidden]) await f.refuse(f.batch([own,id]),'member')
  assert.deepEqual(await f.apply(f.batch([own]),'member'),{updated:1,held:0})
  const authors=f.db.prepare('SELECT botId,authorizedBy FROM deliveries WHERE postId=?').all(own)
  assert.deepEqual(Object.fromEntries(authors.map(r=>[r.botId,r.authorizedBy])),{[news]:'owner',[general]:'member'})
})

test('a member clearing a batch never moves private daily slots',async t=>{
  const f=await fixture(t), {general,news}=f
  f.queue.settings({daily})
  f.queue.changeAccess('member',[general])
  const shared=[await f.add(f.star([general])),await f.add(f.star([general]))]
  const hidden=[await f.add({targets:[news]}),await f.add({targets:[news]})]
  const times=()=>hidden.map(id=>f.post(id).scheduledAt), before=times()
  assert.deepEqual(await f.apply(f.batch(shared,false),'member'),{updated:2,held:2})
  assert.deepEqual(times(),before)
})
