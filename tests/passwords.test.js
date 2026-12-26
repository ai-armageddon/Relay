import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'
import { openDatabase, openState } from '../server/runtime.js'

const origin = 'https://relay-test.invalid'
const ownerPassword = 'synthetic owner secret'
const password = 'synthetic member passphrase'
const replacement = 'replacement synthetic phrase'
const day = 86400000
const recover = fileURLToPath(new URL('../server/recover.js', import.meta.url))

// No listener, disk database, live accounts or provider traffic. Requests enter
// the real HTTP handler with synthetic cookies and in-memory credentials.
async function fixture(t, demo = false) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const options = {key:Buffer.alloc(32),demo,origin:demo ? undefined : origin,setupCode:'test-code',deliveryEnabled:false,
    check:async ({target})=>({name:'Fixture bot',group:'Room '+target}),
    send:async()=>assert.fail('Delivery must never run'),botFetch:()=>assert.fail('No provider traffic')}
  const {server,accounts,queue} = await createApp(db,options)
  const host = demo ? 'localhost:3912' : 'relay-test.invalid'
  let address = 0
  function client(key) {
    let cookie = ''
    const ip = '192.0.2.'+(++address)
    return async (method,path,body={},expected=200) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      const headers = {host,origin:demo ? 'http://'+host : origin,'content-type':'application/json',cookie}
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
  if (demo) return {db,accounts,owner,client}
  await owner('POST','setup',{code:'test-code',username:'Owner',password:ownerPassword})
  const discord = await queue.connect({platform:'discord',target:'101',token:'inert-discord-token'})
  const telegram = await queue.connect({platform:'telegram',target:'-303',token:'inert-telegram-token'})
  const ids = Object.fromEntries(accounts.list().map(a=>[a.username,a.id]))
  return {db,accounts,owner,client,discord,telegram,ownerId:ids.Owner}
}

async function member(owner, client, botIds) {
  await owner('POST','users',{username:'member',password,botIds})
  const id = (await owner('GET','state')).users.find(u=>u.username==='member').id
  const signedIn = client()
  await signedIn('POST','login',{username:'member',password})
  return {id,signedIn}
}

test('changing a password keeps the current session and signs out every other one',async t=>{
  const {db,owner,client,ownerId} = await fixture(t)
  const laptop = client(), phone = client()
  await laptop('POST','login',{username:'Owner',password:ownerPassword})
  await phone('POST','login',{username:'Owner',password:ownerPassword})
  await client()('POST','password',{currentPassword:ownerPassword,newPassword:replacement},401)
  await owner('POST','password',{currentPassword:'not the password',newPassword:replacement},401)
  await owner('POST','password',{currentPassword:ownerPassword,newPassword:'short'},400)
  assert.deepEqual(await owner('POST','password',{currentPassword:ownerPassword,newPassword:replacement}),{})
  assert.equal((await owner('GET','state')).user.username,'Owner')
  assert.equal((await laptop('GET','state')).user,null)
  assert.equal((await phone('GET','state')).user,null)
  await client()('POST','login',{username:'Owner',password:ownerPassword},401)
  await client()('POST','login',{username:'Owner',password:replacement})
  const wrong = await owner('POST','password',{currentPassword:ownerPassword,newPassword:'another replacement'},null)
  assert.equal(wrong.status,401)
  assert.equal(wrong.data.error,'Your current password is incorrect.')
  const events = (await owner('GET','activity')).events.filter(e=>e.action==='account.password-changed')
  assert.deepEqual(events.map(e=>[e.actorId,e.source,e.detail]),[[ownerId,'portal',{}]])
  const audit = JSON.stringify(db.prepare('SELECT * FROM activity').all())
  for (const secret of [ownerPassword,replacement]) assert.ok(!audit.includes(secret))
})

test('extension keys and the shared demo login cannot change passwords',async t=>{
  const {owner,client} = await fixture(t)
  const {key} = await owner('POST','key')
  const refused = await client(key)('POST','password',{currentPassword:ownerPassword,newPassword:replacement},403)
  assert.equal(refused.error,'Sign in to the portal for this action.')
  const demo = await fixture(t,true)
  await demo.owner('POST','login',{username:'Alex',password:'relay-local-demo'})
  const blocked = await demo.owner('POST','password',{currentPassword:'relay-local-demo',newPassword:replacement},403)
  assert.equal(blocked.error,'The demo account password can’t be changed.')
  await demo.client()('POST','login',{username:'Alex',password:'relay-local-demo'})
})

test('reset links are owner-only, single-use, expire after a day and replace earlier links',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)})
  const {db,owner,client,discord,ownerId} = await fixture(t)
  const {id,signedIn} = await member(owner,client,[discord])
  await signedIn('POST','users/'+id+'/reset',{},403)
  await signedIn('POST','users/'+ownerId+'/reset',{},403)
  const self = await owner('POST','users/'+ownerId+'/reset',{},403)
  assert.equal(self.error,'Use Change password for your own login.')
  await owner('POST','users/'+'0'.repeat(8)+'-0000-0000-0000-'+'0'.repeat(12)+'/reset',{},404)
  const missing = await owner('DELETE','users/'+id+'/reset',{},404)
  assert.equal(missing.error,'No active reset link.')

  const first = await owner('POST','users/'+id+'/reset')
  assert.match(first.token,/^[A-Za-z0-9_-]{43}$/)
  assert.equal(first.expiresAt,Date.now()+day)
  assert.equal(db.prepare('SELECT length(digest) AS size FROM password_resets').get().size,32)
  let state = await owner('GET','state')
  assert.deepEqual(state.resets,[{id:first.id,userId:id,createdAt:Date.now(),expiresAt:first.expiresAt}])
  assert.ok(!JSON.stringify(state).includes(first.token))
  assert.equal((await signedIn('GET','state')).resets,undefined)

  t.mock.timers.tick(1000)
  const second = await owner('POST','users/'+id+'/reset')
  assert.deepEqual((await owner('GET','state')).resets.map(r=>r.id),[second.id])
  const stale = await client()('POST','password-reset/redeem',{token:first.token,password:replacement},410)
  assert.equal(stale.error,'This reset link is invalid, expired or already used. Ask the owner for a new one.')
  await client()('POST','password-reset/redeem',{token:'invalid',password:replacement},410)
  await client()('POST','password-reset/redeem',{token:second.token,password:'short'},400)
  await owner('DELETE','users/'+id+'/reset')
  await client()('POST','password-reset/redeem',{token:second.token,password:replacement},410)
  assert.deepEqual((await owner('GET','state')).resets,[])

  const expiring = await owner('POST','users/'+id+'/reset')
  t.mock.timers.tick(day)
  await client()('POST','password-reset/redeem',{token:expiring.token,password:replacement},410)
  assert.deepEqual((await owner('GET','state')).resets,[])

  const valid = await owner('POST','users/'+id+'/reset')
  const browser = client()
  assert.deepEqual(await browser('POST','password-reset/redeem',{token:valid.token,password:replacement}),{})
  assert.equal((await browser('GET','state')).user.username,'member')
  await client()('POST','password-reset/redeem',{token:valid.token,password:'yet another phrase'},410)
  await client()('POST','login',{username:'member',password},401)
  await client()('POST','login',{username:'member',password:replacement})

  const audit = await owner('GET','activity')
  assert.deepEqual(audit.events.filter(e=>e.action.startsWith('member.reset')).map(e=>[e.action,e.detail.resetId]).reverse(),[
    ['member.reset-created',first.id],['member.reset-created',second.id],['member.reset-revoked',second.id],
    ['member.reset-created',expiring.id],['member.reset-created',valid.id]])
  assert.ok(audit.events.every(e=>!e.action.startsWith('member.reset') || e.detail.member==='member'))
  const redeemed = audit.events.find(e=>e.action==='account.password-reset')
  assert.deepEqual([redeemed.actorId,redeemed.username,redeemed.source,redeemed.detail],[id,'member','portal',{resetId:valid.id}])
  for (const secret of [first.token,second.token,valid.token,replacement]) assert.ok(!JSON.stringify(audit).includes(secret))
})

test('redeeming a reset link signs out old sessions and keeps grants, queued work and the extension key',async t=>{
  const {db,owner,client,discord,telegram} = await fixture(t)
  const {id,signedIn} = await member(owner,client,[discord])
  const {key} = await signedIn('POST','key')
  const extension = client(key)
  const {post} = await extension('POST','posts',{url:'https://x.com/fixture/status/123',text:'fixture content'})
  await owner('POST','posts',{url:'https://x.com/fixture/status/456',targets:[discord,telegram]})
  const snapshot = () => ({
    grants:db.prepare('SELECT * FROM member_destinations ORDER BY memberId,botId').all(),
    deliveries:db.prepare('SELECT * FROM deliveries ORDER BY postId,botId').all(),
    posts:db.prepare('SELECT * FROM posts ORDER BY id').all(),
    key:db.prepare('SELECT extension_hash FROM accounts WHERE id=?').get(id),
  })
  const before = snapshot()
  assert.equal(before.deliveries.filter(d=>d.postId===post.id).length,1)
  const {token} = await owner('POST','users/'+id+'/reset')
  await signedIn('POST','password-reset/redeem',{token,password:replacement},409)
  const fresh = client()
  await fresh('POST','password-reset/redeem',{token,password:replacement})
  assert.deepEqual(snapshot(),before)
  assert.equal((await signedIn('GET','state')).user,null)
  assert.deepEqual((await fresh('GET','state')).bots.map(b=>b.id),[discord])
  assert.equal((await extension('GET','extension')).username,'member')
  assert.equal((await owner('GET','state')).user.username,'Owner')
})

test('password changes and reset redemption share the login rate limit',async t=>{
  const {owner,client} = await fixture(t)
  for (let i=0;i<14;i++) await owner('POST','login',{username:'Owner',password:'short'},401)
  await owner('POST','password',{currentPassword:'not the password',newPassword:replacement},401)
  const limited = await owner('POST','password',{currentPassword:ownerPassword,newPassword:replacement},429)
  assert.equal(limited.error,'Too many attempts. Wait a minute and try again.')
  await owner('POST','login',{username:'Owner',password:ownerPassword},429)
  const guesser = client()
  for (let i=0;i<15;i++) await guesser('POST','password-reset/redeem',{token:'A'.repeat(43),password:replacement},410)
  await guesser('POST','password-reset/redeem',{token:'A'.repeat(43),password:replacement},429)
  await guesser('POST','login',{username:'Owner',password:ownerPassword},429)
})

async function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(),'relay-recover-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const {db,key} = openState({dir,initialize:true,demo:false,production:false})
  const {accounts} = await createApp(db,{key,deliveryEnabled:false})
  const admin = await accounts.create('Owner',ownerPassword,{firstOnly:true})
  await accounts.create('member',password)
  const {session} = await accounts.login('Owner',ownerPassword)
  db.close()
  return {dir,admin,session}
}

function run(dir,args,input) {
  const env = {...process.env,DATA_DIR:dir}
  delete env.NODE_ENV
  return spawnSync(process.execPath,['--no-warnings',recover,...args],{env,input,encoding:'utf8',timeout:20000})
}

test('the recovery command resets any login offline, signs it out and never echoes the password',async t=>{
  const {dir,admin,session} = await workspace(t)
  const result = run(dir,['owner'],replacement+'\nignored second line\n')
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stdout,'Password updated for Owner. Their sessions were signed out.\n')
  assert.ok(!(result.stdout+result.stderr).includes(replacement))
  assert.equal(run(dir,['missing'],replacement+'\n').status,1)
  const short = run(dir,['member'],'short\n')
  assert.equal(short.status,1)
  assert.match(short.stderr,/10–256 characters/)
  for (const args of [[],['--demo'],['owner','--demo'],['owner','extra']]) {
    const refused = run(dir,args,replacement+'\n')
    assert.equal(refused.status,1)
    assert.equal(refused.stdout,'')
  }
  const {db,key} = openState({dir,initialize:false,demo:false,production:false})
  t.after(()=>db.close())
  const {accounts} = await createApp(db,{key,deliveryEnabled:false})
  assert.equal(accounts.session(session),null)
  await assert.rejects(accounts.login('Owner',ownerPassword),{status:401})
  assert.equal((await accounts.login('Owner',replacement)).user.id,admin.id)
  await accounts.login('member',password)
  const events = accounts.activity().events.filter(e=>e.action==='account.password-reset')
  assert.deepEqual(events.map(e=>[e.actorId,e.source,e.detail]),[[admin.id,'server',{}]])
})

test('the recovery command refuses a running workspace and never initializes state',async t=>{
  const {dir} = await workspace(t)
  const held = openDatabase(join(dir,'relay.sqlite'))
  const busy = run(dir,['Owner'],replacement+'\n')
  held.close()
  assert.equal(busy.status,1)
  assert.equal(busy.stderr,'Stop Relay before resetting a password.\n')
  const empty = mkdtempSync(join(tmpdir(),'relay-recover-empty-'))
  t.after(()=>rmSync(empty,{recursive:true,force:true}))
  const none = run(empty,['Owner'],replacement+'\n')
  assert.equal(none.status,1)
  assert.match(none.stderr,/No Relay state/)
  assert.ok(!existsSync(join(empty,'relay.sqlite')) && !existsSync(join(empty,'bot.key')))
})
