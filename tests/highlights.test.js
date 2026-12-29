import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const settings = 'settings/highlights'
const configure = (mainBotId, previousMainBotId=null) => ({mainBotId,previousMainBotId,revision:mainBotId ? 0 : null})
const highlight = (mainBotId, highlighted=true) => ({highlighted,mainBotId,mainRevision:mainBotId ? 0 : null})
const ids = post => post.deliveries.map(d=>d.botId).sort()

// Run the request handler against in-memory roles, a fixed clock and an injected
// sender. No database files, server listener, login, extension key or live provider.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.UTC(2026,0,1,12)
  const send = t.mock.fn(async ()=>'123')
  const open = async () => {
    const app = await createApp(db,{
      key:Buffer.alloc(32), now:()=>now, send, botFetch:assert.fail,
      check:async ({target,threadId})=>({name:'Fixture',group:'Room '+target,threadId}),
    })
    const principal = id=>app.accounts.list().find(a=>a.id===id)
    t.mock.method(app.accounts,'session',principal)
    t.mock.method(app.accounts,'fromKey',principal)
    return app
  }
  let app = await open()
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Member',0,zeroblob(0),zeroblob(0))`)
  const general = await app.queue.connect({platform:'discord',target:'101',token:'fixture'})
  const news = await app.queue.connect({platform:'discord',target:'102',token:'fixture'})
  const topic = await app.queue.connect({platform:'telegram',target:'-201',threadId:42,token:'fixture'})
  async function request(method,path,body={},actor='owner',deny=false) {
    const headers = {'content-type':'application/json'}
    if (actor==='extension') headers.authorization='Bearer owner'
    else headers.cookie='relay='+actor
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers,url:'/api/'+path})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await app.server.listeners('request')[0](req,res)
    const detail = actor+' '+method+' '+path+' returned '+res.status+' '+JSON.stringify(res.data)
    if (deny) assert.ok(res.status>=400 && res.status<500,detail)
    else assert.equal(res.status,200,detail)
    return res.data
  }
  let seq=0
  const state = actor=>request('GET','state',{},actor)
  const post = id=>app.queue.list(app.queue.scope('owner')).find(p=>p.id===id)
    ?? app.queue.reader.history(app.queue.scope('owner')).posts.find(p=>p.id===id)
  const add = async (body={},actor)=>(await request('POST','posts',{url:'https://x.com/fixture/status/'+(++seq),...body},actor)).post.id
  const edit = (id,body,actor)=>request('PATCH','posts/'+id,body,actor)
  const setMain = (id,previous)=>request('PATCH',settings,configure(id,previous))
  const confirm = id=>({targets:ids(post(id)),scheduledAt:post(id).scheduledAt,
    revisions:Object.fromEntries(post(id).deliveries.map(d=>[d.botId,d.revision]))})
  return {db,general,news,topic,send,state,post,add,edit,setMain,confirm,request,
    deny:(method,path,body,actor)=>request(method,path,body,actor,true),
    get queue(){return app.queue},get inbox(){return app.inbox},
    reopen:async()=>{app=await open()},
    tick:async id=>{now=post(id).scheduledAt;await app.queue.tick()},
    advance:ms=>{now+=ms},
    attempts:()=>send.mock.calls.map(({arguments:[bot,p]})=>[p.id,bot.id]),
  }
}

test('main selection is opt-in, owner-only, revision checked, persistent and reversible',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  assert.equal((await f.state()).mainBotId,null)
  assert.deepEqual(ids(f.post(await f.add())),[general,news,topic].sort())
  for (const actor of ['anonymous','member','extension']) await f.deny('PATCH',settings,configure(general),actor)
  for (const input of [{},configure('missing'),{...configure(general),revision:99}]) await f.deny('PATCH',settings,input)
  await f.setMain(general)
  const id=await f.add(highlight(general))
  await f.deny('PATCH',settings,configure(news))
  await f.reopen()
  assert.equal((await f.state()).mainBotId,general)
  assert.equal(f.post(id).highlighted,true)
  assert.deepEqual(ids(f.post(id)),[general,news,topic].sort())
  await f.setMain(null,general)
  assert.equal((await f.state()).mainBotId,null)
  assert.deepEqual(ids(f.post(await f.add())),[general,news,topic].sort())
})

test('main changes review the exact affected work and ignore unrelated captures',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const review=async()=>({...configure(general),review:{previousRevision:null,
    affected:(await f.state()).mainImpact[general] ?? null}})
  const empty=await review()
  const one=await f.add({targets:[general]})
  const before=await review()
  await f.deny('PATCH',settings,empty)
  assert.equal(f.post(one).state,'queued')
  assert.equal((await f.state('member')).mainImpact,undefined)
  assert.equal((await f.request('GET','state?view=history')).mainImpact,undefined)
  // Same count and same channel, but the selection and hold consequence changed.
  await f.edit(one,{targets:[general,news]})
  await f.deny('PATCH',settings,before)
  assert.deepEqual(ids(f.post(one)),[general,news].sort())
  const newer=await review()
  await f.edit(one,{targets:[news]})
  const two=await f.add({targets:[general]})
  await f.deny('PATCH',settings,newer)
  assert.equal((await f.state()).mainBotId,null)
  assert.equal(f.post(two).state,'queued')
  const current=await review()
  await f.add({targets:[news]})
  await f.request('PATCH',settings,current)
  assert.equal(f.post(one).state,'queued')
  assert.equal(f.post(two).state,'held')
  assert.equal((await f.state()).mainBotId,general)
  assert.equal(f.send.mock.callCount(),0)
})

test('a stale main removal cannot open an edited channel to ordinary posts',async t=>{
  const f=await fixture(t)
  await f.setMain(f.general)
  const route=(await f.state()).bots.find(b=>b.id===f.general)
  const off={...configure(null,f.general),review:{previousRevision:route.revision,affected:null}}
  await f.request('PATCH','bots/'+f.general,{...route,target:'451'})
  await f.deny('PATCH',settings,off)
  assert.equal((await f.state()).mainBotId,f.general)
  await f.request('PATCH',settings,{...off,review:{previousRevision:route.revision+1,affected:null}})
  assert.equal((await f.state()).mainBotId,null)
})

test('the owner can see the original main destination names after a switch or removal',async t=>{
  const f=await fixture(t)
  await f.setMain(f.general)
  await f.setMain(f.news,f.general)
  await f.setMain(null,f.news)
  const changes=(await f.state()).activity.events.filter(e=>e.action==='highlights.updated')
  const general={platform:'discord',group:'Room 101'}, news={platform:'discord',group:'Room 102'}
  assert.deepEqual(changes.map(e=>[e.detail.previousMain,e.detail.main]),[[news,null],[general,news],[null,general]])
  assert.equal((await f.state('member')).activity,undefined)
})

test('a failed audit does not apply a main rule, remove selections or partially change limits',async t=>{
  const f=await fixture(t)
  const id=await f.add({targets:[f.general]})
  const before=await f.state()
  const failRecord=()=>{throw Error('test logging failure')}
  assert.throws(()=>f.queue.configureHighlights(configure(f.general),'owner',failRecord),/test logging failure/)
  assert.equal(f.post(id).state,'queued')
  assert.deepEqual(ids(f.post(id)),[f.general])
  assert.equal(f.queue.mainDestination(),undefined)
  assert.throws(()=>f.queue.channels.configure({previousTimeZone:before.limitTimeZone,timeZone:'UTC',
    limits:before.bots.map(b=>({id:b.id,revision:b.revision,previousLimit:null,limit:2}))},'owner',failRecord),
  /test logging failure/)
  const after=await f.state()
  assert.deepEqual(after.posts,before.posts)
  assert.deepEqual(after.bots,before.bots)
  assert.deepEqual(after.activity,before.activity)
  assert.equal(after.limitTimeZone,before.limitTimeZone)
})

test('upgrading a pre-highlight workspace preserves existing selections until an owner chooses a main destination',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const id=await f.add({targets:[general,news]})
  const before=f.post(id)
  // An existing view must acquire the new delivery guard during migration.
  f.db.exec(`DROP VIEW permitted_deliveries;
    ALTER TABLE settings DROP COLUMN mainBotId;
    ALTER TABLE posts DROP COLUMN highlighted;
    CREATE VIEW permitted_deliveries AS SELECT postId,botId FROM deliveries;`)
  await f.reopen()
  assert.equal((await f.state()).mainBotId,null)
  assert.deepEqual(f.post(id),before)
  await f.setMain(general)
  assert.deepEqual(ids(f.post(id)),[news])
  await f.request('DELETE','bots/'+general)
  assert.equal((await f.state()).mainBotId,null)
  assert.deepEqual(ids(f.post(id)),[news])
})

test('Telegram General and its parent cannot create an unrestricted alias for the main destination',async t=>{
  const f=await fixture(t)
  const forum={platform:'telegram',target:'-201',token:'fixture'}
  const general={...forum,threadId:1}
  const parent=await f.queue.connect(forum)
  const alias=await f.queue.connect(general)
  for (const id of [parent,alias]) await f.deny('PATCH',settings,configure(id))
  await f.request('DELETE','bots/'+alias)
  await f.setMain(parent)
  await f.deny('POST','bots',general)
  const sibling=f.queue.bots().find(b=>b.id===f.topic)
  await f.deny('PATCH','bots/'+f.topic,{...sibling,threadId:1})
  assert.deepEqual(ids(f.post(await f.add())),[f.general,f.news,f.topic].sort())
  await f.request('DELETE','bots/'+parent)
  const restored=await f.queue.connect(general)
  await f.setMain(restored)
  await f.deny('POST','bots',forum)
})

test('a changed route requires a new confirmation before granting main delivery',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.setMain(general)
  f.queue.changeAccess('member',[general,news])
  const id=await f.add({targets:[news]})
  const route=f.queue.bots().find(b=>b.id===general)
  await f.request('PATCH','bots/'+general,{...route,target:'103'})
  await f.deny('PATCH','posts/'+id,highlight(general),'member')
  assert.deepEqual(ids(f.post(id)),[news])
  const revised=(await f.state('member')).bots.find(b=>b.id===general)
  assert.equal(revised.revision,route.revision+1)
  await f.edit(id,{...highlight(general),mainRevision:revised.revision},'member')
  assert.deepEqual(ids(f.post(id)),[general,news].sort())
})

test('portal, extension and Telegram inbox captures omit the main route unless deliberately highlighted in the portal',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.setMain(general)
  const portal=await f.add()
  const extension=await f.add({},'extension')
  const url='https://x.com/fixture/status/999'
  f.inbox.handle({message:{chat:{type:'private',id:33},from:{id:33,is_bot:false},text:url,message_id:1}},
    {accountId:'owner',telegramUserId:'33',mode:'auto'})
  const inbox=(await f.state()).posts.find(p=>p.url===url)
  assert.ok(inbox)
  for (const id of [portal,extension,inbox.id]) {
    assert.equal(f.post(id).highlighted,false)
    assert.deepEqual(ids(f.post(id)),[news,topic].sort())
  }
  const capture={url:'https://x.com/fixture/status/1000'}
  await f.deny('POST','posts',{...capture,...highlight(general)},'extension')
  await f.deny('POST','posts',{...capture,targets:[general]})
  await f.deny('POST','posts',{...capture,targets:[general]},'extension')
  await f.deny('PATCH','posts/'+extension,highlight(general),'extension')
  await f.deny('PATCH','posts/'+portal,{targets:[news,general]})
  assert.deepEqual(ids(f.post(portal)),[news,topic].sort())
  const explicit=await f.add({...highlight(general),targets:[general]})
  assert.deepEqual(ids(f.post(explicit)),[general])
  assert.deepEqual(f.attempts(),[])
})

test('marking and unmarking preserve other choices and never release a hold',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.setMain(general)
  const id=await f.add({targets:[news],hold:true})
  const path='posts/'+id
  for (const body of [highlight(general,'true'),highlight(news),{...highlight(general),mainRevision:99}]) {
    await f.deny('PATCH',path,body)
  }
  assert.deepEqual(ids(f.post(id)),[news])
  await f.edit(id,highlight(general))
  assert.equal(f.post(id).highlighted,true)
  assert.deepEqual(ids(f.post(id)),[general,news].sort())
  assert.equal(f.post(id).state,'held')
  await f.edit(id,highlight(general,false))
  assert.equal(f.post(id).highlighted,false)
  assert.deepEqual(ids(f.post(id)),[news])
  assert.equal(f.post(id).state,'held')
  const only=await f.add({...highlight(general),targets:[general]})
  await f.edit(only,highlight(general,false))
  assert.equal(f.post(only).state,'held')
  assert.deepEqual(ids(f.post(only)),[])
})

test('members need main access and control of the whole post, and revocation preserves unrelated authorizations',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.setMain(general)
  f.queue.changeAccess('member',[news])
  const id=await f.add({targets:[news]})
  const hidden=await f.state('member')
  assert.equal(hidden.mainBotId,null)
  assert.equal(hidden.canHighlight,false)
  assert.ok(!JSON.stringify(hidden).includes(general))
  await f.deny('PATCH','posts/'+id,highlight(general),'member')
  await f.deny('POST','posts',{url:'https://x.com/fixture/status/500',...highlight(general)},'member')
  f.queue.changeAccess('member',[general,news])
  assert.equal((await f.state('member')).canHighlight,true)
  const mixed=await f.add({targets:[news,topic]})
  await f.deny('PATCH','posts/'+mixed,highlight(general),'member')
  await f.edit(id,highlight(general),'member')
  assert.deepEqual(ids(f.post(id)),[general,news].sort())
  f.queue.changeAccess('member',[])
  assert.deepEqual(ids(f.post(id)),[news])
  f.queue.changeAccess('member',[general])
  const draft=f.post(await f.add({},'member'))
  assert.equal(draft.state,'held')
  assert.deepEqual(ids(draft),[])
})

test('setting a main destination cleans pending and failed copies without changing sent receipts or redirecting existing highlights',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  const sent=await f.add({targets:[general]})
  await f.tick(sent)
  const failed=await f.add({targets:[general,news]})
  f.send.mock.mockImplementation(async bot=>{
    if (bot.id===general) throw new Error('Simulated failure')
    return '123'
  })
  await f.tick(failed)
  assert.equal(f.post(failed).state,'failed')
  const only=await f.add({targets:[general]})
  const mixed=await f.add({targets:[general,news]})
  await f.setMain(general)
  assert.equal(f.post(sent).state,'sent')
  assert.deepEqual(ids(f.post(sent)),[general])
  assert.equal(f.post(failed).state,'sent')
  assert.deepEqual(ids(f.post(failed)),[news])
  assert.equal(f.post(only).state,'held')
  assert.deepEqual(ids(f.post(only)),[])
  assert.deepEqual(ids(f.post(mixed)),[news])
  const marked=await f.add({...highlight(general),targets:[general]})
  await f.setMain(topic,general)
  assert.ok(!ids(f.post(marked)).includes(topic))
  assert.deepEqual(ids(f.post(mixed)),[news])
  await f.deny('PATCH','posts/'+mixed,highlight(general))
})

test('paired automatic deliveries evaluate the highlight rule per post, including history',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.setMain(general)
  const a=await f.add({targets:[news]})
  const b=await f.add({...highlight(general),targets:[general]})
  const snapshot=id=>{
    const post=f.post(id)
    return {id,state:post.state,manual:post.manual,scheduledAt:post.scheduledAt,dayChoice:null,
      revisions:Object.fromEntries(post.deliveries.map(d=>[d.botId,d.revision]))}
  }
  await f.request('POST','posts/pair',{first:snapshot(a),second:snapshot(b)})
  await f.tick(a)
  assert.deepEqual(f.attempts(),[[a,news],[b,general]])
  assert.equal(f.post(a).highlighted,false)
  assert.equal(f.post(b).highlighted,true)
  await f.deny('PATCH','posts/'+b,highlight(general,false))
})

test('Send now rejects stale confirmations and settings cannot change during dispatch',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const id=await f.add({targets:[general,news]})
  const stale=f.confirm(id)
  await f.setMain(general)
  f.advance(11000)
  const path='posts/'+id+'/send-now'
  await f.deny('POST',path,stale)
  assert.deepEqual(f.attempts(),[])
  await f.edit(id,highlight(general))
  const deferred=Promise.withResolvers()
  f.send.mock.mockImplementation(()=>deferred.promise)
  const sending=f.request('POST',path,f.confirm(id))
  try {
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.attempts().length,1)
    await f.deny('PATCH',settings,configure(news,general))
    await f.deny('PATCH','posts/'+id,highlight(general,false))
  } finally {
    deferred.resolve('123')
    await sending
  }
  assert.deepEqual(f.attempts().map(([,bot])=>bot).sort(),[general,news].sort())
})

test('a retry cannot add the main route to an ordinary post',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.setMain(general)
  const id=await f.add({targets:[news]})
  f.send.mock.mockImplementationOnce(async()=>{throw new Error('Simulated failure')})
  await f.tick(id)
  assert.equal(f.post(id).state,'failed')
  await f.deny('PATCH','posts/'+id,{mode:'auto',targets:[news,general]})
  await f.edit(id,{mode:'auto',targets:[news]})
  await f.tick(id)
  assert.equal(f.post(id).state,'sent')
  assert.deepEqual(f.attempts(),[[id,news],[id,news]])
})

test('stale persisted delivery rows cannot bypass the highlight check in the sender',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.setMain(general)
  const id=await f.add({targets:[news]})
  // Simulate an older writer adding a leg after configuration.
  f.db.prepare("INSERT INTO deliveries(postId,botId,status,authorizedBy) VALUES(?,?,'pending','owner')").run(id,general)
  f.advance(11000)
  await f.deny('POST','posts/'+id+'/send-now',f.confirm(id))
  await f.tick(id)
  assert.deepEqual(f.attempts(),[[id,news]])
})

test('removing a member-visible highlight never reflows private daily slots',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.setMain(general)
  f.queue.settings({daily:{start:'09:00',end:'22:00',timeZone:'UTC'}})
  f.queue.changeAccess('member',[general])
  const shared=await f.add({...highlight(general),targets:[general]})
  const privatePosts=[await f.add({targets:[news]}),await f.add({targets:[news]})]
  const times=()=>privatePosts.map(id=>f.post(id).scheduledAt)
  const before=times()
  await f.edit(shared,highlight(general,false),'member')
  assert.equal(f.post(shared).state,'held')
  assert.deepEqual(times(),before)
})

test('highlights without a main stay local to Relay and never gain routes retroactively',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const id=await f.add({targets:[news]})
  const mark={highlighted:true,mainBotId:null,mainRevision:null}
  await f.edit(id,mark)
  assert.deepEqual(ids(f.post(id)),[news])
  assert.equal(f.post(id).highlighted,true)
  await f.setMain(general)
  assert.deepEqual(ids(f.post(id)),[news])
  await f.edit(id,{targets:[general,news]})
  await f.edit(id,{targets:[news]})
  assert.equal(f.post(id).highlighted,true)
  await f.edit(id,highlight(general,false))
  assert.deepEqual(ids(f.post(id)),[news])
})
