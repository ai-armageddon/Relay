import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { Accounts } from '../server/accounts.js'
import { createApp } from '../server/app.js'

const discord = {platform:'discord', token:'synthetic.discord.token', target:'101'}
const channels = [
  {id:'101', name:'general', type:0},
  {id:'1234567890123456789', name:'news', type:5},
  {id:'103', name:'events', type:0},
].map(c => ({...c, guild_id:'900', topic:'private fixture data'}))
const news = channels[1].id
const revisions = ({revision,accountRevision}) => ({revision,accountRevision})
const scan = bot => 'bots/'+bot.id+'/discover'
const add = bot => 'bots/'+bot.id+'/add'

// Exercise the request handler and the Discord adapter without a listener, live tokens or a worker.
async function fixture(t, demo=false) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  new Accounts(db)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES
    ('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Member',0,zeroblob(0),zeroblob(0))`)
  const calls = []
  const provider = {
    'users/@me':{bot:true, id:'12', username:'publisher'},
    'channels/101':channels[0],
    'guilds/900/channels':channels,
  }
  async function botFetch(url,options) {
    const prefix = 'https://discord.com/api/v10/'
    const path = url.slice(prefix.length)
    calls.push(path)
    assert.ok(url.startsWith(prefix) && Object.hasOwn(provider,path))
    assert.equal(options.headers.Authorization,'Bot '+discord.token)
    return Response.json(provider[path])
  }
  let now = Date.now()
  const {server,queue,accounts} = await createApp(db,{demo,botFetch,
    key:Buffer.alloc(32),deliveryEnabled:false,now:()=>now})
  const sessions = {owner:accounts.newSession('owner'),member:accounts.newSession('member')}
  const key = accounts.issueKey('owner')
  async function request(path,body,expected=200,actor='owner') {
    const headers = {host:'localhost:3912','content-type':'application/json'}
    if (actor==='extension') headers.authorization='Bearer '+key
    else if (sessions[actor]) headers.cookie=(demo ? 'relay_demo=' : 'relay=')+sessions[actor]
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body ?? {}))]),
      {method:body ? 'POST' : 'GET',headers,url:'/api/'+path})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.raw=raw}}
    await server.listeners('request')[0](req,res)
    for (const marker of [discord.token,'private fixture data']) assert.ok(!res.raw.includes(marker))
    if (expected==='denied') assert.ok(res.status>=400 && res.status<500,path+' returned '+res.status)
    else assert.equal(res.status,expected,path+' returned '+res.raw)
    return JSON.parse(res.raw)
  }
  async function connect(config) {
    const {botId} = await request('bots',config)
    const bot = queue.bots().find(b=>b.id===botId)
    assert.ok(bot)
    calls.length = 0
    return bot
  }
  return {request,connect,queue,provider,calls,advance:ms=>{now+=ms}}
}

test('only owner sessions can discover and add destinations, and demo mode never scans',async t=>{
  const {connect,request,calls,queue} = await fixture(t)
  const bot = await connect(discord)
  queue.changeAccess('member',[bot.id])
  for (const [actor,status] of [['anonymous',401],['member',403],['extension',403]]) {
    await request(scan(bot),revisions(bot),status,actor)
    await request(add(bot),{scanId:'missing',ids:[news]},status,actor)
  }
  await request(scan(bot),{...revisions(bot),guildId:'800'},400)
  assert.deepEqual(calls,[])
  const demo = await fixture(t,true)
  const sample = await demo.connect(discord)
  await demo.request(scan(sample),revisions(sample),403)
  await demo.request(add(sample),{scanId:'missing',ids:[news]},403)
  assert.deepEqual(demo.calls,[])
})

test('Discord scan is read-only and adding selected channels reuses the saved account without expanding grants or queued posts',async t=>{
  const {connect,request,calls,queue} = await fixture(t)
  const source = await connect(discord)
  queue.changeAccess('member',[source.id])
  await request('posts',{url:'https://example.org/queued'})
  const before = await request('state')
  const result = await request(scan(source),revisions(source))
  assert.ok(result.scanId)
  assert.equal(result.guildId,'900')
  assert.ok(result.channels.some(c=>c.id===news && c.name==='news'))
  assert.deepEqual(await request('state'),before)
  calls.length = 0
  const selection = {scanId:result.scanId,ids:[news,'103']}
  const {botIds} = await request(add(source),selection)
  assert.equal(new Set(botIds).size,2)
  const after = await request('state')
  const added = after.bots.filter(b=>botIds.includes(b.id))
  assert.deepEqual(added.map(b=>b.target).sort(),['103',news])
  assert.ok(added.every(b=>b.accountId===source.accountId))
  assert.equal(added.find(b=>b.target===news).group,'news')
  assert.ok(added.every(b=>after.activity.events.some(e=>e.action==='destination.connected' && e.detail.botId===b.id)))
  assert.deepEqual(after.posts,before.posts)
  assert.ok(!JSON.stringify(after).includes(result.scanId))
  const member = await request('state',null,200,'member')
  assert.deepEqual(member.bots.map(b=>b.id),[source.id])
  await request(add(source),selection,'denied')
  assert.deepEqual(calls,[])
})

test('an expired scan or an account change invalidates the selection',async t=>{
  const {connect,request,queue,advance} = await fixture(t)
  const bot = await connect(discord)
  const first = await request(scan(bot),revisions(bot))
  advance(60*60_000)
  await request(add(bot),{scanId:first.scanId,ids:[news]},'denied')
  const second = await request(scan(bot),revisions(bot))
  await queue.destinations.editAccount(bot.accountId,{name:'Updated',accountRevision:bot.accountRevision})
  await request(add(bot),{scanId:second.scanId,ids:[news]},'denied')
  await request(scan(bot),revisions(bot),'denied')
  assert.equal(queue.bots().length,1)
})
