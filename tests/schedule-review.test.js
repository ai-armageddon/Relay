import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const at = hours => Date.UTC(2026,0,1,12+hours)
const custom = hours => ({mode:'manual',scheduledAt:at(hours)})
const mark = highlighted => ({highlighted,mainBotId:null,mainRevision:null})

// Exercise the real request handler with in-memory state, a fixed clock, stubbed
// logins and an injected sender. No listener or live provider is involved.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = at(0), seq = 0
  const send = t.mock.fn(async ()=>'123')
  const {server,accounts,queue} = await createApp(db,{
    key:Buffer.alloc(32), now:()=>now, send, botFetch:assert.fail,
    check:async ({target,threadId})=>({name:'Fixture',group:'Room '+target,threadId}),
  })
  t.mock.method(accounts,'session',id=>accounts.list().find(a=>a.id===id))
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Member',0,zeroblob(0),zeroblob(0))`)
  const connect = target=>queue.connect({platform:'discord',target,token:'fixture'})
  const general = await connect('101'), news = await connect('102'), topic = await connect('103')
  async function request(method,path,body,actor='owner',expected=200) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),
      {method,url:'/api/'+path,headers:{'content-type':'application/json',cookie:'relay='+actor}})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await server.listeners('request')[0](req,res)
    assert.ok(expected==='4xx' ? res.status>=400 && res.status<500 : res.status===expected,
      method+' '+path+' returned '+res.status+' '+JSON.stringify(res.data)+', expected '+expected)
    return res.data
  }
  const rows = ()=>['posts','deliveries','post_pairs','post_days'].map(table=>db.prepare('SELECT * FROM '+table).all())
  const edit = (id,body,actor,expected)=>request('PATCH','posts/'+id,body,actor,expected)
  // Build the request only from what this login can see on its board.
  function plan(id,change={},actor='owner') {
    const board = queue.list(queue.scope(actor)), i = board.findIndex(p=>p.id===id), post = board[i]
    const {state,manual,highlighted,pairPosition,deliveries} = post
    const {mode='auto',targets=deliveries.map(d=>d.botId),scheduledAt} = change
    return {mode,targets,scheduledAt,review:{state,manual,highlighted,
      manualTime:manual ? post.scheduledAt : null, dayChoice:post.dayChoice ?? null,
      partnerId:pairPosition ? board[pairPosition===1 ? i+1 : i-1].id : null,
      deliveries:Object.fromEntries(deliveries.map(d=>[d.botId,{status:d.status,revision:d.revision}])),
      targetRevisions:Object.fromEntries(queue.bots().filter(b=>targets.includes(b.id)).map(b=>[b.id,b.revision]))}}
  }
  const pairSide = id=>{
    const {state,manual,dayChoice,deliveries} = plan(id).review
    return {id,state,manual,dayChoice,scheduledAt:queue.post(id).scheduledAt,
      revisions:Object.fromEntries(Object.entries(deliveries).map(([id,d])=>[id,d.revision]))}
  }
  return {queue,send,general,news,topic,edit,plan,request,
    add:async targets=>(await request('POST','posts',{url:'https://x.com/fixture/status/'+(++seq),targets})).post.id,
    // A denied request must leave every schedule, route and authorization alone.
    deny:async (id,body,actor,expected=409)=>{
      const before = rows()
      const data = await edit(id,body,actor,expected)
      assert.deepEqual(rows(),before)
      return data
    },
    link:(a,b)=>request('POST','posts/pair',{first:pairSide(a),second:pairSide(b)}),
    reroute:id=>request('PATCH','bots/'+id,{...queue.bots().find(b=>b.id===id),target:'999'}),
    routes:id=>db.prepare('SELECT botId,status,authorizedBy FROM deliveries WHERE postId=? ORDER BY rowid').all(id).map(d=>Object.values(d)),
    summary:id=>{const p=queue.post(id);return [p.state,p.manual,p.scheduledAt]},
    tick:id=>{now=queue.post(id).scheduledAt;return queue.tick()},
    attempts:()=>send.mock.calls.map(({arguments:[bot,p]})=>[p.id,bot.id])}
}

const cases = {
  'a hold':{change:(f,id)=>f.edit(id,{mode:'hold'})},
  'a new custom time':{change:(f,id)=>f.edit(id,custom(2))},
  'a moved custom time':{setup:(f,id)=>f.edit(id,custom(2)),change:(f,id)=>f.edit(id,custom(3))},
  'a return to automatic time':{setup:(f,id)=>f.edit(id,custom(2)),change:(f,id)=>f.edit(id,{mode:'auto'})},
  'a replaced destination':{change:(f,id)=>f.edit(id,{targets:[f.general]})},
  'an added destination':{change:(f,id)=>f.edit(id,{targets:[f.news,f.topic]})},
  'a new highlight':{change:(f,id)=>f.edit(id,mark(true))},
  'a removed highlight':{setup:(f,id)=>f.edit(id,mark(true)),change:(f,id)=>f.edit(id,mark(false))},
  'linking':{change:(f,id,other)=>f.link(id,other)},
  'unpairing':{setup:(f,id,other)=>f.link(other,id),change:(f,id)=>f.edit(id,{unpair:true})},
  'a day choice':{change:(f,id)=>f.edit(id,{day:'next'})},
  'a cleared day choice':{setup:(f,id)=>f.edit(id,{day:'next'}),change:(f,id)=>f.edit(id,{day:'auto'})},
  'a changed current route':{change:f=>f.reroute(f.news)},
  'a changed new route':{targets:f=>[f.news,f.general],change:f=>f.reroute(f.general)},
}
for (const [name,{setup,change,targets}] of Object.entries(cases)) {
  test('a schedule reviewed before '+name+' is rejected without side effects',async t=>{
    const f = await fixture(t)
    f.queue.settings({daily:{start:'09:00',end:'22:00',timeZone:'UTC'}})
    const id = await f.add([f.news]), other = await f.add([f.news])
    await setup?.(f,id,other)
    const choice = {targets:targets?.(f) ?? [f.news]}
    const stale = [f.plan(id,choice),f.plan(id,{...choice,...custom(5)})]
    await change(f,id,other)
    for (const body of stale) await f.deny(id,body)
    await f.edit(id,f.plan(id,{...choice,...custom(5)}))
    assert.deepEqual(f.summary(id),['queued',1,at(5)])
    assert.deepEqual(f.attempts(),[])
  })
}

test('unchanged reviews can switch modes, retarget and release a hold',async t=>{
  const f = await fixture(t), {general,news,topic} = f
  await f.add([general])
  const id = await f.add([news])
  // Automatic times drift on their own and are not part of the review.
  const reviewed = f.plan(id,{...custom(2),targets:[news,topic]}), slot = f.queue.post(id).scheduledAt
  f.queue.settings({buffer:30})
  assert.notEqual(f.queue.post(id).scheduledAt,slot)
  await f.edit(id,reviewed)
  assert.deepEqual(f.summary(id),['queued',1,at(2)])
  assert.deepEqual(f.routes(id),[[news,'pending','owner'],[topic,'pending','owner']])
  await f.edit(id,f.plan(id,{targets:[general]}))
  assert.deepEqual(f.summary(id).slice(0,2),['queued',0])
  assert.deepEqual(f.routes(id),[[general,'pending','owner']])
  await f.edit(id,{mode:'hold'})
  await f.edit(id,f.plan(id))
  assert.equal(f.queue.post(id).state,'queued')
})

test('scheduling from failed checks every receipt and retries only the unsent destination',async t=>{
  const f = await fixture(t), {general,news,topic} = f
  const id = await f.add([general,news]), other = await f.add([topic])
  const early = f.plan(id)
  f.send.mock.mockImplementationOnce(async()=>{throw new Error('Simulated failure')})
  await f.tick(id)
  await f.deny(id,early)
  const body = f.plan(id,{targets:[general]}), {review} = body, {deliveries} = review
  assert.deepEqual(review,{state:'failed',manual:false,manualTime:null,dayChoice:null,highlighted:false,partnerId:null,
    deliveries:{[general]:{status:'failed',revision:0},[news]:{status:'sent',revision:0}},targetRevisions:{[general]:0}})
  for (const wrong of [{state:'queued'},{manual:true},{manualTime:at(1)},{dayChoice:'2026-01-02'},{highlighted:true},{partnerId:other},
    {deliveries:{[general]:deliveries[general]}},{deliveries:{...deliveries,[topic]:{status:'pending',revision:0}}},
    {deliveries:{...deliveries,[news]:{status:'pending',revision:0}}},{deliveries:{...deliveries,[news]:{status:'sent',revision:9}}},
    {targetRevisions:{}},{targetRevisions:{[general]:9}},{targetRevisions:{[general]:0,[topic]:0}}]) {
    await f.deny(id,{...body,review:{...review,...wrong}},'owner','4xx')
  }
  for (const malformed of [null,{},'reviewed']) await f.deny(id,{...body,review:malformed},'owner','4xx')
  await f.edit(id,body)
  await f.edit(other,{mode:'hold'})
  await f.tick(id)
  assert.equal(f.queue.post(id).state,'sent')
  assert.deepEqual(f.attempts(),[[id,general],[id,news],[id,general]])
})

test('a member review never reveals, reauthorizes or adds a hidden destination',async t=>{
  const f = await fixture(t), {general,news,topic} = f
  f.queue.changeAccess('member',[news])
  const mixed = await f.add([general,news]), id = await f.add([news])
  const body = f.plan(mixed,{},'member')
  assert.deepEqual(Object.keys(body.review.deliveries),[news])
  assert.ok(!JSON.stringify(await f.deny(mixed,body,'member','4xx')).includes(general))
  await f.deny(id,f.plan(id,{targets:[news,topic]},'member'),'member','4xx')
  const reviewed = f.plan(id,{},'member')
  await f.edit(id,{targets:[news,topic]})
  await f.deny(id,reviewed,'member','4xx')
  await f.edit(id,{targets:[news]})
  await f.edit(id,reviewed,'member')
  assert.deepEqual(f.routes(id),[[news,'pending','member']])
  f.queue.changeAccess('member',[])
  await f.deny(id,reviewed,'member','4xx')
})

test('requests without a review keep working under the existing safeguards',async t=>{
  const f = await fixture(t), {general,news} = f
  const id = await f.add([news])
  await f.edit(id,{mode:'hold'})
  await f.edit(id,{...custom(2),targets:[general,news]})
  assert.deepEqual(f.summary(id),['queued',1,at(2)])
  await f.deny(id,custom(-1),'owner',400)
  f.queue.changeAccess('member',[news])
  await f.deny(id,{mode:'auto',targets:[news]},'member',403)
})

test('a stale card cannot restore another editor’s selection or silently hold a post',async t=>{
  const f=await fixture(t), {general,news,topic}=f
  const id=await f.add([general,news])
  function toggle(targets) {
    return {targets,review:f.plan(id,{targets}).review}
  }
  const addTopic=toggle([general,news,topic])
  const hold={mode:'hold',review:f.plan(id,{targets:[]}).review}
  await f.edit(id,toggle([general]))
  await f.deny(id,addTopic)
  await f.deny(id,hold)
  const afterRemoval=toggle([general,topic])
  await f.reroute(topic)
  await f.deny(id,afterRemoval)
  await f.edit(id,toggle([general,topic]))
  assert.deepEqual(f.routes(id),[[general,'pending','owner'],[topic,'pending','owner']])
  await f.edit(id,{mode:'hold',review:f.plan(id,{targets:[]}).review})
  const drag=f.plan(id)
  await f.edit(id,toggle([news]))
  await f.deny(id,drag)
  assert.deepEqual(f.summary(id),['held',0,null])
  await f.edit(id,f.plan(id))
  assert.equal(f.queue.post(id).state,'queued')
})

test('a member toggle checks all currently visible routes and preserves private decisions',async t=>{
  const f=await fixture(t), {general,news,topic}=f
  f.queue.changeAccess('member',[news,topic])
  const id=await f.add([general,news])
  const targets=[news,topic]
  const addTopic={targets,review:f.plan(id,{targets},'member').review}
  f.queue.changeAccess('member',[news,topic,general])
  await f.deny(id,addTopic,'member')
  f.queue.changeAccess('member',[news,topic])
  await f.edit(id,addTopic,'member')
  assert.deepEqual(f.routes(id),[[general,'pending','owner'],[news,'pending','owner'],[topic,'pending','member']])
  const again=await f.deny(id,addTopic,'member')
  assert.ok(!JSON.stringify(again).includes(general))
  assert.equal(f.attempts().length,0)
})

test('single highlight removal refuses a stale review that would remove the last channel',async t=>{
  const f=await fixture(t), {general,news}=f
  f.queue.configureHighlights({mainBotId:general,previousMainBotId:null,revision:0},'owner')
  const id=await f.add([news])
  const main={mainBotId:general,mainRevision:0}
  const review=()=>f.plan(id,{targets:[]}).review
  await f.edit(id,{...main,highlighted:true,review:review()})
  const clear={...main,highlighted:false,review:review()}
  await f.edit(id,{targets:[general]})
  await f.deny(id,clear)
  assert.equal(f.queue.post(id).highlighted,true)
  assert.equal(f.queue.post(id).state,'queued')
  assert.deepEqual(f.routes(id),[[general,'pending','owner']])
})

test('a held draft can be scheduled after its old day choice lost its last channel',async t=>{
  const f=await fixture(t), {news}=f
  f.queue.settings({daily:{timeZone:'UTC',start:'09:00',end:'22:00'}})
  const id=await f.add([news])
  await f.edit(id,{day:'next'})
  await f.edit(id,{targets:[]})
  const fresh=f.plan(id,{targets:[news]})
  assert.equal(fresh.review.dayChoice,null)
  await f.edit(id,fresh)
  assert.equal(f.queue.post(id).state,'queued')
})

test('a removal review cannot delete a post after a copy was delivered or routing changed',async t=>{
  const f=await fixture(t)
  f.queue.channels.configure({timeZone:'UTC',previousTimeZone:f.queue.channels.zone(),
    limits:f.queue.bots().map(b=>({id:b.id,revision:b.revision,limit:b.id===f.general?1:null,previousLimit:null}))},'owner')
  const first=await f.add([f.general]),split=await f.add([f.general,f.news])
  const targets=[]
  const review=()=>({review:f.plan(split,{targets}).review})
  const before=review()
  await f.tick(first)
  await f.tick(split)
  const routes=f.routes(split)
  assert.ok(routes.some(([id,status])=>id===f.news && status==='sent'))
  await f.request('DELETE','posts/'+split,before,'owner',409)
  await f.deny(split,{targets,...before})
  assert.deepEqual(f.routes(split),routes)
  const partial=review()
  await f.edit(split,{targets:[f.general,f.topic]})
  await f.request('DELETE','posts/'+split,partial,'owner',409)
  await f.deny(split,{targets,...partial})
  await f.edit(split,{targets:[f.general]})
  await f.edit(split,{targets,...review()})
  assert.equal(f.queue.post(split).state,'sent')
  assert.deepEqual(f.routes(split),[[f.news,'sent','owner']])
  assert.deepEqual(f.attempts(),[[first,f.general],[split,f.news]])
  const plain=await f.add([f.news])
  await f.request('DELETE','posts/'+plain,{review:f.plan(plain,{targets}).review})
  assert.throws(()=>f.queue.post(plain),{status:404})
})
