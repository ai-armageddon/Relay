import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const start = Date.UTC(2026, 0, 1, 12)
const owner = 'owner'
const member = 'member'

// No listener, scheduler, login, key issuance, or real network. The only
// recipient of a simulated delivery is the in-process mock below.
async function fixture(t, { deliveryEnabled = true, manualOnly = false } = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = start
  const send = t.mock.fn(async () => 'mock receipt')
  const { server, accounts, queue } = await createApp(db, {
    key: Buffer.alloc(32), now: () => now, deliveryEnabled, manualOnly, send,
    check: async ({target}) => ({name:'Sample bot',group:target}),
    botFetch: assert.fail,
  })
  db.exec(`INSERT INTO accounts (id,username,admin,salt,password_hash)
    VALUES ('owner','owner',1,zeroblob(0),zeroblob(0)),
           ('member','member',0,zeroblob(0),zeroblob(0))`)
  const principal = id => accounts.list().find(a => a.id === id) ?? null
  t.mock.method(accounts,'session',principal)
  t.mock.method(accounts,'fromKey',principal)
  const discord = await queue.connect({platform:'discord',target:'101',token:'mock'})
  const telegram = await queue.connect({platform:'telegram',target:'-202',token:'mock'})
  queue.changeAccess(member,[discord])

  let seq = 0
  const add = (targets = [discord], hold = false, as = owner) =>
    queue.add({url:'https://x.com/example/status/' + ++seq,targets,hold},as).post.id
  const posts = () => [...queue.list(queue.scope(owner)),...queue.reader.history(queue.scope(owner)).posts]
  const post = id => posts().find(p => p.id === id)
  const receipt = id => ({
    targets: post(id).deliveries.filter(d => d.status === 'pending').map(d => d.botId),
    scheduledAt: post(id).scheduledAt,
  })
  const route = server.listeners('request')[0]
  async function request(id, as = owner, body = receipt(id)) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    const headers = {'content-type':'application/json'}
    if (as.endsWith('Key')) headers.authorization = 'Bearer ' + as.slice(0,-3)
    else if (as !== 'anonymous') headers.cookie = 'relay=' + as
    Object.assign(req,{url:'/api/posts/'+id+'/send-now',method:'POST',headers})
    const res = {
      setHeader(){},
      writeHead(status){this.status=status},
      end(raw){this.data=JSON.parse(raw)},
    }
    await route(req,res)
    return res
  }
  async function deny(...args) {
    const {status} = await request(...args)
    assert.ok(status >= 400 && status < 500, 'Expected a request rejection, received ' + status)
  }
  async function confirm(...args) {
    const {status,data} = await request(...args)
    assert.equal(status,200)
    assert.equal(data.state,'sent')
  }
  return {queue,send,discord,telegram,add,posts,post,receipt,request,deny,confirm,
    at: time => { now = time },
    attempts: () => send.mock.calls.map(({arguments:[bot,p]}) => [p.id,bot.id]),
  }
}

test('Send now dispatches only the confirmed post, even with overdue work ahead of it', async t => {
  const {discord,telegram,add,at,posts,post,queue,confirm,attempts} = await fixture(t)
  const overdue = add([telegram])
  const selected = add([discord])
  const fixed = add([discord,telegram])
  queue.edit(fixed,{mode:'manual',scheduledAt:start+3600000},owner)
  add([discord],true)
  add([discord])
  const others = () => posts().filter(p => p.id !== selected)
  const before = others()
  at(post(overdue).scheduledAt+1)
  assert.ok(post(selected).scheduledAt > post(overdue).scheduledAt+1)
  await confirm(selected)
  assert.deepEqual(attempts(),[[selected,discord]])
  assert.deepEqual(others(),before)
  assert.equal(post(selected).state,'sent')
  assert.equal(post(selected).scheduledAt,null)
})

test('a member needs every selected destination at the time of confirmation', async t => {
  const {discord,telegram,add,at,posts,receipt,queue,deny,confirm,attempts} = await fixture(t)
  const mixed = add([discord,telegram])
  const hidden = add([telegram])
  const allowed = add([discord])
  at(start+11000)
  const before = posts()
  for (const actor of ['anonymous','ownerKey','memberKey']) await deny(allowed,actor)
  await deny(hidden,member)
  await deny(mixed,member)
  await deny(mixed,member,{...receipt(mixed),targets:[discord],admin:true})
  queue.changeAccess(member,[discord,telegram])
  const stale = receipt(mixed)
  queue.changeAccess(member,[discord])
  await deny(mixed,member,stale)
  queue.changeAccess(member,[])
  await deny(allowed,member)
  assert.deepEqual(attempts(),[])
  assert.deepEqual(posts(),before)
  queue.changeAccess(member,[discord])
  await confirm(allowed,member)
  queue.changeAccess(member,[discord,telegram])
  await confirm(mixed,member)
  assert.deepEqual(attempts(),[[allowed,discord],[mixed,discord],[mixed,telegram]])
})

test('disabled delivery and pause both block Send now without changing the queue', async t => {
  for (const deliveryEnabled of [false,true]) {
    const {add,at,queue,posts,deny,attempts} = await fixture(t,{deliveryEnabled})
    const id = add()
    if (deliveryEnabled) queue.settings({paused:true})
    at(start+11000)
    const before = posts()
    const config = queue.config()
    await deny(id)
    await deny(id,member)
    assert.deepEqual(attempts(),[])
    assert.deepEqual(posts(),before)
    assert.deepEqual(queue.config(),config)
  }
})

test('held posts, the undo grace period and completed receipts block immediate dispatch', async t => {
  const {discord,add,at,receipt,deny,confirm,attempts} = await fixture(t)
  const id = add()
  const old = receipt(id)
  const held = add([discord],true)
  at(start+9999)
  await deny(id)
  at(start+10001)
  await deny(held)
  assert.deepEqual(attempts(),[])
  await confirm(id)
  await deny(id,owner,old)
  assert.deepEqual(attempts(),[[id,discord]])
})

test('stale, missing or changed confirmation fields cannot reroute or send the post', async t => {
  const {discord,telegram,queue,at,add,post,receipt,deny,attempts} = await fixture(t)
  const id = add([discord,telegram])
  at(start+11000)
  const initial = receipt(id)
  const before = post(id)
  for (const body of [{},{targets:initial.targets},{scheduledAt:initial.scheduledAt},
    {...initial,targets:[]},{...initial,targets:[discord]},{...initial,targets:[discord,discord]},
    {...initial,targets:[discord,telegram,'unknown']},{...initial,scheduledAt:initial.scheduledAt+1000}]) {
    await deny(id,owner,body)
  }
  assert.deepEqual(post(id),before)
  queue.edit(id,{mode:'manual',scheduledAt:start+3600000},owner)
  await deny(id,owner,initial)
  const changed = receipt(id)
  queue.edit(id,{targets:[telegram]},owner)
  await deny(id,owner,changed)
  assert.deepEqual(attempts(),[])
  assert.deepEqual(receipt(id),{...changed,targets:[telegram]})
})

test('a concurrent request and the scheduler cannot duplicate an in-flight send', async t => {
  const {discord,queue,send,at,add,receipt,confirm,deny,attempts} = await fixture(t)
  const id = add()
  const snapshot = receipt(id)
  at(snapshot.scheduledAt)
  const deferred = Promise.withResolvers()
  send.mock.mockImplementation(() => deferred.promise)
  const active = confirm(id,owner,snapshot)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(attempts(),[[id,discord]])
  try {
    await deny(id,owner,snapshot)
    await queue.tick()
  } finally {
    deferred.resolve()
    await active
  }
  await queue.tick()
  assert.deepEqual(attempts(),[[id,discord]])
})

test('a provider failure requires review and a retry skips every confirmed destination', async t => {
  const {discord,telegram,queue,send,add,at,request,post,receipt,deny,confirm,attempts} = await fixture(t)
  const id = add([discord,telegram])
  const other = add()
  const before = post(other)
  const snapshot = receipt(id)
  at(start+11000)
  send.mock.mockImplementation(async bot => {
    if (bot.id === telegram) throw new Error('Simulated failure')
  })
  assert.equal((await request(id)).status,502)
  assert.deepEqual(post(other),before)
  assert.equal(post(id).state,'failed')
  assert.deepEqual(post(id).deliveries.map(d=>d.status),['sent','failed'])
  await deny(id,owner,snapshot)
  send.mock.mockImplementation(async () => 'mock receipt')
  queue.edit(id,{mode:'auto'},owner)
  assert.deepEqual(receipt(id).targets,[telegram])
  await confirm(id)
  assert.deepEqual(attempts(),[[id,discord],[id,telegram],[id,telegram]])
})

test('manual-only startup never drains overdue posts and only the owner may confirm', async t => {
  const {queue,add,at,deny,confirm,posts,attempts}=await fixture(t,{manualOnly:true})
  add()
  const chosen=add()
  at(start+3600000)
  const before=posts().filter(p=>p.id!==chosen)
  await queue.tick()
  await deny(chosen,member)
  assert.deepEqual(attempts(),[])
  await confirm(chosen)
  await queue.tick()
  assert.deepEqual(attempts().map(([id])=>id),[chosen])
  assert.equal(posts().find(p=>p.id===chosen).state,'sent')
  assert.deepEqual(posts().filter(p=>p.id!==chosen),before)
  const off=await fixture(t,{manualOnly:true,deliveryEnabled:false})
  const id=off.add()
  off.at(start+3600000)
  await off.deny(id)
  assert.deepEqual(off.attempts(),[])
})

test('a permission revoked while a manual send is in progress stops the next destination',async t=>{
  const {queue,discord,telegram,at,add,send,request,post,attempts}=await fixture(t)
  queue.changeAccess(member,[discord,telegram])
  const id=add([discord,telegram])
  at(start+20000)
  const wait=Promise.withResolvers()
  send.mock.mockImplementation(()=>wait.promise)
  const pending=request(id,member)
  await new Promise(resolve=>setImmediate(resolve))
  queue.changeAccess(member,[discord])
  wait.resolve()
  assert.equal((await pending).status,502)
  assert.deepEqual(attempts(),[[id,discord]])
  assert.equal(post(id).state,'failed')
})
