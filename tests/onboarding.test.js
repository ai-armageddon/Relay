import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { Accounts } from '../server/accounts.js'
import { createApp } from '../server/app.js'
import { checkBot, discoverTelegramChats } from '../server/bots.js'

const lookup = {token:'1:mock_only',dedicated:true}
const webhook = {url:''}
const group = {type:'group', id:-10, title:'unneeded metadata'}
const supergroup = {type:'supergroup', id:-20}
const channel = {type:'channel', id:-30}

function telegram(...results) {
  const calls = []
  const fetch = async (url, options) => {
    const method = url.split('/').pop()
    calls.push({method,body:options.body ? JSON.parse(options.body) : null})
    assert.equal(options.redirect,'error')
    assert.ok(options.signal)
    const next = results.shift()
    if (next instanceof Error) throw next
    if (next instanceof Response) return next
    return Response.json({ok:true,result:next})
  }
  return {fetch,calls}
}

test('one short, nonconfirming read returns only deduplicated destination IDs and kinds', async () => {
  const api = telegram(webhook,[
    {message:{chat:group,from:{username:'sensitive'},text:'private text'}},
    {message:{chat:{id:42,type:'private'},forward_from_chat:channel}},
    {message:{chat:{type:'private',id:-99},reply_to_message:{chat:channel}}},
    {message:{chat:{type:'group',id:29}}},
    {channel_post:{chat:{type:'channel',id:-Number.MAX_SAFE_INTEGER-1}}},
    {edited_message:{chat:{type:'group',id:'-18'}}},
    {my_chat_member:{chat:supergroup,new_chat_member:{status:'member'}}},
    {channel_post:{chat:channel,caption:'hidden'}},
    {edited_message:{chat:group}},
    null,
  ])
  assert.deepEqual(await discoverTelegramChats(lookup,api.fetch),{
    chats:[{id:'-10',type:'group'},{id:'-30',type:'channel'},{id:'-20',type:'supergroup'}],limited:false,
  })
  assert.deepEqual(api.calls,[
    {method:'getWebhookInfo',body:null},
    {method:'getUpdates',body:{limit:100,timeout:0}},
  ])
})

test('membership removals and group migrations supersede older events', async () => {
  const api = telegram(webhook,[
    {message:{chat:group}},{message:{chat:group,migrate_to_chat_id:supergroup.id}},
    {channel_post:{chat:channel}},
    {my_chat_member:{chat:channel,new_chat_member:{status:'kicked'}}},
  ])
  assert.deepEqual((await discoverTelegramChats(lookup,api.fetch)).chats,[{id:'-20',type:'supergroup'}])
})

test('empty and full update batches never trigger a second page', async () => {
  for (const size of [0,100]) {
    const api=telegram(webhook,Array(size).fill({message:{chat:{type:'private',id:1}}}))
    assert.deepEqual(await discoverTelegramChats(lookup,api.fetch),{chats:[],limited:size===100})
    assert.equal(api.calls.length,2)
  }
})

test('no consent, invalid tokens, active or ambiguous webhooks stop before reading updates', async () => {
  for (const bad of [{}, {...lookup,dedicated:'true'}, {...lookup,token:'invalid'}]) {
    const api=telegram()
    await assert.rejects(discoverTelegramChats(bad,api.fetch))
    assert.equal(api.calls.length,0)
  }
  for (const info of [{url:'https://invalid.example/sensitive'},null,{}, {url:0}]) {
    const api=telegram(info)
    await assert.rejects(discoverTelegramChats(lookup,api.fetch), error => {
      assert.match(error.message,/webhook/)
      assert.ok(!error.message.includes('sensitive'))
      return true
    })
    assert.deepEqual(api.calls.map(c=>c.method),['getWebhookInfo'])
  }
})

test('poll conflicts, malformed responses and network errors are safe to display', async () => {
  const sensitive = 'private test payload'
  for (const [response,expected] of [
    [Response.json({ok:false,description:sensitive},{status:409}),/Another service/],
    [Response.json({ok:false,description:sensitive},{status:429}),/rate limit/],
    [new Error(sensitive+lookup.token),/Could not reach/],
    [{description:sensitive},/update list/],
  ]) {
    const api=telegram(webhook,response)
    await assert.rejects(discoverTelegramChats(lookup, api.fetch), error => {
      assert.match(error.message,expected)
      assert.ok(!error.message.includes(sensitive) && !error.message.includes(lookup.token))
      return true
    })
    assert.equal(api.calls.length,2)
  }
})

test('Discord and Telegram links are converted locally to fixed API targets', async () => {
  const endpoints = []
  const discord = async url => {
    endpoints.push(new URL(url).pathname)
    return Response.json(endpoints.length===1 ? {bot:true,username:'fixture'} : {name:'announcements',type:0})
  }
  const result = await checkBot({platform:'discord',token:'fixture',target:'https://discord.com/channels/77/88'},discord)
  assert.equal(result.target,'88')
  assert.deepEqual(endpoints,['/api/v10/users/@me','/api/v10/channels/88'])
  const api = telegram({is_bot:true,username:'fixture'},group)
  await checkBot({platform:'telegram',token:lookup.token,target:'https://t.me/example_group'},api.fetch)
  assert.deepEqual(api.calls[1].body,{chat_id:'@example_group'})
  for (const target of ['https://discord.com/channels/@me/99','https://example.org/channels/1/2']) {
    await assert.rejects(checkBot({platform:'discord',token:'fixture',target},discord))
  }
  assert.equal(endpoints.length,2)
})

// Exercise the real router with a simulated request and role. No listener,
// accounts, passwords, provider connections or persistent state are needed.
async function fixture(t,botFetch,{demo=false}={}) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  if (demo) t.mock.method(Accounts.prototype,'count',()=>1)
  const {server,accounts,queue}=await createApp(db,{key:Buffer.alloc(32),demo,deliveryEnabled:false,botFetch})
  const role = {id:'mock',username:'fixture',admin:true}
  t.mock.method(accounts,'fromKey',()=>role)
  t.mock.method(accounts,'session',()=>role)
  const route=server.listeners('request')[0]
  const request = async (path,body,as='admin')=>{
    role.admin=as==='admin'
    accounts.session.mock.mockImplementation(()=>as==='anon' ? null : role)
    const req=Readable.from([Buffer.from(JSON.stringify(body ?? {}))])
    Object.assign(req,{url:'/api/'+path,method:body ? 'POST' : 'GET',headers:{'content-type':'application/json'}})
    if (as==='extension') req.headers.authorization='Bearer mock'
    const res={headers:{},setHeader(k,v){this.headers[k]=v},writeHead(status){this.status=status},end(data){this.data=JSON.parse(data)}}
    await route(req,res)
    return res
  }
  return {request,queue,db}
}

test('anonymous, member and extension requests cannot discover or verify bots',async t=>{
  const api=telegram()
  const {request}=await fixture(t,api.fetch)
  for (const path of ['bots/check','bots/telegram/chats']) {
    for (const as of ['anon','member','extension']) {
      const res=await request(path,lookup,as)
      assert.equal(res.status,as==='anon'?401:403)
    }
  }
  assert.equal(api.calls.length,0)
})

test('demo mode never contacts a provider even for an admin',async t=>{
  const api=telegram()
  const {request}=await fixture(t,api.fetch,{demo:true})
  for (const path of ['bots/check','bots/telegram/chats']) assert.equal((await request(path,lookup)).status,403)
  assert.equal(api.calls.length,0)
})

test('admin discovery and preview are transient, saving rechecks and hides bot details from members',async t=>{
  const me={is_bot:true,username:'fixture'}
  const api=telegram(webhook,[{message:{chat:group, text:'not returned'}}],me,group,me,group)
  const {request,queue,db}=await fixture(t,api.fetch)
  const before=db.prepare('SELECT total_changes() as total').get().total
  const found=await request('bots/telegram/chats',lookup)
  assert.equal(found.status,200)
  assert.equal(found.headers['Cache-Control'],'no-store')
  assert.deepEqual(found.data,{chats:[{id:'-10',type:'group'}],limited:false})
  const body={platform:'telegram',token:lookup.token,target:'-10'}
  const preview=await request('bots/check',body)
  assert.deepEqual(preview.data,{group:group.title,target:'-10'})
  assert.equal(queue.bots().length,0)
  assert.equal(db.prepare('SELECT total_changes() as total').get().total,before)
  assert.equal((await request('bots',body)).status,200)
  assert.deepEqual(api.calls.map(c=>c.method),['getWebhookInfo','getUpdates','getMe','getChat','getMe','getChat'])
  db.exec("INSERT INTO accounts VALUES('mock','fixture',0,zeroblob(0),zeroblob(0),NULL)")
  queue.changeAccess('mock',[queue.bots()[0].id])
  const state=await request('state',null,'member')
  assert.deepEqual(Object.keys(state.data.bots[0]).sort(),['group','id','platform'])
  assert.equal(JSON.stringify(state.data).includes(lookup.token),false)
})

test('concurrent chat discovery does not start overlapping polls and the lock clears on error',async t=>{
  const deferred=Promise.withResolvers()
  let calls=0
  const {request}=await fixture(t, async () => {
    calls++
    return deferred.promise
  })
  const pending=request('bots/telegram/chats',lookup)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await request('bots/telegram/chats',lookup)).status,409)
  assert.equal(calls,1)
  deferred.resolve(Response.json({ok:false},{status:401}))
  assert.equal((await pending).status,400)
  assert.equal((await request('bots/telegram/chats',lookup)).status,400)
  assert.equal(calls,2)
})
