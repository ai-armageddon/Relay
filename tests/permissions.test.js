import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'
import { Pipeline } from '../server/pipeline.js'

const ownerId = '00000000-0000-4000-8000-000000000001'
const editorId = '00000000-0000-4000-8000-000000000002'
const otherId = '00000000-0000-4000-8000-000000000003'
const start = Date.UTC(2026, 0, 1, 12)
const later = start + 3600000
const botIds = post => post.deliveries.map(d => d.botId).sort()

// Reproduce a permission change while an HTTP upload is still in progress.
function delayedBody(payload) {
  const reading = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const body = Readable.from((async function* () {
    reading.resolve()
    await finish.promise
    yield Buffer.from(JSON.stringify(payload))
  })())
  return {body,reading:reading.promise,finish:finish.resolve}
}

// Exercise the actual API handlers without opening a listener. Role labels
// stand in for auth on each request. No key issuance, passwords or real users.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = start
  const check = t.mock.fn(async ({target}) => ({name:'Test bot',group:'Room ' + target}))
  const send = t.mock.fn(async () => 'mock receipt')
  const { server, accounts, queue } = await createApp(db, {
    key:Buffer.alloc(32), now:()=>now, check, send, botFetch:assert.fail,
  })
  const insert = db.prepare('INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES(?,?,?,zeroblob(0),zeroblob(0))')
  insert.run(ownerId,'owner',1)
  insert.run(editorId,'editor',0)
  insert.run(otherId,'other',0)
  // Inert, non-digest placeholders exercise the real key-revocation writes.
  db.exec("UPDATE accounts SET extension_hash=zeroblob(rowid)")
  const principal = name => {
    const user = accounts.list().find(user => user.username === name)
    return user ? {id:user.id,username:user.username,admin:user.admin} : null
  }
  t.mock.method(accounts,'session',principal)
  t.mock.method(accounts,'fromKey',name=>{
    const user = principal(name)
    return user && accounts.hasKey(user.id) ? user : null
  })
  const connect = (platform,target) => queue.connect({platform,target,token:'fixture'})
  const discord = await connect('discord','101')
  const second = await connect('discord','202')
  const telegram = await connect('telegram','-303')

  const route = server.listeners('request')[0]
  async function request(as, method, path, body = {}, expected = 200) {
    const headers = {'content-type':'application/json'}
    if (as.endsWith('Key')) headers.authorization = 'Bearer ' + as.slice(0,-3)
    else headers.cookie = 'relay=' + as
    const req = body instanceof Readable ? body : Readable.from([Buffer.from(JSON.stringify(body))])
    Object.assign(req, {url:'/api/'+path, headers, method})
    const res = {setHeader(){}, writeHead(status){this.status=status}, end(raw){this.data=JSON.parse(raw)}}
    await route(req,res)
    const reason = as + ' ' + method + ' ' + path + ' returned ' + res.status
    if (expected === 'denied') assert.ok(res.status >= 400 && res.status < 500, reason)
    else assert.equal(res.status,expected,reason)
    return res.data
  }
  const state = (as='owner') => request(as,'GET','state')
  const history = (as='owner') => request(as,'GET','history')
  const post = async (id,as) => (await state(as)).posts.find(p=>p.id===id) ??
    (await history(as)).posts.find(p=>p.id===id)
  const access = 'users/'+editorId+'/access'
  const grant = botIds => request('owner','PATCH',access,{botIds})
  let seq = 0
  const capture = (as,fields={},status) => request(as,'POST','posts',{
    url:'https://x.com/example/status/'+(++seq), ...fields,
  },status)
  const edit = (as,id,body,status) => request(as,'PATCH','posts/'+id,body,status)
  return {discord,second,telegram,check,send,connect,request,state,history,post,access,grant,capture,edit,db,
    advance:async time => {now=time; await queue.tick()}}
}

test('only the owner can assign individual destinations and change the shared schedule', async t => {
  const {discord,second,telegram,check,request,state,access,grant} = await fixture(t)
  assert.deepEqual((await state('editor')).bots,[])
  await grant([discord])
  const editor = await state('editor')
  assert.deepEqual(editor.bots,[{id:discord,platform:'discord',group:'Room 101'}])
  assert.deepEqual(editor.users,[])
  assert.deepEqual((await state()).users.find(u=>u.id===editorId).botIds,[discord])
  assert.deepEqual((await state()).bots.map(b=>b.id).sort(),[discord,second,telegram].sort())
  for (const as of ['editor','editorKey','ownerKey']) {
    await request(as,'PATCH',access,{botIds:[telegram],admin:true},403)
    await request(as,'PATCH','settings',{buffer:1,paused:true},'denied')
    await request(as,'DELETE','bots/'+telegram,{},'denied')
    await request(as,'POST','bots/check',{platform:'telegram'},'denied')
    await request(as,'POST','bots/telegram/chats',{dedicated:true},'denied')
  }
  assert.equal(check.mock.callCount(),3)
  for (const botIds of [null,[discord,'unknown'],[second,{}],[second,second]]) {
    await request('owner','PATCH',access,{botIds},'denied')
  }
  await request('owner','PATCH','users/'+ownerId+'/access',{botIds:[]},'denied')
  assert.deepEqual((await state('editor')).bots,editor.bots)
  assert.equal((await state()).paused,false)
  assert.equal((await state()).buffer,5)
  await request('owner','PATCH','settings',{buffer:10,paused:true})
  assert.equal((await state()).paused,true)
  assert.equal((await state()).buffer,10)
})

test('portal and extension default to current grants and keep unassigned drafts private', async t => {
  const {discord,second,telegram,request,state,post,capture,grant,edit} = await fixture(t)
  const held = (await capture('editorKey')).post
  assert.equal(held.state,'held')
  assert.deepEqual(botIds(await post(held.id)),[])
  assert.ok(await post(held.id,'editor'))
  assert.equal(await post(held.id,'other'),undefined)
  await grant([discord])
  assert.equal((await post(held.id)).state,'held')
  for (const as of ['editor','editorKey']) {
    const {post:created} = await capture(as)
    assert.deepEqual(botIds(await post(created.id)),[discord])
    for (const targets of [[telegram],[second],[discord,telegram]]) {
      await capture(as,{targets,creator:ownerId,admin:true},'denied')
    }
    await edit('editor',created.id,{targets:[discord,telegram]},'denied')
    assert.deepEqual(botIds(await post(created.id)),[discord])
  }
  assert.equal((await state()).posts.length,3)
  await request('editorKey','GET','state',{},'denied')
  await edit('editorKey',held.id,{targets:[discord]},'denied')
  await edit('editor',held.id,{targets:[discord],mode:'manual',scheduledAt:later})
  assert.equal((await post(held.id)).scheduledAt,later)
  await edit('editor',held.id,{targets:[]})
  assert.equal((await post(held.id)).state,'held')
  const own = await capture('editorKey')
  await request('editorKey','POST','posts/'+own.post.id+'/undo',{undoToken:own.undoToken})
  assert.equal(await post(own.post.id),undefined)
  const master = await capture('ownerKey')
  assert.deepEqual(botIds(await post(master.post.id)),[discord,second,telegram].sort())
})

test('member can manage a shared allowed post without changing a hidden post or its time', async t => {
  const {discord,telegram,grant,capture,post,edit,request,state} = await fixture(t)
  await grant([discord])
  const hidden = (await capture('owner',{targets:[telegram],text:'private caption'})).post.id
  const before = await post(hidden)
  const allowed = (await capture('owner',{targets:[discord]})).post.id
  assert.equal(await post(hidden,'editor'),undefined)
  assert.ok(!JSON.stringify(await state('editor')).includes('private caption'))
  for (const change of [{mode:'auto'}, {mode:'hold'}, {mode:'manual',scheduledAt:later}, {targets:[discord]}, {targets:[]}]) {
    await edit('editor',hidden,change,'denied')
  }
  await request('editor','DELETE','posts/'+hidden,{},'denied')
  await edit('editor',allowed,{mode:'hold'})
  assert.equal((await post(allowed)).state,'held')
  // This time falls inside the automatic buffer around the protected post.
  const nearHidden = before.scheduledAt + 60000
  await edit('editor',allowed,{mode:'manual',scheduledAt:nearHidden})
  assert.equal((await post(allowed)).scheduledAt,nearHidden)
  assert.deepEqual(await post(hidden),before)
  await request('editor','DELETE','posts/'+allowed)
  assert.equal(await post(allowed),undefined)
  assert.deepEqual(await post(hidden),before)
})

test('mixed posts redact protected routes and permit only scoped destination changes', async t => {
  const {discord,second,telegram,grant,capture,post,state,edit,request} = await fixture(t)
  await grant([discord,second])
  const {post:{id},undoToken} = await capture('editorKey')
  await edit('owner',id,{mode:'manual',scheduledAt:later,targets:[discord,telegram]})
  const before = await post(id)
  const memberState = await state('editor')
  const visible = memberState.posts.find(p => p.id === id)
  assert.deepEqual(botIds(visible),[discord])
  assert.equal(visible.canManage,false)
  for (const hidden of [telegram,'telegram','Room -303','authorizedBy']) {
    assert.ok(!JSON.stringify(memberState).includes(hidden))
  }
  for (const change of [{mode:'hold'}, {mode:'auto',targets:[second]}, {mode:'manual',scheduledAt:later+120000}, {targets:[telegram]}]) {
    await edit('editor',id,change,'denied')
  }
  await request('editor','DELETE','posts/'+id,{},'denied')
  await request('editorKey','POST','posts/'+id+'/undo',{undoToken},'denied')
  assert.deepEqual(await post(id),before)
  await edit('editor',id,{targets:[second]})
  assert.deepEqual(botIds(await post(id)),[second,telegram].sort())
  await edit('editor',id,{targets:[]})
  const remaining = await post(id)
  assert.equal(remaining.state,'queued')
  assert.equal(remaining.scheduledAt,later)
  assert.deepEqual(remaining.deliveries,before.deliveries.filter(d=>d.botId===telegram))
  assert.equal(await post(id,'editor'),undefined)
})

test('history and provider errors follow current grants, including after a permission change', async t => {
  const {discord,telegram,grant,capture,post,state,history,db,edit} = await fixture(t)
  await grant([discord,telegram])
  const visible = (await capture('owner',{targets:[discord,telegram]})).post.id
  const hidden = (await capture('owner',{targets:[telegram]})).post.id
  const partial = (await capture('owner',{targets:[discord,telegram]})).post.id
  db.prepare("UPDATE posts SET state='sent',scheduledAt=NULL,completedAt=?").run(later)
  db.exec("UPDATE deliveries SET status='sent'")
  db.prepare("UPDATE posts SET state='failed' WHERE id=?").run(partial)
  db.prepare("UPDATE deliveries SET status='failed',error='restricted error' WHERE postId=? AND botId=?").run(partial,telegram)
  assert.ok(await post(hidden,'editor'))
  await grant([discord])
  assert.deepEqual((await state('editor')).posts,[])
  const view = await history('editor')
  assert.equal(await post(hidden,'editor'),undefined)
  for (const id of [visible,partial]) {
    const row = view.posts.find(p=>p.id===id)
    assert.deepEqual(botIds(row),[discord])
    assert.equal(row.state,'sent')
  }
  for (const hiddenValue of [telegram,'telegram','Room -303','restricted error']) {
    assert.ok(!JSON.stringify(view).includes(hiddenValue))
  }
  await edit('editor',partial,{mode:'auto'},'denied')
  assert.equal((await post(partial)).state,'failed')
})

test('revoking one grant drops only the member-authorized leg and restoring access does not revive it', async t => {
  const {discord,telegram,grant,capture,post,advance,send,edit} = await fixture(t)
  await grant([discord,telegram])
  const id = (await capture('editorKey')).post.id
  await edit('editor',id,{mode:'manual',scheduledAt:later})
  const owned = (await capture('owner',{targets:[telegram]})).post.id
  await grant([discord])
  assert.deepEqual(botIds(await post(id)),[discord])
  assert.equal((await post(id)).scheduledAt,later)
  assert.deepEqual(botIds(await post(owned)),[telegram])
  await grant([discord,telegram])
  assert.deepEqual(botIds(await post(id)),[discord])
  await advance((await post(owned)).scheduledAt)
  await advance(later)
  assert.deepEqual(send.mock.calls.map(call=>call.arguments[0].id),[telegram,discord])
})

test('extension follows changes immediately, including revoked grants, disconnection and account removal', async t => {
  const {discord,telegram,grant,capture,post,connect,request,state,access} = await fixture(t)
  await grant([discord])
  const original = (await capture('editorKey')).post.id
  await grant([telegram])
  assert.equal((await post(original)).state,'held')
  const queued = (await capture('editorKey')).post.id
  assert.deepEqual(botIds(await post(queued)),[telegram])
  await request('owner','DELETE','bots/'+telegram)
  const replacement = await connect('telegram','-303')
  assert.deepEqual((await state('editor')).bots,[])
  await request('owner','PATCH',access,{botIds:[telegram]},'denied')
  assert.deepEqual(botIds(await post(queued)),[])
  await grant([replacement])
  const last = (await capture('editorKey')).post.id
  await request('owner','DELETE','users/'+editorId)
  assert.equal((await post(last)).state,'held')
  assert.deepEqual(botIds(await post(last)),[])
  await capture('editorKey',{},'denied')
  assert.equal((await state('editor')).user,null)
})

test('a delayed write cannot use permissions revoked before the request body finished', async t => {
  const {discord,grant,capture,post,request} = await fixture(t)
  await grant([discord])
  const id = (await capture('owner',{targets:[discord]})).post.id
  const before = await post(id)
  const {body,reading,finish} = delayedBody({mode:'hold'})
  const pending = request('editor','PATCH','posts/'+id,body,'denied')
  await reading
  await grant([])
  finish()
  await pending
  assert.deepEqual(await post(id),before)
})

test('a revoked key cannot finish an outstanding capture or submit another one', async t => {
  const {discord,grant,request,state,capture} = await fixture(t)
  await grant([discord])
  const {body,reading,finish} = delayedBody({url:'https://x.com/example/status/100'})
  const pending = request('editorKey','POST','posts',body,'denied')
  await reading
  await request('editor','DELETE','key')
  finish()
  await pending
  await capture('editorKey',{},'denied')
  assert.deepEqual((await state()).posts,[])
  await capture('editor')
  assert.equal((await state()).posts.length,1)
})

test('worker rechecks outstanding routes after awaiting the first provider',async t=>{
  const {discord,telegram,grant,capture,advance,post,send,history}=await fixture(t)
  await grant([discord,telegram])
  const {post:{id}}=await capture('editorKey',{targets:[discord,telegram]})
  const first=Promise.withResolvers()
  send.mock.mockImplementation(()=>first.promise)
  const working=advance((await post(id)).scheduledAt)
  assert.equal(send.mock.callCount(),1)
  assert.equal(send.mock.calls[0].arguments[0].id,discord)
  await grant([discord])
  await grant([discord,telegram])
  first.resolve()
  await working
  assert.equal(send.mock.callCount(),1)
  assert.equal((await post(id)).state,'sent')
  assert.deepEqual(botIds(await post(id)),[discord])
  assert.equal((await history('editor')).posts[0].deliveries[0].status,'sent')
})

test('stale queued routes fail closed at dispatch even without a cleanup pass',async t=>{
  const {discord,grant,capture,advance,post,send,db}=await fixture(t)
  await grant([discord])
  const {post:{id}}=await capture('editor')
  const before=await post(id)
  db.prepare('DELETE FROM member_destinations WHERE memberId=?').run(editorId)
  await advance(before.scheduledAt)
  assert.equal(send.mock.callCount(),0)
  const held=await post(id)
  assert.equal(held.state,'held')
  assert.deepEqual(held.deliveries,[])
  assert.equal(held.scheduledAt,null)
})

test('revocation retains independently selected owner routes on a member post',async t=>{
  const {discord,telegram,grant,capture,advance,post,edit,send,request}=await fixture(t)
  await grant([discord])
  const {post:{id},undoToken}=await capture('editorKey')
  await edit('owner',id,{targets:[discord,telegram]})
  await request('editorKey','POST','posts/'+id+'/undo',{undoToken},'denied')
  await grant([])
  assert.equal(await post(id,'editor'),undefined)
  const remaining=await post(id)
  assert.deepEqual(botIds(remaining),[telegram])
  await advance(remaining.scheduledAt)
  assert.deepEqual(send.mock.calls.map(call=>call.arguments[0].id),[telegram])
})

test('rescheduling under a member grant requires that grant through delivery',async t=>{
  const {discord,telegram,capture,grant,post,edit,advance,send}=await fixture(t)
  await grant([discord])
  const id=(await capture('owner',{targets:[discord]})).post.id
  const locked=(await capture('owner',{targets:[telegram]})).post.id
  const before=await post(locked)
  await edit('editor',id,{mode:'manual',scheduledAt:before.scheduledAt-1000})
  assert.deepEqual(await post(locked),before)
  await grant([])
  assert.equal((await post(id)).state,'held')
  await advance(before.scheduledAt)
  assert.deepEqual(send.mock.calls.map(call=>call.arguments[0].id),[telegram])
})

test('revocation following a partial failure never resends confirmed destinations',async t=>{
  const {discord,telegram,grant,post,capture,advance,send,edit}=await fixture(t)
  await grant([discord,telegram])
  const id=(await capture('editor')).post.id
  send.mock.mockImplementation(async bot=>{
    if(bot.id===telegram) throw new Error('Mock failure')
  })
  await advance((await post(id)).scheduledAt)
  assert.equal((await post(id)).state,'failed')
  await grant([discord])
  assert.equal((await post(id)).state,'sent')
  assert.deepEqual(botIds(await post(id)),[discord])
  await edit('editor',id,{mode:'auto',targets:[telegram]},'denied')
  await advance(later)
  assert.equal(send.mock.callCount(),2)
})

test('an existing pre-grant database retains owner work and holds unapproved member work',async t=>{
  const {discord,telegram,grant,post,capture,db}=await fixture(t)
  await grant([discord,telegram])
  const owned=(await capture('owner',{targets:[discord,telegram]})).post.id
  const submitted=(await capture('editor')).post.id
  const historical=(await capture('editor')).post.id
  db.prepare("UPDATE posts SET state='sent',completedAt=?,scheduledAt=NULL WHERE id=?").run(start,historical)
  db.prepare("UPDATE deliveries SET status='sent' WHERE postId=?").run(historical)
  // Reproduce the previous on-disk layout in memory only.
  db.exec(`DROP VIEW permitted_deliveries;
    DROP TABLE member_destinations;
    ALTER TABLE deliveries DROP COLUMN authorizedBy;`)
  const options={key:Buffer.alloc(32),deliveryEnabled:false,now:()=>start,send:assert.fail,check:assert.fail}
  const migrated = new Pipeline(db,options)
  assert.equal(migrated.scope(editorId).ids.size,0)
  assert.equal((await post(owned)).state,'queued')
  assert.deepEqual(botIds(await post(owned)),[discord,telegram].sort())
  assert.equal((await post(submitted)).state,'held')
  assert.deepEqual((await post(submitted)).deliveries,[])
  assert.equal((await post(historical)).state,'sent')
  assert.equal(await post(historical,'editor'),undefined)
  await grant([discord])
  assert.equal((await post(submitted)).state,'held')
  assert.deepEqual(botIds(await post(historical,'editor')),[discord])
  const reopened = new Pipeline(db,options)
  assert.deepEqual([...reopened.scope(editorId).ids],[discord])
  assert.equal(reopened.config().buffer,5)
})

test('capturing an unseen post independently cannot alter the other queue or duplicate its delivery',async t=>{
  const {discord,telegram,grant,capture,post,edit}=await fixture(t)
  await grant([discord])
  const url='https://x.com/example/status/502'
  const owner=(await capture('owner',{url,targets:[telegram]})).post.id
  const before=await post(owner)
  const editor=(await capture('editorKey',{url})).post.id
  assert.deepEqual(botIds(await post(editor)),[discord])
  assert.deepEqual(await post(owner),before)
  await edit('owner',editor,{targets:[discord,telegram]},'denied')
  await capture('editorKey',{url},'denied')
  assert.deepEqual(botIds(await post(editor)),[discord])
})

test('a member timed delivery does not reflow the next protected automatic slot',async t=>{
  const {discord,telegram,grant,capture,post,edit,advance,send}=await fixture(t)
  await grant([discord])
  const locked=(await capture('owner',{targets:[telegram]})).post.id
  const before=await post(locked)
  const memberPost=(await capture('editor',{targets:[discord]})).post.id
  await edit('editor',memberPost,{mode:'manual',scheduledAt:before.scheduledAt-1000})
  await advance(before.scheduledAt-1000)
  assert.deepEqual(await post(locked),before)
  assert.deepEqual(send.mock.calls.map(c=>c.arguments[0].id),[discord])
  await advance(before.scheduledAt)
  assert.deepEqual(send.mock.calls.map(c=>c.arguments[0].id),[discord,telegram])
})
