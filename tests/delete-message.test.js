import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const discordId = '1234567890123456789'
const telegramId = 2468
const hour = 3_600_000

// Run the real send and delete adapters, with an in-memory database and fake providers.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.UTC(2026,0,1,9)
  const deletes = []
  const api = t.mock.fn(async (url,options)=>{
    if (url.endsWith('/sendMessage')) return Response.json({ok:true,result:{message_id:telegramId}})
    if (url.endsWith('/messages')) return Response.json({id:discordId})
    if (url.endsWith('/deleteMessage')) {
      deletes.push(JSON.parse(options.body))
      return Response.json({ok:true,result:true})
    }
    assert.equal(options.method,'DELETE')
    deletes.push(new URL(url).pathname)
    return new Response(null,{status:204})
  })
  const options = {key:Buffer.alloc(32),now:()=>now,botFetch:api,
    check:async ({target,threadId})=>({name:'Fixture',group:'Room '+target,threadId})}
  let {server,accounts,queue} = await createApp(db,options)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Editor',0,zeroblob(0),zeroblob(0))`)
  const discord = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  const telegram = await queue.connect({platform:'telegram',target:'-202',threadId:22,token:'10:fixture'})
  queue.changeAccess('member',[discord])
  const sessions = {owner:accounts.newSession('owner'),member:accounts.newSession('member')}
  const extension = accounts.issueKey('owner')
  const id = queue.add({url:'https://example.org/private?token=secret'},'owner','portal').post.id
  const history = (as='owner')=>queue.reader.history(queue.scope(as)).posts[0]
  const version = (as='owner')=>queue.reader.board(queue.scope(as),true).historyVersion
  const remove = async (botId,expected=200,as='owner',body={confirm:true})=>{
    const headers = as==='extension' ? {authorization:'Bearer '+extension} : {cookie:'relay='+sessions[as]}
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    Object.assign(req,{url:'/api/history/'+id+'/deliveries/'+botId,method:'DELETE',headers:{...headers,'content-type':'application/json'}})
    const res = {setHeader(){}, writeHead(code){this.status=code}, end(raw){this.data=JSON.parse(raw)}}
    await server.listeners('request')[0](req,res)
    assert.equal(res.status,expected,JSON.stringify(res.data))
    return res.data
  }
  return {id,db,api,history,version,remove,deletes,discord,telegram,get queue(){return queue},
    advance:ms=>{now+=ms},
    send:async()=>{now=queue.post(id).scheduledAt;await queue.tick();assert.equal(queue.post(id).state,'sent')},
    reopen:async()=>{({server,accounts,queue}=await createApp(db,options))}}
}

test('delete one sent copy using its original route after a restart and a channel edit',async t=>{
  const f = await fixture(t)
  const {history,version,remove,deletes,discord,telegram} = f
  await f.send()
  await f.reopen()
  const {queue} = f
  const route = queue.bots().find(b=>b.id===telegram)
  await queue.destinations.editRoute(telegram,{...route,target:'-303'})
  const [first,second] = history().deliveries
  assert.equal(second.group,'Room -202 · Topic 22')
  assert.equal(second.deletion.target,'-202')
  assert.equal(second.deletion.blocked,'')
  assert.equal(history('member').deliveries[0].deletion,undefined)
  for (const user of ['owner','member']) {
    assert.doesNotMatch(JSON.stringify(history(user)),/sentMessageId|sentAccountId|fixture|1234567890123456789/)
  }
  const ownerVersion = version(), memberVersion = version('member')
  const before = queue.post(f.id)
  const {deletedAt} = await remove(telegram)
  assert.deepEqual(deletes,[{chat_id:'-202',message_id:telegramId}])
  assert.deepEqual(queue.post(f.id),before)
  assert.deepEqual(history().deliveries[0],first)
  assert.equal(history().deliveries[1].deletedAt,deletedAt)
  assert.equal(history().deliveries[1].status,'sent')
  assert.equal(history().deliveries[1].deletion,undefined)
  assert.notEqual(version(),ownerVersion)
  assert.equal(version('member'),memberVersion)
  const [event] = queue.accounts.activity().events
  assert.equal(event.action,'message.deleted')
  assert.deepEqual(event.detail.destinations,[{id:telegram,platform:'telegram',group:'Room -202 · Topic 22'}])
  assert.doesNotMatch(JSON.stringify(event),/secret|fixture|1234567890123456789/)
  await f.reopen()
  await remove(telegram,409)
  const afterFirst = version()
  await remove(discord)
  assert.deepEqual(deletes[1],'/api/v10/channels/101/messages/'+discordId)
  assert.equal(deletes.length,2)
  assert.notEqual(version(),afterFirst,'two deletions can have the same timestamp')
  assert.notEqual(version('member'),memberVersion)
  assert.ok(history('member').deliveries[0].deletedAt)
  assert.ok(history().deliveries.every(d=>d.deletedAt && d.status==='sent'))
})

test('requires a completed post, owner session, explicit confirmation, enabled server and connected bot',async t=>{
  const f = await fixture(t)
  const {queue,remove,discord,telegram,api} = f
  await remove(discord,404)
  await f.send()
  await remove(discord,401,'anonymous')
  await remove(discord,403,'extension')
  await remove(discord,403,'member')
  await remove(discord,400,'owner',{})
  await remove(discord,400,'owner',{confirm:true,messageId:'123'})
  await remove('0000',404)
  queue.deliveryEnabled = false
  await remove(discord,409)
  queue.deliveryEnabled = true
  queue.disconnect(telegram)
  assert.match(f.history().deliveries[1].deletion.blocked,/disconnected/)
  await remove(telegram,409)
  assert.equal(api.mock.callCount(),2)
})

test('the Telegram deadline is per delivery and still applies if History was opened earlier',async t=>{
  const f = await fixture(t)
  const {queue,telegram,discord,api,history,remove} = f
  const post = queue.post(f.id)
  f.advance(11000)
  await queue.sendNow(post.id,'owner',{targets:[discord,telegram],scheduledAt:post.scheduledAt})
  f.advance(48*hour-1)
  assert.equal(history().deliveries[1].deletion.blocked,'')
  f.advance(1)
  assert.match(history().deliveries[1].deletion.blocked,/48-hour/)
  await remove(telegram,409)
  assert.equal(api.mock.callCount(),2)
  await remove(discord)
})

test('a legacy archive stays readable without guessing message IDs', async t=>{
  const f = await fixture(t)
  await f.send()
  f.db.exec('DROP INDEX deleted_messages; DROP INDEX deleted_routes;')
  for (const field of ['sentAt','sentAccountId','sentTarget','sentMessageId','deletedAt']) {
    f.db.exec('ALTER TABLE deliveries DROP COLUMN '+field)
  }
  await f.reopen()
  assert.match(f.history().deliveries[0].deletion.blocked,/no message ID/)
  await f.remove(f.discord,409)
  assert.equal(f.api.mock.callCount(),2)
})

test('concurrent deletion, rate limiting and uncertain provider results never mark a message deleted',async t=>{
  const f = await fixture(t)
  await f.send()
  const {remove,api,telegram,history,queue} = f
  const pending = Promise.withResolvers()
  api.mock.mockImplementationOnce(()=>pending.promise)
  const first = remove(telegram,502)
  await new Promise(resolve=>setImmediate(resolve))
  await remove(telegram,409)
  pending.reject(new Error('private provider URL'))
  assert.doesNotMatch((await first).error,/private|fixture/)
  assert.equal(queue.accounts.activity().events[0].action,'message.delete-unconfirmed')
  api.mock.mockImplementationOnce(async()=>new Response(null,{status:429}))
  assert.match((await remove(telegram,502)).error,/rate limit/)
  assert.equal(api.mock.callCount(),4)
  assert.equal(history().deliveries[1].deletedAt,undefined)
  await remove(telegram)
  assert.ok(history().deliveries[1].deletedAt)
})
