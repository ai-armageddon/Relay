import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../server/app.js'
import { Pipeline } from '../server/pipeline.js'

const editor = '00000000-0000-4000-8000-000000000002'
// Deliberately inert fixture labels. The provider never sees a request.
const labels = {
  'mock.first.discord': ['discord', '11', 'original'],
  'mock.rotated.discord': ['discord', '11', 'replacement'],
  'mock.second.discord': ['discord', '12', 'second'],
  '1:mock_first': ['telegram', '21', 'first chat bot'],
  '2:mock_second': ['telegram', '22', 'second chat bot'],
}
const discord = {platform:'discord', token:'mock.first.discord', target:'101'}
const telegram = {platform:'telegram', token:'1:mock_first', target:'-201'}
const routeIds = p => p.deliveries.map(d=>d.botId).sort()
const accountPath = b => 'bot-accounts/'+b.accountId
const routePath = b => 'bots/'+b.id
const accountEdit = (b, changes) => ({name:b.name, accountRevision:b.accountRevision, ...changes})
const routeEdit = (b, changes) => ({
  target:b.target, threadId:b.threadId ?? null, revision:b.revision, accountRevision:b.accountRevision, ...changes
})

async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const history = []
  let clock = Date.UTC(2026,0,1,12)
  function identity({platform,token}) {
    const entry = labels[token]
    if (!entry || entry[0] !== platform) throw new Error('Unrecognized fixture')
    return {providerId:entry[1], name:'Bot '+entry[1]}
  }
  const checkIdentity = t.mock.fn(async bot=>identity(bot))
  const check = t.mock.fn(async bot=>{
    if (!/^-?\d+$/.test(bot.target)) throw new Error('Invalid fixture destination')
    return {...identity(bot), group:'Room '+bot.target, target:bot.target,
      ...(bot.threadId != null && {threadId:Number(bot.threadId)})}
  })
  const send = t.mock.fn(async (bot,post)=>{
    const label = labels[bot.token]?.[2]
    history.push([post.id,label,bot.target,bot.threadId ?? null])
    return 'mock result'
  })
  const {server,accounts,queue} = await createApp(db,{
    key:Buffer.alloc(32), now:()=>clock, botFetch:assert.fail, checkIdentity, check, send,
  })
  db.prepare(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','owner',1,zeroblob(0),zeroblob(0)),(?,'member',0,zeroblob(0),zeroblob(0))`).run(editor)
  const principal = name=>accounts.list().find(u=>u.username===name) ?? null
  t.mock.method(accounts,'session',principal)
  t.mock.method(accounts,'fromKey',principal)

  // Invoke the HTTP handler directly. There is no listener, cookie or key issued.
  const endpoint = server.listeners('request')[0]
  async function request(method,path,payload={},actor='owner',denied=false) {
    const headers = {'content-type':'application/json'}
    if (actor==='extension') headers.authorization='Bearer owner'
    else headers.cookie='relay='+actor
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]),{
      method,headers,url:'/api/'+path,
    })
    const response={setHeader(){},writeHead(code){this.code=code},end(data){this.body=JSON.parse(data)}}
    await endpoint(req,response)
    const serialized=JSON.stringify(response.body)
    assert.ok(Object.keys(labels).every(marker=>!serialized.includes(marker)), 'Provider input returned in API response')
    assert.ok(denied ? response.code>=400 && response.code<500 : response.code===200,
      actor+' '+method+' '+path+' returned '+response.code)
    return response.body
  }
  const state = actor=>request('GET','state',{},actor)
  const bot = async id=>(await state()).bots.find(b=>b.id===id)
  async function add(body) {
    const known=new Set((await state()).bots.map(b=>b.id))
    await request('POST','bots',body)
    const created=(await state()).bots.filter(b=>!known.has(b.id))
    assert.equal(created.length,1)
    return created[0]
  }
  let seq=0
  const post = async id=>(await state()).posts.find(p=>p.id===id) ??
    (await request('GET','history')).posts.find(p=>p.id===id)
  async function capture(targets,actor='owner') {
    const result = await request('POST','posts',{url:'https://x.com/example/status/'+(++seq),targets},actor)
    return post(result.post.id)
  }
  const grant = botIds=>request('PATCH','users/'+editor+'/access',{botIds})
  const deny = (method,path,payload,actor)=>request(method,path,payload,actor,true)
  async function run(id) {
    clock = (await post(id)).scheduledAt
    await queue.tick()
  }
  return {add,bot,capture,check,checkIdentity,db,deny,grant,history,post,request,run,state,
    advance:ms=>{clock+=ms}}
}

test('multiple accounts and multiple routes per account stay independently selectable', async t=>{
  const {add,bot,capture,deny,history,post,request,run,state}=await fixture(t)
  const a=await add(discord)
  const sibling=await add({accountId:a.accountId,platform:'discord',target:'102'})
  const b=await add({...discord,token:'mock.second.discord',target:'103'})
  const c=await add(telegram)
  const d=await add({...telegram,token:'2:mock_second',target:'-202'})
  assert.equal(new Set([a,b,c,d].map(x=>x.accountId)).size,4)
  assert.equal(sibling.accountId,a.accountId)
  assert.notEqual(a.id,sibling.id)
  for (const dest of (await state()).bots) {
    assert.ok(dest.accountId && dest.name && dest.target && dest.group)
    assert.ok(Number.isInteger(dest.revision) && Number.isInteger(dest.accountRevision))
  }
  await deny('POST','bots',{accountId:a.accountId,platform:'telegram',target:'-303'})
  await deny('POST','bots',{accountId:b.accountId,platform:'discord',target:a.target})
  const p=await capture([sibling.id,b.id,d.id])
  assert.deepEqual(routeIds(p),[sibling.id,b.id,d.id].sort())
  await request('DELETE',routePath(a))
  assert.equal((await bot(sibling.id)).accountId,a.accountId)
  assert.deepEqual(routeIds(await post(p.id)),routeIds(p))
  await run(p.id)
  assert.deepEqual(history,[
    [p.id,'original','102',null], [p.id,'second','103',null], [p.id,'second chat bot','-202',null],
  ])
  await request('DELETE',routePath(sibling))
  await deny('POST','bots',{platform:'discord',accountId:a.accountId,target:'104'})
})

test('adding forum topics leaves the existing parent route, grants and queued selection intact', async t=>{
  const {add,capture,deny,grant,history,post,run,state}=await fixture(t)
  const parent=await add(telegram)
  const existing=await capture([parent.id])
  const topic={platform:'telegram',accountId:parent.accountId,target:parent.target,threadId:41}
  const one=await add(topic)
  const two=await add({...topic,threadId:42})
  assert.ok(parent.threadId==null)
  assert.equal(one.threadId,41)
  assert.equal(two.threadId,42)
  assert.notEqual(one.group,two.group)
  assert.deepEqual(await post(existing.id),existing)
  await deny('POST','bots',topic)
  await deny('POST','bots',{...topic,threadId:null})
  await grant([two.id])
  const member=await state('member')
  assert.deepEqual(member.bots.map(b=>b.id),[two.id])
  assert.equal(member.posts.length,0)
  assert.ok(!member.bots.some(b=>'accountId' in b || 'target' in b || 'token' in b))
  await deny('POST','posts',{url:'https://x.com/example/status/80',targets:[parent.id]},'member')
  await deny('POST','posts',{url:'https://x.com/example/status/81',targets:[one.id]},'member')
  const selected=await capture(undefined,'member')
  assert.deepEqual(routeIds(selected),[two.id])
  await run(existing.id)
  await run(selected.id)
  assert.deepEqual(history,[
    [existing.id,'first chat bot','-201',null],
    [selected.id,'first chat bot','-201',42],
  ])
})

test('a local rename leaves a blank token unchanged and replacement applies only to the same provider account', async t=>{
  const {add,bot,capture,deny,history,post,request,run}=await fixture(t)
  const a=await add(discord)
  const sibling=await add({platform:'discord',accountId:a.accountId,target:'102'})
  const other=await add({...discord,token:'mock.second.discord',target:'103'})
  const first=await capture([a.id])
  const both=await capture([a.id,sibling.id,other.id])
  const current=await bot(a.id)
  await request('PATCH',accountPath(a),accountEdit(current,{name:'Publishing',token:''}))
  assert.equal((await bot(a.id)).name,'Publishing')
  assert.equal((await bot(sibling.id)).name,'Publishing')
  assert.equal((await bot(other.id)).name,other.name)
  await run(first.id)
  assert.deepEqual(history,[[first.id,'original','101',null]])
  const renamed=await bot(a.id)
  await deny('PATCH',accountPath(a),accountEdit(renamed,{name:'  '}))
  await deny('PATCH',accountPath(a),accountEdit(renamed,{token:'mock.second.discord'}))
  await deny('PATCH',accountPath(a),accountEdit(current,{name:'Stale'}))
  assert.deepEqual(await bot(a.id),renamed)
  const before=await post(both.id)
  await request('PATCH',accountPath(a),accountEdit(renamed,{token:'mock.rotated.discord'}))
  assert.deepEqual(routeIds(await post(both.id)),routeIds(before))
  assert.equal((await post(both.id)).scheduledAt,before.scheduledAt)
  await run(both.id)
  assert.deepEqual(history.slice(1),[
    [both.id,'replacement','101',null], [both.id,'replacement','102',null], [both.id,'second','103',null],
  ])
})

test('editing a destination preserves the ID, member permissions and schedule without changing sibling routes', async t=>{
  const {add,advance,bot,capture,deny,grant,history,post,request,run,state}=await fixture(t)
  const parent=await add(telegram)
  const child=await add({accountId:parent.accountId,platform:'telegram',target:parent.target,threadId:11})
  await grant([child.id])
  const pending=await capture([child.id],'member')
  const ownerPost=await capture([parent.id])
  const edit=routeEdit(child,{target:'-205',threadId:44})
  await deny('PATCH',routePath(child),routeEdit(child,{target:parent.target,threadId:null}))
  await deny('PATCH',routePath(child),routeEdit(child,{target:'invalid'}))
  assert.deepEqual(await bot(child.id),child)
  await request('PATCH',routePath(child),edit)
  const saved=await bot(child.id)
  assert.equal(saved.accountId,child.accountId)
  assert.equal(saved.target,'-205')
  assert.equal(saved.threadId,44)
  assert.equal((await bot(parent.id)).target,parent.target)
  assert.equal((await post(pending.id)).scheduledAt,pending.scheduledAt)
  assert.deepEqual(routeIds(await post(pending.id)),[child.id])
  assert.deepEqual((await state('member')).bots.map(b=>b.id),[child.id])
  assert.deepEqual(await post(ownerPost.id),ownerPost)
  await deny('PATCH',routePath(child),edit)
  advance(11000)
  await deny('POST','posts/'+pending.id+'/send-now',{
    targets:[child.id],scheduledAt:pending.scheduledAt,revisions:{[child.id]:child.revision},
  })
  assert.deepEqual(history,[])
  await run(pending.id)
  await run(ownerPost.id)
  assert.deepEqual(history,[
    [pending.id,'first chat bot','-205',44], [ownerPost.id,'first chat bot','-201',null],
  ])
  await request('PATCH',routePath(saved),routeEdit(saved,{threadId:97}))
  assert.equal((await post(pending.id)).deliveries[0].group,saved.group)
  assert.notEqual((await bot(saved.id)).group,saved.group)
})

test('account and destination management remain exclusive to owner sessions',async t=>{
  const {add,check,checkIdentity,deny,state}=await fixture(t)
  const a=await add(discord)
  const before=(await state()).bots
  const calls=check.mock.callCount()+checkIdentity.mock.callCount()
  for (const actor of ['member','extension']) {
    await deny('PATCH',accountPath(a),accountEdit(a,{name:'Changed'}),actor)
    await deny('PATCH',routePath(a),routeEdit(a,{target:'199'}),actor)
    await deny('POST','bots',{platform:'discord',accountId:a.accountId,target:'199'},actor)
    await deny('POST','bots/check',{platform:'discord',accountId:a.accountId,target:'199'},actor)
  }
  assert.equal(check.mock.callCount()+checkIdentity.mock.callCount(),calls)
  assert.deepEqual((await state()).bots,before)
})

test('legacy migration groups identical credentials, preserves distinct accounts and routes, and is repeatable',async t=>{
  const {add,bot,capture,db,grant,history,post,request,run,state}=await fixture(t)
  const first=await add(discord)
  const sibling=await add({platform:'discord',accountId:first.accountId,target:'102'})
  const second=await add({...discord,token:'mock.second.discord',target:'103'})
  const parent=await add(telegram)
  await grant([parent.id,sibling.id])
  const past=await capture([first.id])
  await run(past.id)
  const pending=await capture([parent.id,sibling.id],'member')
  // Recreate the previous schema entirely in memory using only fixture rows.
  // Identical display names on *different* accounts must not merge them.
  db.exec(`
    DROP VIEW permitted_deliveries;
    DROP INDEX active_route;
    UPDATE bots SET secret=(SELECT secret FROM bot_accounts WHERE id=bots.accountId),name='Same label';
    ALTER TABLE bots DROP COLUMN accountId;
    ALTER TABLE bots DROP COLUMN threadId;
    ALTER TABLE bots DROP COLUMN revision;
    ALTER TABLE deliveries DROP COLUMN sentLabel;
    DROP TABLE bot_accounts;
    CREATE UNIQUE INDEX bot_target ON bots(platform,target) WHERE secret IS NOT NULL;
  `)
  const reopen=()=>new Pipeline(db,{key:Buffer.alloc(32),deliveryEnabled:false,check:assert.fail,send:assert.fail})
  const migrated=reopen().bots()
  assert.equal(migrated.length,4)
  assert.equal(new Set(migrated.map(b=>b.accountId)).size,3)
  const grouped=(await bot(first.id)).accountId
  assert.equal((await bot(sibling.id)).accountId,grouped)
  assert.notEqual((await bot(second.id)).accountId,grouped)
  assert.equal((await bot(parent.id)).threadId,null)
  assert.deepEqual(reopen().bots(),migrated)
  assert.deepEqual((await state('member')).bots.map(b=>b.id).sort(),[parent.id,sibling.id].sort())
  assert.equal((await post(pending.id)).scheduledAt,pending.scheduledAt)
  assert.deepEqual(routeIds(await post(pending.id)),routeIds(pending))
  const migratedFirst=await bot(first.id)
  await request('PATCH',routePath(first),routeEdit(migratedFirst,{target:'104'}))
  assert.equal((await post(past.id)).deliveries[0].group,first.group)
  await run(pending.id)
  assert.deepEqual(history,[
    [past.id,'original','101',null],
    [pending.id,'first chat bot','-201',null],
    [pending.id,'original','102',null],
  ])
})
