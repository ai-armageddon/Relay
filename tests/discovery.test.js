import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { Accounts } from '../server/accounts.js'
import { createApp } from '../server/app.js'

const discord = {platform:'discord', token:'synthetic.discord.token', target:'101'}
const telegram = {platform:'telegram', token:'1234:synthetic_token', target:'-1001234567890'}
const forum = {id:Number(telegram.target), type:'supergroup', is_forum:true, title:'Forum'}
const channels = [
  {id:'101', name:'general', type:0},
  {id:'1234567890123456789', name:'news', type:5},
  {id:'103', name:'events', type:0},
].map(c => ({...c, guild_id:'900', topic:'private fixture data'}))
const news = channels[1].id
const topic = (id, event) => ({message:{
  chat:forum, message_id:id, message_thread_id:id, is_topic_message:true, text:'private fixture data', ...event,
}})
const revisions = ({revision,accountRevision}) => ({revision,accountRevision})
const scan = bot => 'bots/'+bot.id+'/discover'
const add = bot => 'bots/'+bot.id+'/add'

// Exercise the request handler and both provider adapters without a listener, live tokens or a worker.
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
    'guilds/900':{id:'900',name:'Studio server',description:'private fixture data'},
    'guilds/900/channels':channels,
    getMe:{is_bot:true, id:1234, username:'relay_bot'},
    getChat:forum,
    getWebhookInfo:{url:''},
    getUpdates:[
      topic(41,{forum_topic_created:{name:'Design'}}), topic(42,{forum_topic_created:{name:'Launches'}}),
      topic(43,{forum_topic_closed:{}}),
    ],
  }
  async function botFetch(url,options) {
    const dc = url.startsWith('https://discord.com/api/v10/')
    const prefix = dc ? 'https://discord.com/api/v10/' : 'https://api.telegram.org/bot'+telegram.token+'/'
    const path = url.slice(prefix.length)
    calls.push(path)
    assert.ok(url.startsWith(prefix) && Object.hasOwn(provider,path))
    if (dc) assert.equal(options.headers.Authorization,'Bot '+discord.token)
    const result = typeof provider[path]==='function' ? provider[path](JSON.parse(options.body)) : await provider[path]
    return Response.json(dc ? result : {ok:true,result})
  }
  let now = Date.now()
  const {server,queue,accounts} = await createApp(db,{demo,botFetch,telegramInbox:true,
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
    for (const marker of [discord.token,telegram.token,'private fixture data']) assert.ok(!res.raw.includes(marker))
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
  assert.equal(result.guildName,'Studio server')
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
  assert.ok(after.bots.every(b=>b.guildId==='900' && b.guildName==='Studio server'))
  assert.equal(added.find(b=>b.target===news).group,'news')
  assert.ok(added.every(b=>after.activity.events.some(e=>e.action==='destination.connected' && e.detail.botId===b.id)))
  assert.deepEqual(after.posts,before.posts)
  assert.ok(!JSON.stringify(after).includes(result.scanId))
  const member = await request('state',null,200,'member')
  assert.deepEqual(member.bots.map(b=>b.id),[source.id])
  assert.ok(!JSON.stringify(member).includes('Studio server') && !('guildId' in member.bots[0]))
  await request(add(source),selection,'denied')
  assert.deepEqual(calls,[])
})

test('old channels can be identified by the owner without touching limits, grants or other servers',async t=>{
  const {queue,connect,request,provider,calls}=await fixture(t)
  provider['channels/103']=channels[2]
  provider['channels/104']={id:'104',type:0,guild_id:'901',name:'other'}
  const anchor=await connect(discord)
  const chat=await connect(telegram)
  const events=await connect({...discord,target:'103'})
  const other=await connect({...discord,target:'104'})
  assert.equal(anchor.guildId,'900')
  assert.equal(other.guildId,'901')
  assert.equal(other.accountId,anchor.accountId)
  queue.changeAccess('member',[anchor.id])
  queue.channels.configure({timeZone:'UTC',previousTimeZone:queue.channels.zone(),limits:queue.bots().map(b=>({
    id:b.id,revision:b.revision,previousLimit:null,limit:b.id===events.id?6:null
  }))},'owner')
  // Recreate the earlier schema with only channel and bot labels.
  queue.db.exec('ALTER TABLE bots DROP COLUMN guildId; DROP TABLE discord_guilds')
  queue.atomic(()=>queue.destinations.migrate())
  const before=await request('state')
  assert.ok(before.bots.every(b=>b.guildId===null))
  const source=before.bots.find(b=>b.id===anchor.id)
  const path='bots/'+source.id+'/server'
  for (const actor of ['member','extension','anonymous']) await request(path,revisions(source),'denied',actor)
  await request(path,{...revisions(source),guildId:'901'},400)
  await request('bots/'+chat.id+'/server',revisions(chat),400)
  assert.deepEqual(calls,[])
  assert.deepEqual(await request(path,revisions(source)),{guildId:'900',guildName:'Studio server'})
  assert.deepEqual(calls,['channels/101','guilds/900/channels','guilds/900'])
  calls.length=0
  const after=await request('state')
  for (const row of before.bots) {
    const grouped=[source.id,events.id].includes(row.id)
    assert.deepEqual(after.bots.find(b=>b.id===row.id),grouped ? {...row,guildId:'900',guildName:'Studio server'} : row)
  }
  assert.deepEqual(after.users,before.users)
  assert.deepEqual(after.posts,before.posts)
  queue.atomic(()=>queue.destinations.migrate())
  assert.equal(queue.bots().find(b=>b.id===events.id).guildName,'Studio server')
  assert.deepEqual(calls,[])
  provider['channels/105']={...provider['channels/104'],id:'105'}
  await queue.destinations.editRoute(events.id,{...after.bots.find(b=>b.id===events.id),target:'105'})
  const moved=queue.bots().find(b=>b.id===events.id)
  assert.equal(moved.guildId,'901')
  assert.equal(moved.guildName,null)
  assert.equal(moved.dailyLimit,6)
})

test('server lookups ignore mismatched or unsafe names and reject stale connections',async t=>{
  const {connect,queue,provider,request}=await fixture(t)
  const source=await connect(discord)
  const path='bots/'+source.id+'/server'
  for (const bad of [{id:'901',name:'Other'},{id:'900',name:'Bad\u202eName'},null]) {
    provider['guilds/900']=bad
    assert.deepEqual(await request(path,revisions(source)),{guildId:'900'})
    assert.equal(queue.bots()[0].guildName,null)
  }
  const lookup=Promise.withResolvers()
  provider['guilds/900']=lookup.promise
  const pending=request(path,revisions(source),409)
  await new Promise(resolve=>setImmediate(resolve))
  await queue.destinations.editAccount(source.accountId,{name:'Renamed',accountRevision:source.accountRevision})
  lookup.resolve({id:'900',name:'Old result'})
  await pending
  assert.equal(queue.bots()[0].guildName,null)
})

test('a conflicting directory response cannot move a verified channel to a different server',async t=>{
  const {connect,queue,provider,request}=await fixture(t)
  const source=await connect(discord)
  const path='bots/'+source.id+'/server'
  await request(path,revisions(source))
  provider['channels/101']={...channels[0],guild_id:'901'}
  provider['guilds/901/channels']=[provider['channels/101']]
  provider['guilds/901']={id:'901',name:'Unexpected'}
  await request(path,revisions(source),409)
  const [saved]=queue.bots()
  assert.equal(saved.guildId,'900')
  assert.equal(saved.guildName,'Studio server')
})

test('Telegram topic lookup requires consent and rejects a bot already reading updates for the inbox',async t=>{
  const {connect,request,calls} = await fixture(t)
  const bot = await connect(telegram)
  await request(scan(bot),revisions(bot),'denied')
  assert.deepEqual(calls,[])
  await request('telegram-inbox',{accountId:bot.accountId,dedicated:true})
  calls.length = 0
  await request(scan(bot),{...revisions(bot),dedicated:true},409)
  await request('bots/telegram/chats',{token:'1234:rotated_token',dedicated:true},409)
  assert.deepEqual(calls,[])
})

test('an in-flight topic scan excludes competing polls and rejects a connection that changed mid-scan',async t=>{
  const {connect,request,calls,queue,provider} = await fixture(t)
  const bot = await connect(telegram)
  const wait = Promise.withResolvers()
  provider.getUpdates = wait.promise
  const lookup = {accountId:bot.accountId,dedicated:true}
  const pending = request(scan(bot),{...revisions(bot),dedicated:true},409)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.at(-1),'getUpdates')
  await request('bots/telegram/chats',lookup,409)
  await request('telegram-inbox',lookup,409)
  await queue.destinations.editAccount(bot.accountId,{name:'Updated',accountRevision:bot.accountRevision})
  wait.resolve([])
  await pending
  assert.equal(calls.filter(c=>c==='getUpdates').length,1)
  await request('bots/telegram/chats',lookup)
})

test('Telegram topics keep their parent, saved names and numeric IDs without a second poll',async t=>{
  const {connect,request,calls,queue} = await fixture(t)
  assert.equal((await request('bots/check',telegram)).forum,true)
  const parent = await connect(telegram)
  const {scanId,title,topics} = await request(scan(parent),{...revisions(parent),dedicated:true})
  assert.equal(title,forum.title)
  assert.ok(topics.some(t=>t.name==='Design' && t.threadId===41))
  assert.equal(calls.filter(c=>c==='getUpdates').length,1)
  calls.length = 0
  const {botIds} = await request(add(parent),{scanId,ids:['41','42']})
  assert.deepEqual(calls,[])
  const saved = queue.bots()
  assert.equal(saved.length,3)
  assert.ok(saved.every(b=>b.target===parent.target && b.accountId===parent.accountId))
  assert.equal(saved.find(b=>b.id===parent.id).threadId,null)
  for (const [id,name] of [[41,'Design'],[42,'Launches']]) {
    const route = saved.find(b=>b.threadId===id)
    assert.ok(botIds.includes(route.id))
    assert.ok(route.group.includes(name) && route.group.includes('Topic '+id))
  }
})

test('bulk add rejects forged, closed, duplicate and out-of-scope selections without a partial save',async t=>{
  const {connect,request,queue} = await fixture(t)
  const parent = await connect(telegram)
  const bot = await connect(discord)
  const check = async (source,ids,other=source) => {
    const before = queue.bots()
    const body = source===bot ? revisions(bot) : {...revisions(parent),dedicated:true}
    const {scanId} = await request(scan(source),body)
    await request(add(other),{scanId,ids},'denied')
    assert.deepEqual(queue.bots(),before)
  }
  for (const ids of [[],[news,news],[news,discord.target],[news,'999'],[103]]) await check(bot,ids)
  await check(parent,['41','43'])
  await check(parent,['41'],bot)
  await request(add(bot),{scanId:'invented',ids:[news]},'denied')
  const {scanId} = await request(scan(bot),revisions(bot))
  await request(add(bot),{scanId,ids:[news],group:'Injected label'},400)
  assert.equal(queue.bots().length,2)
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

test('newly discovered routes deliver only to the selected channel and forum topic',async t=>{
  const {connect,request,queue,provider,calls,advance} = await fixture(t)
  const channel = await connect(discord)
  const parent = await connect(telegram)
  const dc = await request(scan(channel),revisions(channel))
  const tg = await request(scan(parent),{...revisions(parent),dedicated:true})
  const d = await request(add(channel),{scanId:dc.scanId,ids:[news,'103']})
  const g = await request(add(parent),{scanId:tg.scanId,ids:['41','42']})
  const targets = [d.botIds[0],g.botIds[1]]
  queue.changeAccess('member',targets)
  const {post} = await request('posts',{url:'https://example.org/update'},200,'member')
  const sent = []
  provider['channels/'+news+'/messages'] = {id:'501'}
  provider.sendMessage = body => {
    sent.push([body.chat_id,body.message_thread_id])
    return {message_id:502}
  }
  calls.length = 0
  queue.deliveryEnabled = true
  advance(60*60_000)
  await queue.tick()
  assert.equal(queue.post(post.id).state,'sent')
  assert.deepEqual(calls.sort(),['channels/'+news+'/messages','sendMessage'])
  assert.deepEqual(sent,[[telegram.target,42]])
})
