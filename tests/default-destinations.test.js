import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const settings = 'settings/default-destinations'
// Account routes accept only hexadecimal IDs.
const owner = '0a'
const member = '0b'
const key = id => 'key:'+id

// In-memory workspace and fake principals, using the real request handler.
// Nothing listens, signs in, reads a credential or reaches a provider.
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
  db.prepare(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES(?,'Owner',1,zeroblob(0),zeroblob(0)),(?,'Member',0,zeroblob(0),zeroblob(0))`).run(owner,member)
  // Without an expected status, any client error counts as a refusal.
  async function request(method,path,body={},actor=owner,expected=200) {
    const headers = {'content-type':'application/json'}
    if (actor.startsWith('key:')) headers.authorization='Bearer '+actor.slice(4)
    else headers.cookie='relay='+actor
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers,url:'/api/'+path})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await app.server.listeners('request')[0](req,res)
    const detail = actor+' '+method+' '+path+' '+JSON.stringify(body)+' returned '+res.status+' '+JSON.stringify(res.data)
    if (expected==='refused') assert.ok(res.status>=400 && res.status<500,detail)
    else assert.equal(res.status,expected,detail)
    return res.data
  }
  const connect = async (target,platform='discord',threadId) =>
    (await request('POST','bots',{platform,target,threadId,token:'fixture'})).botId
  const general = await connect('101')
  const news = await connect('102')
  const topic = await connect('-201','telegram',42)
  const state = actor=>request('GET','state',{},actor)
  const snapshot = async actor=>{
    const {captureDefaults,defaultRevisions} = await state(actor)
    return {previous:captureDefaults,revisions:defaultRevisions}
  }
  let seq = 0
  const nextUrl = ()=>'https://x.com/fixture/status/'+(++seq)
  const routes = id=>db.prepare('SELECT botId FROM deliveries WHERE postId=?').all(id).map(d=>d.botId).sort()
  const revision = id=>app.queue.bots().find(b=>b.id===id)?.revision ?? null
  return {db,send,general,news,topic,connect,state,snapshot,request,
    save:async (targets,actor)=>assert.deepEqual(
      await request('PATCH',settings,{targets,...await snapshot(actor)},actor),{}),
    access:botIds=>request('PATCH','users/'+member+'/access',{botIds}),
    add:async (body={},actor)=>(await request('POST','posts',{url:nextUrl(),...body},actor)).post.id,
    setMain:async id=>request('PATCH','settings/highlights',
      {mainBotId:id,previousMainBotId:(await state()).mainBotId,revision:revision(id)}),
    mark:(mainBotId,highlighted=true)=>({highlighted,mainBotId,mainRevision:revision(mainBotId)}),
    telegram(mode) {
      const url = nextUrl()
      app.inbox.handle({message:{chat:{type:'private',id:33},from:{id:33,is_bot:false},text:url,message_id:1}},
        {accountId:owner,telegramUserId:'33',mode})
      return db.prepare('SELECT id FROM posts WHERE url=?').get(url)?.id
    },
    defaults:async (expected,actor)=>{
      const {captureDefaults} = await state(actor)
      assert.deepEqual(captureDefaults && [...captureDefaults].sort(),expected && [...expected].sort())
    },
    captured(id,targets,status=targets.length ? 'queued' : 'held') {
      assert.deepEqual(routes(id),[...targets].sort())
      assert.equal(app.queue.post(id).state,status)
    },
    get queue(){return app.queue},
    reopen:async()=>{app=await open()},
    tick:async id=>{now=app.queue.post(id).scheduledAt;await app.queue.tick()},
  }
}

test('existing defaults follow every eligible destination until the user opts in, and can be restored',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.defaults(null)
  assert.deepEqual((await f.state()).defaultRevisions,{[general]:0,[news]:0,[topic]:0})
  f.captured(await f.add(),[general,news,topic])
  const extra=await f.connect('103')
  f.captured(await f.add(),[general,news,topic,extra])
  await f.save([news])
  const later=await f.connect('104')
  await f.defaults([news])
  assert.equal((await f.state()).defaultRevisions[later],0)
  f.captured(await f.add(),[news])
  await f.save(null)
  await f.defaults(null)
  f.captured(await f.add(),[general,news,topic,extra,later])
})

test('defaults belong to one login; members, keys and signed-out requests cannot cross that boundary',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.access([general,news])
  const view=await f.state(member)
  assert.equal(view.captureDefaults,null)
  assert.deepEqual(view.defaultRevisions,{[general]:0,[news]:0})
  assert.ok(!JSON.stringify(view).includes(topic))
  await f.save([topic])
  await f.save([news],member)
  await f.defaults([topic])
  await f.defaults([news],member)
  assert.ok(!JSON.stringify(await f.state(member)).includes(topic))
  const change={targets:null,...await f.snapshot(member)}
  await f.request('PATCH',settings,change,key(member),403)
  await f.request('PATCH',settings,{targets:null,...await f.snapshot()},key(owner),403)
  await f.request('PATCH',settings,change,'anonymous',401)
  for (const target of [{userId:owner},{memberId:owner}]) {
    await f.request('PATCH',settings,{...change,...target},member,'refused')
  }
  await f.defaults([topic])
  await f.defaults([news],member)
  f.captured(await f.add(),[topic])
  f.captured(await f.add({},member),[news])
  f.captured(await f.add({},key(member)),[news])
  // Removing a login must not be blocked by its saved choices.
  await f.request('DELETE','users/'+member)
  await f.defaults([topic])
})

test('changes require an exact, current and accessible selection',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.setMain(general)
  await f.access([general,news])
  const own=await f.snapshot(member)
  assert.deepEqual(own,{previous:null,revisions:{[news]:0}})
  const valid={targets:[news],...own}
  const invalid=[
    {},{targets:[news]},{...valid,targets:undefined},{...valid,previous:undefined},{...valid,revisions:undefined},
    {...valid,extra:true},
    {...valid,targets:news},{...valid,targets:{}},{...valid,targets:false},{...valid,targets:[1]},{...valid,targets:[null]},
    {...valid,targets:[news,news]},
    {...valid,targets:['missing']},{...valid,targets:['missing'],revisions:{[news]:0,missing:0}},
    {...valid,targets:[topic]},{...valid,targets:[topic],revisions:{[news]:0,[topic]:0}},
    {...valid,targets:[general]},{...valid,targets:[general],revisions:{[news]:0,[general]:0}},
    {...valid,previous:[]},{...valid,previous:[news]},{...valid,previous:'null'},
    {...valid,revisions:null},{...valid,revisions:[]},{...valid,revisions:{}},
    {...valid,revisions:{[news]:1}},{...valid,revisions:{[news]:'0'}},{...valid,revisions:{[news]:0,[topic]:0}},
  ]
  for (const body of invalid) await f.request('PATCH',settings,body,member,'refused')
  await f.defaults(null,member)
  assert.deepEqual(await f.request('PATCH',settings,valid,member),{})
  // A second tab still holds the original selection.
  await f.request('PATCH',settings,{...valid,targets:[]},member,409)
  await f.defaults([news],member)
})

test('a changed route, new connection or new main destination makes an open form stale',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const route=f.queue.bots().find(b=>b.id===news)
  const changes=[
    ()=>f.request('PATCH','bots/'+news,{...route,target:'112'}),
    ()=>f.connect('113'),
    ()=>f.setMain(general),
  ]
  for (const change of changes) {
    const before=await f.snapshot()
    await change()
    await f.request('PATCH',settings,{targets:[news],...before},owner,409)
    await f.defaults(null)
  }
  await f.save([news])
  f.captured(await f.add(),[news])
})

test('X, portal and Telegram captures use the defaults while explicit selections stay exact',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.save([news])
  for (const actor of [owner,key(owner)]) {
    f.captured(await f.add({},actor),[news])
    f.captured(await f.add({hold:true},actor),[news],'held')
    f.captured(await f.add({targets:[general,topic]},actor),[general,topic])
    f.captured(await f.add({targets:[]},actor),[])
  }
  f.captured(f.telegram('auto'),[news])
  f.captured(f.telegram('hold'),[news],'held')
  await f.save([])
  await f.defaults([])
  for (const actor of [owner,key(owner)]) {
    f.captured(await f.add({},actor),[])
    f.captured(await f.add({targets:[topic]},actor),[topic])
  }
  f.captured(f.telegram('auto'),[])
  assert.equal(f.send.mock.callCount(),0)
})

test('portal highlights add the main destination to the defaults and unmarking removes only that copy',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.setMain(general)
  await f.save([news])
  f.captured(await f.add(f.mark(general)),[general,news])
  f.captured(await f.add({...f.mark(general),targets:[topic]}),[topic])
  f.captured(await f.add({...f.mark(general),targets:[general]}),[general])
  const id=await f.add()
  await f.request('PATCH','posts/'+id,f.mark(general))
  f.captured(id,[general,news])
  await f.request('PATCH','posts/'+id,f.mark(general,false))
  f.captured(id,[news])
  await f.save([])
  const only=await f.add(f.mark(general))
  f.captured(only,[general])
  await f.request('PATCH','posts/'+only,f.mark(general,false))
  f.captured(only,[])
  await f.defaults([])
})

test('adding a post verifies the selected channels have not moved since the form opened',async t=>{
  const f=await fixture(t), {news,general}=f
  const original=(await f.state()).bots.find(b=>b.id===news)
  const body={url:'https://example.invalid/story',targets:[news],targetRevisions:{[news]:original.revision}}
  await f.request('PATCH','bots/'+news,{...original,target:'112'})
  for (const targetRevisions of [body.targetRevisions,null,[],{}, {[news]:1,[general]:0}]) {
    await f.request('POST','posts',{...body,targetRevisions},owner,409)
    assert.equal((await f.state()).posts.length,0)
  }
  await f.access([general])
  await f.request('POST','posts',body,member,403)
  const id=await f.add({targets:[news],targetRevisions:{[news]:1}})
  f.captured(id,[news])
})

test('a stale access window cannot restore a revoked channel or grant a changed connection',async t=>{
  const f=await fixture(t), {news,general,topic}=f
  const path='users/'+member+'/access'
  await f.access([news,general])
  await f.save([news],member)
  const body={botIds:[news,general,topic],previousBotIds:[general,news],targetRevisions:{[general]:0,[news]:0,[topic]:0}}
  await f.access([general])
  await f.request('PATCH',path,body,owner,409)
  await f.defaults([],member)
  assert.deepEqual((await f.state(member)).bots.map(b=>b.id),[general])
  for (const previousBotIds of [null,{},[news],[general,general]]) {
    await f.request('PATCH',path,{...body,previousBotIds},owner,409)
  }
  await f.request('PATCH',path,{...body,previousBotIds:[general]},member,403)
  const route=(await f.state()).bots.find(b=>b.id===news)
  await f.request('PATCH','bots/'+news,{...route,target:'112'})
  await f.request('PATCH',path,{...body,previousBotIds:[general]},owner,409)
  assert.deepEqual((await f.state(member)).bots.map(b=>b.id),[general])
  await f.request('PATCH',path,{...body,previousBotIds:[general],targetRevisions:{...body.targetRevisions,[news]:1}})
  assert.deepEqual((await f.state(member)).bots.map(b=>b.id).sort(),[general,news,topic].sort())
  await f.defaults([],member)
})

test('lost grants and disconnections permanently remove custom choices without returning to automatic mode',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.access([general,news])
  await f.access([news])
  await f.access([general,news])
  await f.defaults(null,member)
  f.captured(await f.add({},member),[general,news])
  await f.save([general,news],member)
  await f.access([news,topic])
  await f.defaults([news],member)
  await f.access([topic])
  await f.defaults([],member)
  await f.access([general,news,topic])
  await f.defaults([],member)
  f.captured(await f.add({},member),[])
  await f.save([news,topic],member)
  await f.save([news])
  await f.request('DELETE','bots/'+news)
  await f.defaults([topic],member)
  await f.defaults([])
  const replacement=await f.connect('102')
  await f.access([general,topic,replacement])
  await f.defaults([topic],member)
  await f.defaults([])
  f.captured(await f.add(),[])
})

test('a choice that becomes the main destination is not restored when the main is moved or cleared',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.access([general,news,topic])
  await f.save([general,news])
  await f.setMain(general)
  await f.defaults([news])
  assert.deepEqual((await f.state()).defaultRevisions,{[news]:0,[topic]:0})
  // Automatic mode only skips the main while it is designated.
  await f.defaults(null,member)
  f.captured(await f.add({},member),[news,topic])
  await f.setMain(news)
  await f.defaults([])
  await f.setMain(null)
  await f.defaults([])
  assert.deepEqual((await f.state()).defaultRevisions,{[general]:0,[news]:0,[topic]:0})
  f.captured(await f.add(),[])
  f.captured(await f.add({},member),[general,news,topic])
})

test('preferences survive a restart and never alter existing posts, grants or team settings',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.access([general,news])
  const sent=await f.add()
  await f.tick(sent)
  assert.equal(f.queue.post(sent).state,'sent')
  await f.add()
  await f.add({targets:[general]})
  await f.add({hold:true})
  await f.add({},member)
  const work=()=>({
    ...Object.fromEntries(['posts','deliveries','member_destinations'].map(table=>
      [table,f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()])),
    config:f.queue.config(),bots:f.queue.bots(),main:f.queue.mainDestination(),
  })
  const before=work()
  for (const targets of [[topic],null,[]]) {
    await f.save(targets)
    assert.deepEqual(work(),before)
  }
  await f.save([news],member)
  await f.reopen()
  assert.deepEqual(work(),before)
  await f.defaults([])
  await f.defaults([news],member)
  f.captured(await f.add(),[])
  f.captured(await f.add({},member),[news])
  await f.save(null)
  await f.reopen()
  await f.defaults(null)
  assert.equal(f.send.mock.callCount(),3)
})
