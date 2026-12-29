import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../server/app.js'
import { openDatabase } from '../server/runtime.js'
import * as offline from '../scripts/offline-workspace.js'

const host = '127.0.0.1:3932'
const origin = 'http://'+host
const options = {offline,origin,deliveryEnabled:false,telegramInbox:false,
  key:Buffer.alloc(32),botFetch:offline.fixtureFetch}

function memory(t) {
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  return db
}

function client(server) {
  const handler=server.listeners('request')[0]
  return async (method,url,body={},expected=200,headers={})=>{
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
      method,url,headers:{host,origin,'content-type':'application/json',...headers},
    })
    const res={setHeader(name){assert.notEqual(name.toLowerCase(),'set-cookie')},
      writeHead(status){this.status=status},end(raw){this.result=JSON.parse(raw)}}
    await handler(req,res)
    assert.equal(res.status,expected,url+' returned '+res.status)
    return res.result
  }
}

test('normal startup never inherits the offline owner or enables fixtures by request',async t=>{
  const {server}=await createApp(memory(t),{deliveryEnabled:false,botFetch:assert.fail})
  const request=client(server)
  const state=await request('GET','/api/state?offline=true')
  assert.equal(state.user,null)
  assert.equal(state.offline,undefined)
  await request('PATCH','/api/settings/highlights',{},401)
})

test('offline fixtures require loopback, no production, no delivery, no inbox and no network transport',async t=>{
  for (const incompatible of [{production:true},{demo:true},{deliveryEnabled:true},{telegramInbox:true},
    {origin:'https://example.invalid'},{botFetch:undefined}]) {
    await assert.rejects(createApp(memory(t),{...options,...incompatible}),/Offline fixtures require/)
  }
  await assert.rejects(offline.fixtureFetch('https://example.invalid/',{method:'GET'}),/Unavailable offline/)
  await assert.rejects(offline.fixtureFetch('https://discord.com/api/v10/channels/101/messages',{method:'POST'}),/Unavailable offline/)
})

test('offline mode exercises the real API, preserves existing posts and rejects account and delivery operations',async t=>{
  const db=memory(t)
  const {server,queue}=await createApp(db,options)
  await offline.seed(queue)
  const request=client(server)
  const state=await request('GET','/api/state')
  assert.equal(state.offline,true)
  assert.equal(state.demo,false)
  assert.equal(state.deliveryEnabled,false)
  assert.equal(state.telegramInbox,undefined)
  assert.equal(state.hasKey,false)
  assert.equal((await request('GET','/api/state?view=history')).offline,true)
  const source=state.bots.find(b=>b.id===state.mainBotId)
  const normal=state.posts.find(p=>!p.highlighted && p.state==='queued')
  assert.equal(source.group,'general')
  assert.deepEqual(normal.deliveries.map(d=>d.group),['bot-posts'])
  const path='/api/bots/'+source.id
  const {scanId,channels}=await request('POST',path+'/discover',{revision:source.revision,accountRevision:source.accountRevision})
  assert.ok(channels.some(c=>c.id==='103'))
  await request('POST',path+'/add',{scanId,ids:['103']})
  assert.deepEqual((await request('GET','/api/state')).posts,state.posts)
  await request('PATCH','/api/posts/'+normal.id,{highlighted:true,mainBotId:source.id,mainRevision:source.revision})
  const updated=(await request('GET','/api/state')).posts.find(p=>p.id===normal.id)
  assert.deepEqual(updated.deliveries.map(d=>d.group).sort(),['bot-posts','general'])
  for (const endpoint of ['key','setup','login','users','invites','telegram-inbox','bots','posts/'+normal.id+'/send-now']) {
    await request('POST','/api/'+endpoint,{},403)
  }
  await request('GET','/api/state',{},403,{host:'example.invalid'})
  await request('PATCH','/api/settings',{},403,{origin:'https://example.invalid'})
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_sessions').get().n,0)
  assert.equal(db.prepare("SELECT count(*) AS n FROM deliveries WHERE status='sent'").get().n,0)
})
