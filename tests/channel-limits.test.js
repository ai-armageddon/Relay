import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const settings = 'settings/channel-limits'
const minute = 60_000
const hour = 60 * minute
const zone = 'America/Los_Angeles'
const star = id => ({highlighted:true,mainBotId:id,mainRevision:0,targets:[id]})

// The real request handler over an in-memory workspace, with a fixed clock, fake
// principals and stubbed sends. The only provider call allowed is a fake deletion.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.UTC(2026,0,1,12)
  const send = t.mock.fn(async ()=>'123')
  const botFetch = async (_url,{method})=>method==='DELETE' ? new Response(null,{status:204}) : assert.fail()
  const open = async ()=>{
    const app = await createApp(db,{key:Buffer.alloc(32),now:()=>now,send,botFetch,
      check:async ({target,threadId})=>({name:'Fixture',group:'Room '+target,threadId})})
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
  async function call(method,path,body={},actor='owner') {
    const headers = {'content-type':'application/json'}
    if (actor==='extension') headers.authorization='Bearer owner'
    else headers.cookie='relay='+actor
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers,url:'/api/'+path})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await app.server.listeners('request')[0](req,res)
    assert.notEqual(res.status,500,method+' '+path)
    return res
  }
  async function request(...args) {
    const {status,data} = await call(...args)
    assert.equal(status,200,args[0]+' '+args[1]+': '+JSON.stringify(data))
    return data
  }
  async function deny(...args) {
    const {status} = await call(...args)
    assert.ok(status>=400 && status<500,JSON.stringify(args)+' returned '+status)
  }
  let seq = 0
  const state = actor=>request('GET','state',{},actor)
  const post = id=>app.queue.list(app.queue.scope('owner')).find(p=>p.id===id)
    ?? app.queue.reader.history(app.queue.scope('owner')).posts.find(p=>p.id===id)
  // A complete, current form: every connected destination, including unchanged ones.
  const form = async (changes={},timeZone)=>{
    const {limitTimeZone,bots} = await state()
    return {timeZone:timeZone ?? limitTimeZone,previousTimeZone:limitTimeZone,
      limits:bots.map(({id,revision,dailyLimit})=>({id,revision,
        limit:Object.hasOwn(changes,id) ? changes[id] : dailyLimit,previousLimit:dailyLimit}))}
  }
  const column = async key=>Object.fromEntries((await state()).bots.map(b=>[b.id,b[key]]))
  return {db,general,news,topic,send,state,post,form,request,deny,
    limits:()=>column('dailyLimit'), sentToday:()=>column('sentToday'),
    save:async (...args)=>assert.deepEqual(await request('PATCH',settings,await form(...args)),{}),
    add:async body=>(await request('POST','posts',{url:'https://x.com/fixture/status/'+(++seq),...body})).post.id,
    // Overflow may be refused, held or deferred. Callers check what reached the provider.
    sendNow:async id=>{
      now += 11_000
      const {scheduledAt,deliveries} = post(id)
      const pending = deliveries.filter(d=>d.status==='pending')
      return call('POST','posts/'+id+'/send-now',{scheduledAt,targets:pending.map(d=>d.botId),
        revisions:Object.fromEntries(pending.map(d=>[d.botId,d.revision]))})
    },
    work:async minutes=>{for (let i=0;i<minutes;i++) {now += minute;await app.queue.tick()}},
    at:time=>{now=time},
    grant:botIds=>app.queue.changeAccess('member',botIds),
    reopen:async ()=>{app=await open()},
    attempts:botId=>send.mock.calls.map(c=>c.arguments).filter(([bot])=>bot.id===botId).map(([,p])=>p.id),
  }
}

test('limits start blank, belong to the owner and persist per destination',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  const {limitTimeZone}=await f.state()
  assert.equal(typeof limitTimeZone,'string')
  assert.doesNotThrow(()=>new Intl.DateTimeFormat('en',{timeZone:limitTimeZone}))
  assert.deepEqual(await f.limits(),{[general]:null,[news]:null,[topic]:null})
  assert.deepEqual(await f.sentToday(),{[general]:0,[news]:0,[topic]:0})
  f.grant([general])
  const input=await f.form({[general]:3})
  for (const actor of ['anonymous','member','extension']) await f.deny('PATCH',settings,input,actor)
  await f.deny('GET','state',{},'extension')
  assert.doesNotMatch(JSON.stringify(await f.state('member')),/limitTimeZone|dailyLimit|sentToday/)
  assert.deepEqual(await f.limits(),{[general]:null,[news]:null,[topic]:null})
  await f.save({[general]:1,[news]:1440},zone)
  await f.reopen()
  assert.deepEqual(await f.limits(),{[general]:1,[news]:1440,[topic]:null})
  assert.equal((await f.state()).limitTimeZone,zone)
  await f.save({[general]:null})
  assert.deepEqual(await f.limits(),{[general]:null,[news]:1440,[topic]:null})
})

test('activity saves only changed channel labels and limits, visible to the owner',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.save({[general]:2,[news]:12},'UTC')
  await f.save({[general]:null},zone)
  const view=await f.state()
  const changes=view.activity.events.filter(e=>e.action==='channel-limits.updated')
  assert.equal(changes.length,2)
  assert.deepEqual(changes[0].detail,{timeZone:zone,previousTimeZone:'UTC',changes:[
    {id:general,platform:'discord',group:'Room 101',previousLimit:2,limit:null}
  ]})
  assert.deepEqual(changes[1].detail.changes.map(r=>[r.id,r.previousLimit,r.limit]),[[general,null,2],[news,null,12]])
  await f.request('PATCH','bots/'+general,{...view.bots.find(b=>b.id===general),target:'801'})
  const activity=(await f.state()).activity.events.find(e=>e.id===changes[0].id)
  assert.deepEqual(activity,changes[0])
  f.grant([general,news])
  assert.equal((await f.state('member')).activity,undefined)
  await f.deny('GET','activity',{},'member')
})

test('incomplete, duplicate, forged, invalid and stale forms change nothing',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const old=await f.form({[general]:5},zone)
  await f.save({[general]:2},zone)
  const good=await f.form({[general]:4,[news]:4})
  const [first,...rest]=good.limits
  const before=await f.state()
  const change=fields=>({...good,limits:[{...first,...fields},...rest]})
  const {limit:_limit,...blank}=first
  for (const body of [{},old,
    ...[null,{},[],[null,...rest],rest,[...good.limits,first],[first,first,...rest.slice(1)],[blank,...rest],
      [...good.limits,{...first,id:'missing'}]].map(limits=>({...good,limits})),
    ...[0,-1,1441,1.5,'3',true].map(limit=>change({limit})),
    ...['missing',null].map(id=>change({id})),
    change({revision:first.revision+1}),change({previousLimit:null}),change({previousLimit:3}),
    ...['Not/A_Zone','',null,5].map(timeZone=>({...good,timeZone})),
    {...good,previousTimeZone:'Asia/Tokyo'},{...good,previousTimeZone:undefined}]) {
    await f.deny('PATCH',settings,body)
  }
  // One invalid row must not leave the valid rows before it applied.
  await f.deny('PATCH',settings,{...good,limits:good.limits.map((row,i)=>i===good.limits.length-1 ? {...row,limit:0} : row)})
  const after=await f.state()
  assert.deepEqual(after.bots,before.bots)
  assert.equal(after.limitTimeZone,before.limitTimeZone)
  // Editing a route invalidates an already open form.
  await f.request('PATCH','bots/'+news,{...before.bots.find(b=>b.id===news),target:'103'})
  await f.deny('PATCH',settings,good)
  await f.save({[general]:4})
  assert.equal((await f.limits())[general],4)
})

test('the daily schedule controls the zone only while it is enabled',async t=>{
  const f=await fixture(t)
  const {general}=f
  await f.save({},'Asia/Tokyo')
  await f.request('PATCH','settings',{daily:{start:'09:00',end:'22:00',timeZone:zone}})
  assert.equal((await f.state()).limitTimeZone,zone)
  await f.deny('PATCH',settings,await f.form({[general]:2},'Asia/Tokyo'))
  assert.equal((await f.limits())[general],null)
  await f.save({[general]:2})
  await f.request('PATCH','settings',{daily:null})
  await f.save({},'Europe/Paris')
  assert.equal((await f.state()).limitTimeZone,'Europe/Paris')
  assert.equal((await f.limits())[general],2)
})

test('Send now respects independent Discord limits, including after a restart',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.save({[general]:1,[news]:2},'UTC')
  const posts=[]
  for (const targets of [[general],[general],[news],[news],[news],[general,news,topic]]) posts.push(await f.add({targets}))
  const [a,b,c,d,e,mixed]=posts
  await f.sendNow(a)
  await f.reopen()
  for (const id of [b,c,d,e,mixed]) await f.sendNow(id)
  assert.deepEqual(f.attempts(general),[a])
  assert.deepEqual(f.attempts(news),[c,d])
  const sent=await f.sentToday()
  assert.deepEqual([sent[general],sent[news]],[1,2])
  const free=await f.add({targets:[topic]})
  assert.equal((await f.sendNow(free)).status,200)
  assert.ok(f.attempts(topic).includes(free))
})

for (const daily of [null,{start:'09:00',end:'22:00',timeZone:'UTC'}]) {
  test('the worker caps starred posts on main without capping other channels, '+(daily ? 'daily' : 'buffer')+' mode',async t=>{
    const f=await fixture(t)
    const {general,news,topic}=f
    await f.request('PATCH','settings',{daily})
    await f.request('PATCH','settings/highlights',{mainBotId:general,previousMainBotId:null,revision:0})
    await f.save({[general]:1,[news]:2},'UTC')
    const starred=[await f.add(star(general)),await f.add(star(general))]
    const ordinary=[await f.add(),await f.add()]
    const check=()=>{
      assert.equal(f.attempts(general).length,1)
      assert.ok(starred.includes(f.attempts(general)[0]),'only a starred post may reach main')
      for (const id of [news,topic]) assert.deepEqual(f.attempts(id).sort(),[...ordinary].sort())
    }
    await f.work(daily ? 610 : 60)
    check()
    await f.reopen()
    await f.work(30)
    for (const id of starred) if (!f.attempts(general).includes(id)) await f.sendNow(id)
    check()
    // Spare capacity on main never makes an ordinary post eligible.
    await f.save({[general]:5,[news]:null})
    const plain=await f.add()
    await f.deny('PATCH','posts/'+plain,{targets:[general]})
    await f.sendNow(plain)
    assert.deepEqual([general,news].map(id=>f.attempts(id).includes(plain)),[false,true])
  })
}

test('a pair cannot carry a second copy past the limit',async t=>{
  const f=await fixture(t)
  const {general}=f
  await f.save({[general]:1},'UTC')
  const pair=[await f.add({targets:[general]}),await f.add({targets:[general]})]
  f.db.prepare('INSERT INTO post_pairs(firstId,secondId) VALUES(?,?)').run(...pair)
  await f.work(60)
  assert.ok(f.attempts(general).length<=1)
})

test('only confirmed copies count, per destination, and deletion does not restore allowance',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.save({[general]:1,[news]:1},'UTC')
  const id=await f.add({targets:[general,news]})
  f.send.mock.mockImplementation(async bot=>{
    if (bot.id===news) throw new Error('Simulated failure')
    return '123'
  })
  await f.sendNow(id)
  assert.deepEqual(await f.sentToday(),{[general]:1,[news]:0,[topic]:0})
  f.send.mock.mockImplementation(async ()=>'123')
  // The failed attempt used no allowance, and the confirmed copy is not repeated.
  await f.request('PATCH','posts/'+id,{mode:'auto'})
  assert.equal((await f.sendNow(id)).status,200)
  assert.deepEqual(f.attempts(general),[id])
  assert.deepEqual(f.attempts(news),[id,id])
  await f.request('DELETE','history/'+id+'/deliveries/'+general,{confirm:true})
  await f.reopen()
  assert.deepEqual(await f.sentToday(),{[general]:1,[news]:1,[topic]:0})
  await f.sendNow(await f.add({targets:[general]}))
  await f.work(60)
  assert.deepEqual(f.attempts(general),[id])
})

test('reconnecting a Discord channel keeps confirmed usage but never restores old grants, defaults or limits',async t=>{
  const f=await fixture(t)
  const {general}=f
  f.grant([general])
  const prior=await f.state()
  await f.request('PATCH','settings/default-destinations',{targets:[general],previous:null,revisions:prior.defaultRevisions})
  await f.save({[general]:1},'UTC')
  assert.equal((await f.sendNow(await f.add({targets:[general]}))).status,200)
  assert.equal((await f.sentToday())[general],1)
  await f.request('DELETE','bots/'+general)
  const {botId}=await f.request('POST','bots',{platform:'discord',target:'101',token:'fixture'})
  assert.notEqual(botId,general)
  assert.equal((await f.limits())[botId],null)
  assert.deepEqual((await f.state()).captureDefaults,[])
  assert.deepEqual((await f.state('member')).bots,[])
  assert.equal((await f.sentToday())[botId],1)
  await f.save({[botId]:1})
  await f.reopen()
  const id=await f.add({targets:[botId]})
  assert.equal((await f.sendNow(id)).status,409)
  assert.deepEqual(f.attempts(botId),[])
  assert.equal((await f.sentToday())[botId],1)
  assert.ok(f.post(id).scheduledAt>=Date.UTC(2026,0,2))
  f.at(f.post(id).scheduledAt-minute)
  await f.work(1)
  assert.deepEqual(f.attempts(botId),[id])
  assert.equal((await f.sentToday())[botId],1)
})

test('a confirmed Discord copy follows its original channel across an edit without counting it twice',async t=>{
  const f=await fixture(t)
  const {general}=f
  assert.equal((await f.sendNow(await f.add({targets:[general]}))).status,200)
  const route=(await f.state()).bots.find(b=>b.id===general)
  assert.equal(route.sentToday,1)
  await f.request('PATCH','bots/'+general,{...route,target:'109'})
  const {botId}=await f.request('POST','bots',{platform:'discord',target:'101',token:'fixture'})
  const counts=await f.sentToday()
  assert.equal(counts[general],1)
  assert.equal(counts[botId],1)
  assert.equal(counts[f.news],0)
  assert.equal(counts[f.topic],0)
  assert.equal(f.db.prepare('SELECT count(*) n FROM channel_sends').get().n,1)
})

test('an older quota ledger restores only known original Discord channel IDs',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.save({[general]:3,[news]:3},'UTC')
  const id=await f.add({targets:[general,news]})
  assert.equal((await f.sendNow(id)).status,200)
  // One old record has no reliable target. The other route has since moved.
  f.db.prepare('UPDATE deliveries SET sentTarget=NULL WHERE botId=? AND postId=?').run(news,id)
  await f.request('PATCH','bots/'+general,{...(await f.state()).bots.find(b=>b.id===general),target:'109'})
  f.db.exec('ALTER TABLE channel_sends DROP COLUMN discordTarget')
  await f.reopen()
  const targets=()=>Object.fromEntries(f.db.prepare('SELECT botId,discordTarget FROM channel_sends').all()
    .map(r=>[r.botId,r.discordTarget]))
  assert.deepEqual(targets(),{[general]:'101',[news]:null})
  await f.reopen()
  assert.deepEqual(targets(),{[general]:'101',[news]:null})
  const {botId}=await f.request('POST','bots',{platform:'discord',target:'101',token:'fixture'})
  assert.equal((await f.sentToday())[botId],1)
  assert.equal(f.db.prepare('SELECT count(*) n FROM channel_sends').get().n,2)
})

test('allowance resets at midnight in the effective time zone',async t=>{
  const f=await fixture(t)
  const {general}=f
  await f.save({[general]:1},zone)
  const [a,b]=[await f.add({targets:[general]}),await f.add({targets:[general]})]
  await f.sendNow(a)
  // Already January 2 in UTC, still January 1 in Los Angeles.
  f.at(Date.UTC(2026,0,2,1))
  assert.equal((await f.sentToday())[general],1)
  await f.save({},'UTC')
  assert.equal((await f.sentToday())[general],0)
  await f.save({},zone)
  await f.sendNow(b)
  assert.deepEqual(f.attempts(general),[a])
  f.at(Date.UTC(2026,0,2,1)+7*hour)
  assert.equal((await f.sentToday())[general],0)
  await f.request('PATCH','posts/'+b,{mode:'auto'})
  assert.equal((await f.sendNow(b)).status,200)
  assert.deepEqual(f.attempts(general),[a,b])
  assert.equal((await f.sentToday())[general],1)
})

for (const mode of ['buffer','daily']) test('overflow defers only the full copy and never repeats the other delivery in '+mode,async t=>{
  const f=await fixture(t)
  const {general,news}=f
  if (mode==='daily') await f.request('PATCH','settings',{daily:{start:'09:00',end:'12:15',timeZone:'UTC'}})
  await f.request('PATCH','settings/highlights',{mainBotId:general,previousMainBotId:null,revision:0})
  await f.save({[general]:1,[news]:3},'UTC')
  const first=await f.add(star(general))
  const mixed=await f.add({...star(general),targets:[general,news]})
  const normal=await f.add({targets:[news]})
  await f.work(20)
  assert.deepEqual(f.attempts(general),[first])
  assert.deepEqual(f.attempts(news),[mixed,normal])
  assert.equal(f.post(mixed).state,'queued')
  assert.equal(f.post(mixed).deliveries.find(d=>d.botId===news).status,'sent')
  assert.equal(f.post(mixed).deliveries.find(d=>d.botId===general).status,'pending')
  const later=f.post(mixed).scheduledAt
  assert.equal(new Date(later).toISOString().slice(0,10),'2026-01-02')
  await f.reopen()
  f.at(later-minute)
  await f.work(1)
  assert.equal(f.post(mixed).state,'sent')
  assert.deepEqual(f.attempts(general),[first,mixed])
  assert.deepEqual(f.attempts(news),[mixed,normal])
})

test('the owner cannot lower a cap beneath a linked pair and losing a receipt cannot restore quota',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  const ids=[await f.add({targets:[general]}),await f.add({targets:[general]})]
  const snapshot=id=>{
    const p=f.post(id)
    return {id,state:p.state,scheduledAt:p.scheduledAt,manual:false,dayChoice:null,revisions:{[general]:0}}
  }
  await f.request('POST','posts/pair',{first:snapshot(ids[0]),second:snapshot(ids[1])})
  await f.deny('PATCH',settings,await f.form({[general]:1},'UTC'))
  assert.equal((await f.limits())[general],null)
  await f.request('PATCH','posts/'+ids[0],{unpair:true,partnerId:ids[1]})
  await f.save({[general]:1},'UTC')
  const id=await f.add({targets:[general,news]})
  f.send.mock.mockImplementation(async bot=>{if(bot.id===news) throw Error('fake'); return '111'})
  assert.equal((await f.sendNow(id)).status,502)
  await f.request('DELETE','posts/'+id)
  assert.equal((await f.sentToday())[general],1)
  assert.equal((await f.sendNow(ids[0])).status,409)
})

test('a full channel cannot delay a member capture on an unrelated channel', async t=>{
  const f=await fixture(t)
  await f.save({[f.general]:1},'UTC')
  const first=await f.add({targets:[f.general]})
  await f.sendNow(first)
  const overflow=await f.add({targets:[f.general]})
  assert.ok(f.post(overflow).scheduledAt>=Date.UTC(2026,0,2))
  f.grant([f.news])
  const {post}=await f.request('POST','posts',{url:'https://x.com/fixture/status/997'},'member')
  assert.ok(f.post(post.id).scheduledAt<Date.UTC(2026,0,2))
  await f.work(10)
  assert.deepEqual(f.attempts(f.news),[post.id])
})

for (const paired of [false,true]) test('a member custom time reserves a workspace slot before '+(paired?'a pair':'an automatic post'),async t=>{
  const f=await fixture(t)
  const targets=[f.general]
  await f.request('PATCH','settings',{daily:{start:'09:00',end:'22:00',timeZone:'UTC',limit:2}})
  f.grant(targets)
  const first=await f.add({targets})
  const second=await f.add({targets,...(paired && {pairWith:first})})
  const fixed=(await f.request('POST','posts',{url:'https://x.com/fixture/status/990',targets},'member')).post.id
  const at=Date.UTC(2026,0,1,22,30)
  await f.request('PATCH','posts/'+fixed,{mode:'manual',scheduledAt:at},'member')
  // Preserve owner times on a member edit. Recheck the actual budget as
  // each reservation becomes due, before any request goes to the sender.
  await f.work(1)
  f.at(at-31*minute)
  await f.work(1)
  f.at(at-minute)
  await f.work(1)
  assert.deepEqual(f.attempts(f.general),paired ? [fixed] : [first,fixed])
  assert.ok(f.post(second).scheduledAt>=Date.UTC(2026,0,2))
  if (paired) assert.equal(f.post(first).scheduledAt,f.post(second).scheduledAt)
  assert.equal((await f.state()).sentToday,paired ? 1 : 2)
})

for (const mixed of [false,true]) test('a newly reserved custom time cannot split an in-flight '+(mixed?'mixed':'single-channel')+' pair',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.save({[general]:2},'UTC')
  const targets=mixed ? [news,general] : [general]
  const first=await f.add({targets})
  const second=await f.add({targets,pairWith:first})
  const inFlight=Promise.withResolvers()
  f.send.mock.mockImplementationOnce(()=>inFlight.promise)
  const delivery=f.work(1)
  assert.equal(f.send.mock.callCount(),1)
  let fixed,plan
  const at=Date.UTC(2026,0,1,18)
  try {
    fixed=await f.add({targets:[general]})
    await f.request('PATCH','posts/'+fixed,{mode:'manual',scheduledAt:at})
    plan=(await f.state()).channelPlan.entries
  } finally {
    inFlight.resolve('123')
    await delivery
  }
  assert.deepEqual(f.attempts(general),[first,second])
  assert.equal(plan.find(e=>e.postId===second && e.botId===general)?.day,'2026-01-01')
  assert.equal(plan.find(e=>e.postId===fixed && e.botId===general)?.day,'2026-01-02')
  f.at(at-minute)
  await f.work(1)
  assert.deepEqual(f.attempts(general),[first,second])
  assert.ok(f.post(fixed).scheduledAt>=Date.UTC(2026,0,2))
  assert.equal((await f.sentToday())[general],2)
})

test('even a member who manages both posts cannot make a linked pair impossible to schedule', async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.save({[general]:1},'UTC')
  const a=await f.add({targets:[news,topic]}), b=await f.add({targets:[news,topic]})
  const snap=id=>({id,state:'queued',manual:false,dayChoice:null,scheduledAt:f.post(id).scheduledAt,revisions:{[news]:0,[topic]:0}})
  await f.request('POST','posts/pair',{first:snap(a),second:snap(b)})
  f.grant([general,news,topic])
  await f.request('PATCH','posts/'+a,{targets:[news,general,topic]},'member')
  await f.deny('PATCH','posts/'+b,{targets:[news,general,topic]},'member')
  await f.add({targets:[news]})
  await f.work(20)
  assert.deepEqual(f.attempts(general),[a])
  assert.equal(f.post(b).state,'sent')
})

test('a failed channel is not retried automatically while an independent deferred copy gets its next slot',async t=>{
  const f=await fixture(t)
  await f.save({[f.general]:1},'UTC')
  const first=await f.add({targets:[f.general]})
  await f.sendNow(first)
  const mixed=await f.add({targets:[f.general,f.news]})
  f.send.mock.mockImplementation(async bot=>{if (bot.id===f.news) throw Error('unreachable'); return '222'})
  await f.work(15)
  assert.equal(f.post(mixed).state,'queued')
  assert.deepEqual(f.attempts(f.news),[mixed])
  f.at(f.post(mixed).scheduledAt-minute)
  await f.work(1)
  assert.deepEqual(f.attempts(f.general),[first,mixed])
  assert.deepEqual(f.attempts(f.news),[mixed])
  assert.equal(f.post(mixed).state,'failed')
})

test('a partially delivered post consumes a workspace slot on the day a copy succeeded',async t=>{
  const f=await fixture(t)
  await f.save({[f.general]:1},'UTC')
  const first=await f.add({targets:[f.general]})
  await f.sendNow(first)
  await f.request('PATCH','settings',{daily:{start:'09:00',end:'21:00',timeZone:'UTC',limit:2}})
  const mixed=await f.add({targets:[f.general,f.news]})
  await f.work(3)
  assert.equal(f.post(mixed).state,'queued')
  assert.deepEqual(f.attempts(f.news),[mixed])
  assert.equal((await f.state()).sentToday,2)
  const next=await f.add({targets:[f.news]})
  assert.ok(f.post(next).scheduledAt>=Date.UTC(2026,0,2))
})

test('the owner sees a main-channel forecast, and member and History responses do not include it',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.request('PATCH','settings/highlights',{mainBotId:general,previousMainBotId:null,revision:0})
  await f.save({[general]:1},'UTC')
  f.grant([general,news])
  const a=await f.add(star(general))
  const b=await f.add({...star(general),targets:[general,news]})
  await f.add({...star(general),hold:true})
  await f.add({...star(general),targets:[news]})
  const before=f.post(b)
  const {channelPlan}=await f.state()
  assert.equal(channelPlan.today,'2026-01-01')
  assert.deepEqual(channelPlan.entries,[
    {postId:a,botId:general,day:'2026-01-01',delayed:false},
    {postId:b,botId:general,day:'2026-01-02',delayed:true}
  ])
  assert.deepEqual(f.post(b),before)
  assert.equal((await f.state('member')).channelPlan,undefined)
  assert.equal((await f.request('GET','state?view=history')).channelPlan,undefined)
  await f.request('PATCH','posts/'+a,{highlighted:false,mainBotId:general,mainRevision:0})
  assert.deepEqual((await f.state()).channelPlan.entries,[{postId:b,botId:general,day:'2026-01-01',delayed:false}])
})

for (const mode of ['buffer','daily']) test('older deferred copies keep their place before later automatic posts in '+mode,async t=>{
  const f=await fixture(t)
  const {general,news}=f
  if (mode==='daily') await f.request('PATCH','settings',{daily:{start:'09:00',end:'12:16',timeZone:'UTC'}})
  await f.save({[general]:1},'UTC')
  const ids=[]
  for (const targets of [[general],[general,news],[general,news],[general]]) ids.push(await f.add({targets}))
  const expected=ids.map((postId,i)=>[postId,'2026-01-0'+(i+1)])
  const predicted=async()=> (await f.state()).channelPlan.entries.filter(e=>e.botId===general).map(e=>[e.postId,e.day])
  const initial=await predicted()
  await f.work(20)
  assert.deepEqual(f.attempts(general),[ids[0]])
  assert.deepEqual(f.attempts(news),ids.slice(1,3))
  const days=()=>ids.slice(1).map(id=>[id,new Date(f.post(id).scheduledAt).toISOString().slice(0,10)])
  assert.deepEqual(days(),expected.slice(1))
  await f.reopen()
  assert.deepEqual(await predicted(),expected.slice(1))
  assert.deepEqual(initial,expected)
})

test('a delayed member-only post cannot pull an owner reservation earlier',async t=>{
  const f=await fixture(t)
  const {general,news}=f
  await f.save({[general]:1},'UTC')
  f.grant([general])
  const add=async n=>(await f.request('POST','posts',{url:'https://x.com/fixture/status/'+n},'member')).post.id
  await add(501)
  const other=await f.add({targets:[news]})
  const second=await add(502)
  const before=f.post(other).scheduledAt
  f.at(Date.UTC(2026,0,1,12,0,15))
  await f.request('POST','posts/'+second+'/send-now',{scheduledAt:f.post(second).scheduledAt,targets:[general],revisions:{[general]:0}},'member')
  await f.work(1)
  assert.equal(f.post(other).scheduledAt,before)
})

test('dropping a remaining copy on a later date does not create a workspace send that day',async t=>{
  const f=await fixture(t)
  await f.save({[f.general]:1},'UTC')
  await f.sendNow(await f.add({targets:[f.general]}))
  await f.request('PATCH','settings',{daily:{start:'09:00',end:'21:00',timeZone:'UTC',limit:2}})
  const mixed=await f.add({targets:[f.general,f.news]})
  await f.work(3)
  f.at(Date.UTC(2026,0,2,8))
  await f.request('PATCH','posts/'+mixed,{targets:[]})
  assert.equal((await f.state()).sentToday,0)
})

test('a member cannot add a capped route that would delay a pair with hidden destinations',async t=>{
  const f=await fixture(t)
  const {general,news,topic}=f
  await f.save({[general]:1},'UTC')
  const consumed=await f.add({targets:[general]})
  await f.sendNow(consumed)
  const a=await f.add({targets:[news,topic]}), b=await f.add({targets:[news,topic]})
  const snap=id=>({id,state:'queued',manual:false,dayChoice:null,scheduledAt:f.post(id).scheduledAt,revisions:{[news]:0,[topic]:0}})
  await f.request('POST','posts/pair',{first:snap(a),second:snap(b)})
  f.grant([general,news])
  await f.deny('PATCH','posts/'+a,{targets:[news,general]},'member')
  await f.work(20)
  assert.deepEqual(f.attempts(news),[a,b])
  assert.deepEqual(f.attempts(topic),[a,b])
})

test('a manual send that fills the workspace allowance blocks further automatic sends today',async t=>{
  const f=await fixture(t)
  await f.request('PATCH','settings',{daily:{start:'09:00',end:'21:00',timeZone:'UTC',limit:1}})
  const later=await f.add({targets:[f.news]})
  const manual=await f.add({targets:[f.news]})
  assert.equal((await f.sendNow(manual)).status,200)
  await f.work(2)
  assert.deepEqual(f.attempts(f.news),[manual])
  assert.ok(f.post(later).scheduledAt>=Date.UTC(2026,0,2))
})
