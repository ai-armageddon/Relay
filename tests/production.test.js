import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { clientAddress } from '../server/app.js'
import { openDatabase, openState, runtime, startWorker } from '../server/runtime.js'
import { Pipeline } from '../server/pipeline.js'

const production = { NODE_ENV:'production', DATA_DIR:'/var/lib/relay-repost', PUBLIC_URL:'https://relay.example.org' }

test('production requires an HTTPS origin, explicit state and a separate enable step', () => {
  const conf = runtime(production)
  assert.equal(conf.deliveryEnabled,false)
  assert.equal(conf.initialize,false)
  assert.equal(conf.host,'127.0.0.1')
  assert.equal(runtime({...production, RELAY_DELIVERY_ENABLED:'true'}).deliveryEnabled,true)
  assert.throws(() => runtime(production,true))
  for (const bad of [
    { PUBLIC_URL:'' }, { PUBLIC_URL:'http://relay.example.org' }, { PUBLIC_URL:production.PUBLIC_URL+'/app' },
    { DATA_DIR:'./relative' }, { RELAY_DELIVERY_ENABLED:'yes' }, { PORT:'abc' },
    { RELAY_INITIALIZE:'true', RELAY_DELIVERY_ENABLED:'true' },
    { HOST:'0.0.0.0', RELAY_TRUST_LOOPBACK_PROXY:'true' },
  ]) assert.throws(() => runtime({...production,...bad}))
})

test('missing state and an orphaned database fail closed without generating secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-state-check-'))
  const settings = {...runtime(production),dir}
  assert.throws(() => openState(settings),/No Relay state/)
  assert.deepEqual(readdirSync(dir),[])
  writeFileSync(join(dir,'relay.sqlite'),'')
  assert.throws(() => openState({...settings, initialize:true}),/Incomplete state/)
  assert.deepEqual(readdirSync(dir),['relay.sqlite'])
})

test('another process cannot open state for worker recovery while the service owns it', () => {
  const file = join(mkdtempSync(join(tmpdir(),'relay-ownership-')), 'lock-test.sqlite')
  const first = openDatabase(file)
  try {
    first.exec('CREATE TABLE fixture (id INTEGER)')
    assert.throws(() => openDatabase(file), /locked/)
  } finally { first.close() }
  openDatabase(file).close()
})

test('only an opted-in loopback proxy supplies a single client address', () => {
  const req = {socket:{remoteAddress:'127.0.0.1'},headers:{'x-real-ip':'192.0.2.1'}}
  assert.equal(clientAddress(req,false),'127.0.0.1')
  assert.equal(clientAddress(req,true),'192.0.2.1')
  req.headers['x-real-ip'] = '192.0.2.1, 192.0.2.3'
  assert.equal(clientAddress(req,true),'127.0.0.1')
  req.socket.remoteAddress='192.0.2.10'
  req.headers['x-real-ip']='192.0.2.1'
  assert.equal(clientAddress(req,true),'192.0.2.10')
})

test('no ticks while disabled, even if a manual caller tries to process queued work', async t => {
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  const queue = new Pipeline(db, {deliveryEnabled:false})
  db.exec("INSERT INTO posts(id,state,scheduledAt,undoUntil) VALUES('a','queued',0,0)")
  const tick = t.mock.method(queue,'tick')
  const stop = startWorker(queue,assert.fail,5)
  await delay(20)
  await stop()
  assert.equal(tick.mock.callCount(),0)
  await queue.tick()
  assert.equal(queue.post('a').state,'queued')
})

test('shutting down waits for the current tick and never starts another', async () => {
  const entered = Promise.withResolvers()
  const finished = Promise.withResolvers()
  let calls = 0
  const stop = startWorker({deliveryEnabled:true, tick:async () => {
    calls++
    entered.resolve()
    await finished.promise
  }}, assert.fail, 5)
  await entered.promise
  let done = false
  const drain = stop().then(()=> {done=true})
  await delay(20)
  assert.equal(done,false)
  finished.resolve()
  await drain
  await delay(12)
  assert.equal(calls,1)
})

test('restart recovers fully confirmed work and isolates uncertain deliveries', async t => {
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  const options = {deliveryEnabled:false,demo:true,key:Buffer.alloc(32)}
  const pipeline = new Pipeline(db,options)
  const first = await pipeline.connect({platform:'discord',token:'fixture',target:'one'})
  const second = await pipeline.connect({platform:'telegram',token:'fixture',target:'two'})
  db.prepare("UPDATE bots SET id=target WHERE id IN (?,?)").run(first,second)
  db.exec(`
    INSERT INTO accounts VALUES('owner','fixture',1,zeroblob(0),zeroblob(0),NULL);
    INSERT INTO posts(id,state) VALUES ('success','sending'), ('partial','sending');
    INSERT INTO deliveries(postId,botId,status) VALUES ('success','one','sent'),
      ('success','two','sent'),('partial','one','sent'),('partial','two','sending');
    UPDATE deliveries SET authorizedBy='owner';
  `)
  const recovered = new Pipeline(db,options)
  assert.equal(recovered.post('success').state,'sent')
  assert.equal(recovered.post('partial').state,'failed')
  const partial = recovered.list(recovered.scope('owner')).find(p=>p.id==='partial')
  assert.deepEqual(partial.deliveries.map(d=>d.status),['sent','failed'])
  assert.match(partial.deliveries[1].error,/Check the group/)
})

test('the staged local upgrade requires an existing workspace and never enables delivery by default', () => {
  const env = {PORT:'4567', DATA_DIR:mkdtempSync(join(tmpdir(),'relay-existing-only-'))}
  for (const bad of [{PORT:''},{DATA_DIR:'./data'},{HOST:'0.0.0.0'},{RELAY_INITIALIZE:'true'}]) {
    assert.throws(()=>runtime({...env,...bad},false,true),/Local upgrades/)
  }
  assert.throws(()=>runtime(env,true,true),/Local upgrades/)
  const options=runtime(env,false,true)
  assert.equal(options.deliveryEnabled,false)
  assert.equal(options.initialize,false)
  assert.throws(()=>openState(options),/No Relay state/)
  assert.deepEqual(readdirSync(env.DATA_DIR),[])
  assert.equal(runtime({...env,RELAY_DELIVERY_ENABLED:'true'},false,true).deliveryEnabled,true)
})

test('manual-only mode needs explicit delivery authorization and does not start a timer',async t=>{
  const settings={RELAY_MANUAL_ONLY:'true'}
  assert.equal(runtime(settings).deliveryEnabled,false)
  const config=runtime({...settings,RELAY_DELIVERY_ENABLED:'true'})
  assert.equal(config.manualOnly,true)
  const tick=t.mock.fn(async()=>{})
  const stop=startWorker({...config,tick},assert.fail,1)
  await delay(15)
  await stop()
  assert.equal(tick.mock.callCount(),0)
})

test('manual-only startup rejects interrupted jobs without altering their state', t=>{
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  new Pipeline(db,{deliveryEnabled:false})
  db.exec("INSERT INTO posts(id,state) VALUES('old','sending')")
  assert.throws(()=>new Pipeline(db,{manualOnly:true,deliveryEnabled:false}),/Manual-only startup stopped/)
  assert.equal(db.prepare("SELECT state FROM posts WHERE id='old'").get().state,'sending')
})
