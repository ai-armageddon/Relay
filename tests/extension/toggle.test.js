import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../../server/app.js'

// Real request handler, sessions and keys. The database and sends are local fakes.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.UTC(2026,0,1,8)
  const {server,accounts,queue} = await createApp(db,{
    key:Buffer.alloc(32),now:()=>now,botFetch:assert.fail,send:assert.fail,
    check:async ({target})=>({name:'Fixture',group:target}),
  })
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','Owner',1,zeroblob(0),zeroblob(0)),('editor','Editor',0,zeroblob(0),zeroblob(0))`)
  const discord = await queue.connect({platform:'discord',target:'123',token:'mock'})
  const telegram = await queue.connect({platform:'telegram',target:'-456',token:'mock'})
  queue.changeAccess('editor',[discord])

  function client(user,portal=false) {
    const auth = portal ? {cookie:'relay='+accounts.newSession(user)} : {authorization:'Bearer '+accounts.issueKey(user)}
    async function request(method,path,body={},expected=200) {
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      Object.assign(req,{method,url:'/api/'+path,headers:{...auth,'content-type':'application/json'}})
      const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await server.listeners('request')[0](req,res)
      assert.equal(res.status,expected,method+' '+path)
      return res.data
    }
    return {request,add:(statusId,fields={})=>request('POST','posts',{url:'https://x.com/news/status/'+statusId,...fields}),
      saved:async expected=>(await request('GET','extension/saved',{},expected)).posts,
      remove:(post,expected)=>request('POST','extension/remove',post,expected)}
  }
  return {queue,accounts,discord,telegram,client,owner:client('owner'),editor:client('editor'),
    portal:client('owner',true),at:value=>{now=value}}
}

test('saved markers are private, match exact X IDs, and can outlive the short undo window',async t=>{
  const {owner,editor,portal,queue,accounts,at} = await fixture(t)
  const statusId = '1900000000000000001'
  const {post:{id},undoToken} = await owner.add(statusId,{url:'https://fxtwitter.com/news/status/'+statusId,text:'Private text'})
  const held = (await portal.add('2',{targets:[]})).post
  const other = (await editor.add('3')).post
  assert.deepEqual((await owner.saved()).sort((a,b)=>a.statusId.localeCompare(b.statusId)),[
    {id,statusId,removable:true},{id:held.id,statusId:'2',removable:true},
  ])
  assert.deepEqual(await editor.saved(),[{id:other.id,statusId:'3',removable:true}])
  await owner.remove({id:other.id,statusId:'3'},409)
  await editor.remove({id,statusId},409)
  await owner.remove({id,statusId:'2'},409)
  await owner.remove({id,statusId:1},400)
  await owner.remove({id:null,statusId},400)
  at(queue.post(id).undoUntil+1)
  await owner.request('POST','posts/'+id+'/undo',{undoToken},409)
  assert.deepEqual(await owner.remove({id,statusId}),{})
  const event = accounts.activity().events[0]
  assert.equal(event.action,'post.removed')
  assert.equal(event.detail.postId,id)
  assert.equal(event.source,'extension')
  await owner.remove({id:held.id,statusId:'2'})
  assert.deepEqual(await owner.saved(),[])
  const replacement = (await owner.add(statusId)).post
  await owner.remove({id,statusId},409)
  assert.deepEqual(await owner.saved(),[{id:replacement.id,statusId,removable:true}])
})

test('the toggle is key-only and honors rotation and revocation on every request',async t=>{
  const {portal,owner,client,accounts} = await fixture(t)
  const {post:{id}} = await owner.add('42')
  const marker = {id,statusId:'42'}
  await portal.saved(404)
  await portal.remove(marker,404)
  await owner.request('GET','state',{},403)
  await owner.request('DELETE','posts/'+id,{},403)
  const next = client('owner')
  await owner.saved(401)
  await owner.remove(marker,401)
  assert.deepEqual(await next.saved(),[{...marker,removable:true}])
  accounts.revokeKey('owner')
  await next.remove(marker,401)
})

test('a new route, authorization, or second visible capture cannot be deleted via stale markers',async t=>{
  const {queue,editor,discord,telegram} = await fixture(t)
  const {post:{id}} = await editor.add('123')
  const marker = {id,statusId:'123'}
  queue.edit(id,{targets:[discord,telegram]},'owner')
  assert.deepEqual(await editor.saved(),[{...marker,removable:false}])
  await editor.remove(marker,409)
  queue.changeAccess('editor',[discord,telegram])
  assert.deepEqual(await editor.saved(),[{...marker,removable:false}])
  await editor.remove(marker,409)
  queue.edit(id,{targets:[telegram]},'owner')
  queue.changeAccess('editor',[discord])
  assert.deepEqual(await editor.saved(),[])
  const second = (await editor.add('123')).post
  queue.changeAccess('editor',[discord,telegram])
  const items = await editor.saved()
  assert.equal(items.length,1)
  assert.equal(items[0].removable,false)
  await editor.remove({id:second.id,statusId:'123'},409)
  assert.equal(queue.post(second.id).state,'queued')
})

test('delivery in progress, failed work and receipts cannot be removed, even on retry',async t=>{
  const {queue,owner,at,telegram} = await fixture(t)
  const {post:{id}} = await owner.add('777')
  const marker = {id,statusId:'777'}
  at(queue.post(id).scheduledAt)
  const inFlight = Promise.withResolvers()
  queue.send = async bot=>{
    if (bot.id===telegram) throw new Error('Mock send failed')
    await inFlight.promise
  }
  const tick = queue.tick()
  assert.equal(queue.post(id).state,'sending')
  assert.deepEqual(await owner.saved(),[{...marker,removable:false}])
  await owner.remove(marker,409)
  inFlight.resolve()
  await tick
  assert.equal(queue.post(id).state,'failed')
  await owner.remove(marker,409)
  queue.edit(id,{mode:'auto'},'owner')
  assert.deepEqual(await owner.saved(),[{...marker,removable:false}])
  await owner.remove(marker,409)
  queue.send = async ()=>{}
  at(queue.post(id).scheduledAt)
  await queue.tick()
  assert.equal(queue.post(id).state,'sent')
  assert.deepEqual(await owner.saved(),[])
  await owner.remove(marker,409)
})

test('removing from X redistributes the remaining daily schedule',async t=>{
  const {queue,owner} = await fixture(t)
  queue.settings({daily:{start:'09:00',end:'17:00',timeZone:'UTC'}})
  const ids = []
  for (const statusId of ['1','2','3']) ids.push((await owner.add(statusId)).post.id)
  const times = ()=>ids.map(id=>new Date(queue.post(id).scheduledAt).getUTCHours())
  assert.deepEqual(times(),[9,13,17])
  await owner.remove({id:ids.pop(),statusId:'3'})
  assert.deepEqual(times(),[9,17])
})

test('portal deletion immediately permits re-adding the same X status, including via FXTwitter',async t=>{
  const {owner,portal,editor,queue} = await fixture(t)
  const statusId = '2136518806977798220'
  for (const actor of [owner,editor]) {
    const old = (await actor.add(statusId)).post
    await portal.request('DELETE','posts/'+old.id)
    assert.deepEqual(await actor.saved(),[])
    const next = (await actor.add(statusId,{url:'https://fxtwitter.com/news/status/'+statusId})).post
    assert.notEqual(next.id,old.id)
    await actor.remove({id:old.id,statusId},409)
    assert.deepEqual(await actor.saved(),[{id:next.id,statusId,removable:true}])
    assert.equal(queue.list(queue.scope('owner')).length,1)
    await portal.request('DELETE','posts/'+next.id)
  }
})

test('a shared post visible only in History does not block a new capture after removal',async t=>{
  const {owner,editor,portal,queue,at,telegram} = await fixture(t)
  const statusId = '1900000000000000001'
  const previous = (await owner.add(statusId)).post
  queue.send = async bot=>{ if (bot.id===telegram) throw new Error('Private destination failed') }
  at(queue.post(previous.id).scheduledAt)
  await queue.tick()
  assert.equal(queue.post(previous.id).state,'failed')
  assert.deepEqual(queue.list(queue.scope('editor')),[])
  const saved = (await editor.add(statusId)).post
  await portal.request('DELETE','posts/'+saved.id)
  const recaptured = (await editor.add(statusId)).post
  assert.deepEqual(await editor.saved(),[{id:recaptured.id,statusId,removable:true}])
  await editor.request('POST','posts',{url:'https://x.com/news/status/'+statusId},409)
  assert.equal(queue.post(previous.id).state,'failed')
})
