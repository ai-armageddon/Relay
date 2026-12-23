import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const origin = 'https://relay-test.invalid'
const password = 'synthetic member passphrase'
const day = 86400000

// No listener, disk database, live accounts or provider traffic. Requests enter
// the real HTTP handler with synthetic cookies and in-memory credentials.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const options = {key:Buffer.alloc(32),origin,setupCode:'test-code',deliveryEnabled:false,
    check:async ({target})=>({name:'Fixture bot',group:'Room '+target}),
    send:async()=>assert.fail('Delivery must never run'),botFetch:()=>assert.fail('No provider traffic')}
  let {server,accounts,queue} = await createApp(db,options)
  let address = 0
  function client(key) {
    let cookie = ''
    const ip = '192.0.2.'+(++address)
    return async (method,path,body={},expected=200) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      const headers = {host:'relay-test.invalid',origin,'content-type':'application/json',cookie}
      if (key) headers.authorization = 'Bearer '+key
      Object.assign(req,{method,url:'/api/'+path,headers,socket:{remoteAddress:ip}})
      const res = {setHeader(name,value){if (name==='Set-Cookie') cookie=value.split(';')[0]},
        writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await server.listeners('request')[0](req,res)
      if (expected !== null) assert.equal(res.status,expected,method+' '+path+': '+JSON.stringify(res.data))
      return expected === null ? res : res.data
    }
  }
  const owner = client()
  await owner('POST','setup',{code:'test-code',username:'Owner',password:'synthetic owner secret'})
  const discord = await queue.connect({platform:'discord',target:'101',token:'inert-discord-token'})
  const second = await queue.connect({platform:'discord',target:'202',token:'inert-second-token'})
  const telegram = await queue.connect({platform:'telegram',target:'-303',token:'inert-telegram-token'})
  return {db,accounts,owner,client,discord,second,telegram,reopen:async()=>{
    ({server,accounts,queue}=await createApp(db,options))
  }}
}

test('an invited member chooses credentials, gets only the selected channel, and leaves owner-only activity',async t=>{
  const {db,owner,client,discord,second,telegram,reopen} = await fixture(t)
  const invitee = client()
  await invitee('POST','invites',{botIds:[discord]},401)
  await owner('POST','invites',{botIds:[discord,discord]},400)
  await owner('POST','invites',{botIds:['invalid']},400)
  const invite = await owner('POST','invites',{botIds:[discord]})
  assert.match(invite.token,/^[A-Za-z0-9_-]{43}$/)
  assert.equal(invite.expiresAt-Date.now()>6*day,true)
  const pending = await owner('GET','state')
  assert.deepEqual(pending.invites.map(i=>[i.id,i.botIds]),[[invite.id,[discord]]])
  assert.ok(!JSON.stringify(pending).includes(invite.token))
  assert.equal(db.prepare('SELECT length(digest) AS size FROM invites').get().size,32)
  await owner('POST','invites/redeem',{token:invite.token,username:'Another',password},409)
  await invitee('POST','invites/redeem',{token:invite.token,username:'owner',password},409)
  await invitee('POST','invites/redeem',{token:invite.token,username:'new-member',password:'short'},400)
  await invitee('POST','invites/redeem',{token:invite.token,username:'new-member',password,admin:true,botIds:[telegram]})
  const state = await invitee('GET','state')
  assert.equal(state.user.username,'new-member')
  assert.equal(state.user.admin,false)
  assert.deepEqual(state.bots.map(b=>b.id),[discord])
  assert.deepEqual(state.users,[])
  assert.equal(state.invites,undefined)
  assert.equal(state.activity,undefined)
  assert.deepEqual((await owner('GET','state')).invites,[])
  await client()('POST','invites/redeem',{token:invite.token,username:'replay',password},410)
  await invitee('GET','activity',{},403)
  await invitee('POST','invites',{botIds:[telegram]},403)
  await invitee('PATCH','users/'+state.user.id+'/access',{botIds:[telegram]},403)
  await invitee('POST','posts',{url:'https://x.com/fixture/status/123',targets:[second]},403)
  await invitee('POST','posts',{url:'https://x.com/fixture/status/123',targets:[telegram]},403)
  const {key} = await invitee('POST','key')
  const extension = client(key)
  await extension('POST','invites',{botIds:[]},403)
  await extension('GET','activity',{},403)
  const {post,undoToken} = await extension('POST','posts',{url:'https://x.com/fixture/status/123',text:'fixture content'})
  await invitee('PATCH','posts/'+post.id,{targets:[telegram]},403)
  await invitee('PATCH','posts/'+post.id,{mode:'hold'})
  await invitee('DELETE','posts/'+post.id)
  await owner('PATCH','users/'+state.user.id+'/access',{botIds:[telegram]})
  assert.deepEqual((await invitee('GET','state')).bots.map(b=>b.id),[telegram])
  await invitee('POST','logout')
  await invitee('POST','login',{username:'NEW-MEMBER',password})
  await owner('DELETE','users/'+state.user.id)
  assert.equal((await invitee('GET','state')).user,null)
  await extension('GET','extension',{},401)
  await reopen()
  const audit = await owner('GET','activity')
  const memberEvents = audit.events.filter(e=>e.actorId===state.user.id)
  assert.deepEqual(memberEvents.map(e=>e.action),['account.login','account.logout','post.removed','post.updated','post.added','key.issued','invite.accepted'])
  assert.equal(memberEvents.find(e=>e.action==='post.added').source,'extension')
  assert.deepEqual(memberEvents.find(e=>e.action==='post.added').detail.destinations.map(d=>d.id),[discord])
  assert.ok(audit.events.some(e=>e.action==='member.removed' && e.detail.member==='new-member'))
  for (const secret of [invite.token,password,key,undoToken,'fixture content','inert-discord-token','synthetic owner secret']) {
    assert.ok(!JSON.stringify(audit).includes(secret))
  }
})

test('expiry, revocation, concurrent claims, and disconnection cannot grant unintended access',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)})
  const {owner,client,discord,telegram,reopen} = await fixture(t)
  const revoked = await owner('POST','invites',{botIds:[telegram]})
  await owner('DELETE','invites/'+revoked.id)
  await client()('POST','invites/redeem',{token:revoked.token,username:'revoked',password},410)
  const expired = await owner('POST','invites',{botIds:[discord]})
  t.mock.timers.tick(7*day)
  await client()('POST','invites/redeem',{token:expired.token,username:'expired',password},410)
  await client()('POST','invites/redeem',{token:'invalid',username:'invalid',password},410)
  const active = await owner('POST','invites',{botIds:[discord,telegram]})
  await owner('DELETE','bots/'+telegram)
  await reopen()
  const a=client(), b=client()
  const results=await Promise.all([a('POST','invites/redeem',{token:active.token,username:'claim-one',password},null),
    b('POST','invites/redeem',{token:active.token,username:'claim-two',password},null)])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,410])
  const winner=results[0].status===200 ? a:b
  assert.deepEqual((await winner('GET','state')).bots.map(d=>d.id),[discord])
  assert.equal((await owner('GET','state')).users.length,2)
  assert.deepEqual((await owner('GET','state')).invites,[])
})

test('activity pages are owner-only, ordered, bounded, and do not overlap',async t=>{
  const {owner,accounts,client} = await fixture(t)
  const actor = accounts.list()[0]
  for (let i=0;i<205;i++) accounts.record(actor,'fixture',{index:i})
  const recent=await owner('GET','activity')
  const older=await owner('GET','activity?before='+recent.next)
  const oldest=await owner('GET','activity?before='+older.next)
  assert.equal(recent.events.length,100)
  assert.equal(older.events.length,100)
  assert.equal(oldest.events.length,6)
  assert.equal(oldest.next,null)
  const ids=[...recent.events,...older.events,...oldest.events].map(e=>e.id)
  assert.equal(new Set(ids).size,206)
  assert.deepEqual(ids,[...ids].sort((a,b)=>b-a))
  await owner('GET','activity?before=0',{},400)
  await client()('GET','activity',{},401)
})
