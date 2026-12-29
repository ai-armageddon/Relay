import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createApp } from '../server/app.js'

const start = Date.UTC(2026,0,1,12)

async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = start
  const {server,accounts,queue} = await createApp(db,{
    key:Buffer.alloc(32), now:()=>now, botFetch:assert.fail,
    check:async ({target})=>({name:'Sample bot',group:'Room '+target}),
    send:async ()=>'mock receipt',
  })
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES
    ('owner','owner',1,zeroblob(0),zeroblob(0)),('editor','editor',0,zeroblob(0),zeroblob(0))`)
  const discord = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  const telegram = await queue.connect({platform:'telegram',target:'-202',token:'fixture'})
  queue.changeAccess('editor',[discord])
  const sessions = {owner:accounts.newSession('owner'),editor:accounts.newSession('editor')}
  const key = accounts.issueKey('owner')
  async function get(path='history',as='owner',status=200) {
    const headers = as==='extension' ? {authorization:'Bearer '+key} : {cookie:'relay='+sessions[as]}
    const res = {setHeader(){},writeHead(code){this.status=code},end(raw){this.data=JSON.parse(raw)}}
    await server.listeners('request')[0]({method:'GET',url:'/api/'+path,headers},res)
    assert.equal(res.status,status,path)
    return res.data
  }
  let seq = 0
  function sent(at, targets=[discord], text='Sample', handle='example', author='Sample') {
    const id = randomUUID()
    db.prepare(`INSERT INTO posts(id,url,handle,authorName,text,creator,createdAt,state,manual,undoHash)
      VALUES(?,?,?,?,?,'owner',?,'queued',0,'private')`)
      .run(id,'https://x.com/'+handle+'/status/'+(++seq),handle,author,text,at-10000)
    const delivery = db.prepare("INSERT INTO deliveries(postId,botId,status,authorizedBy) VALUES(?,?,'sent','owner')")
    for (const bot of targets) delivery.run(id,bot)
    db.prepare("UPDATE posts SET state='sent',completedAt=? WHERE id=?").run(at,id)
    return id
  }
  return {get,sent,discord,telegram,queue,advance:async at=>{now=at; await queue.tick()}}
}

test('History pages newest first across tied timestamps and concurrent arrivals',async t=>{
  const {get,sent} = await fixture(t)
  const ids = Array.from({length:51},(_,i)=>sent(start+i%2))
  const first = await get()
  assert.equal(first.posts.length,25)
  assert.equal(typeof first.next,'string')
  sent(start+1000)
  const second = await get('history?before='+encodeURIComponent(first.next))
  assert.equal(second.posts.length,25)
  const last = await get('history?before='+encodeURIComponent(second.next))
  assert.equal(last.posts.length,1)
  assert.equal(last.next,null)
  const rows = [...first.posts,...second.posts,...last.posts]
  assert.deepEqual(rows.map(p=>p.id).sort(),ids.sort())
  assert.deepEqual(rows.map(p=>p.completedAt),ids.map((_,i)=>start+i%2).sort((a,b)=>b-a))
  assert.deepEqual((await get('state')).posts,[])
})

test('History searches all pages as literal substrings, with validated portal-only requests',async t=>{
  const {get,sent} = await fixture(t)
  const id = sent(start,undefined,'The "launch" was 50%_complete','spaceDesk','Orbit Daily')
  for(let i=1;i<=30;i++) sent(start+i)
  for (const q of ['  BIT dA  ','@SPACEDesk','x.com/spacedesk/status/1','"launch"','%_','%','_']) {
    const result = await get('history?q='+encodeURIComponent(q))
    assert.deepEqual(result.posts.map(p=>p.id),[id],q)
    assert.equal(result.next,null)
  }
  await get('history?before=invalid','owner',400)
  await get('history?q='+'a'.repeat(201),'owner',400)
  await get('history','anonymous',401)
  await get('history','extension',403)
})

test('History applies current grants before pagination and redacts hidden routes',async t=>{
  const {get,sent,discord,telegram,queue} = await fixture(t)
  const id = sent(start,[discord,telegram],'Shared item')
  for(let i=1;i<=35;i++) sent(start+i,[telegram],'Private item')
  const page = await get('history?q=item','editor')
  assert.equal(page.next,null)
  assert.deepEqual(page.posts.map(p=>p.id),[id])
  const [post] = page.posts
  assert.equal(post.state,'sent')
  assert.equal(post.canManage,false)
  assert.deepEqual(post.deliveries.map(d=>[d.botId,d.status,d.group]),[[discord,'sent','Room 101']])
  for (const hidden of [telegram,'Room -202','authorizedBy','undoHash','creator']) {
    assert.ok(!JSON.stringify(page).includes(hidden))
  }
  queue.changeAccess('editor',[])
  assert.deepEqual(await get('history','editor'),{posts:[],next:null})
})

test('A confirmed delivery changes the visible History version and leaves the active queue',async t=>{
  const {get,queue,advance} = await fixture(t)
  const {post} = queue.add({url:'https://x.com/example/status/123'},'owner')
  const before = await get('state','editor')
  assert.equal(typeof before.historyVersion,'string')
  assert.equal(before.posts[0].id,post.id)
  for (const account of ['owner','editor']) {
    const poll = await get('state?view=history',account)
    assert.equal(poll.historyOnly,true)
    assert.deepEqual(poll.posts,[])
    assert.equal(poll.historyVersion,(await get('state',account)).historyVersion)
    assert.ok(!('activity' in poll))
  }
  await advance(before.posts[0].scheduledAt)
  const after = await get('state','editor')
  assert.notEqual(before.historyVersion,after.historyVersion)
  assert.deepEqual(after.posts,[])
  assert.equal((await get('history','editor')).posts[0].id,post.id)
})

test('Member pages merge visible partial deliveries once, in order, without leaking hidden activity',async t=>{
  const {get,sent,discord,telegram,queue} = await fixture(t)
  const initial = (await get('state','editor')).historyVersion
  sent(start,[telegram],'Not for editors')
  assert.equal((await get('state','editor')).historyVersion,initial)
  const partial = sent(start+10,[discord,telegram],'Shared match')
  queue.db.prepare("UPDATE posts SET state='failed' WHERE id=?").run(partial)
  queue.db.prepare("UPDATE deliveries SET status='failed',error='hidden' WHERE postId=? AND botId=?").run(partial,telegram)
  const state = await get('state','editor')
  assert.notEqual(state.historyVersion,initial)
  assert.equal((await get('state?view=history','editor')).historyVersion,state.historyVersion)
  assert.deepEqual(state.posts,[])
  assert.equal((await get('state')).posts[0].id,partial)
  for (let i=0;i<25;i++) sent(start+20+i,[discord,telegram],'Shared match')
  for (const query of ['','?q=match']) {
    const page = await get('history'+query,'editor')
    assert.equal(page.posts.length,25)
    assert.ok(page.next)
    const next = await get('history'+(query ? query+'&' : '?')+'before='+page.next,'editor')
    assert.equal(next.next,null)
    assert.deepEqual(next.posts.map(p=>p.id),[partial])
    assert.equal(next.posts[0].state,'sent')
    assert.equal(next.posts[0].deliveries.length,1)
    assert.ok(!JSON.stringify(next).includes('hidden'))
  }
  queue.changeAccess('editor',[discord,telegram])
  const all = await get('history','editor')
  assert.equal(new Set(all.posts.map(p=>p.id)).size,25)
  assert.equal((await get('state','editor')).posts[0].id,partial)
})

test('An existing archive is indexed on upgrade and remains searchable after reopening',async t=>{
  const {sent,queue} = await fixture(t)
  const id = sent(start,undefined,'Café with Bob')
  const db = queue.db
  // Recreate the original table shape and remove the optional full-text index.
  if (queue.reader.searchable) db.exec(`DROP TRIGGER search_insert;
    DROP TRIGGER search_update; DROP TRIGGER search_delete; DROP TABLE post_search;`)
  db.exec(`DROP TRIGGER history_insert; DROP TRIGGER history_time; DROP INDEX sent_routes;
    ALTER TABLE deliveries DROP COLUMN historyAt;`)
  for (let i=0;i<2;i++) {
    const app = await createApp(db,{key:Buffer.alloc(32),deliveryEnabled:false,botFetch:assert.fail})
    const member = app.queue.scope('editor')
    for (const q of ['','café with','@example']) {
      const page = app.queue.reader.history(member,{q})
      assert.deepEqual(page.posts.map(p=>p.id),[id])
    }
    assert.equal(app.queue.reader.board(member).posts.length,0)
  }
})

test('upgrading the pre-links index retains History, queue times and full-text search for both types of post',async t=>{
  const {queue,sent}=await fixture(t)
  const oldId = sent(start,undefined,'Older post')
  const queued = queue.add({url:'https://x.com/older/status/444'},'owner').post.id
  const scheduled = queue.post(queued).scheduledAt
  const db = queue.db
  if (queue.reader.searchable) {
    db.exec(`DROP TRIGGER search_insert; DROP TRIGGER search_update; DROP TRIGGER search_delete; DROP TABLE post_search;`)
  }
  db.exec('DROP TABLE post_pairs; DROP INDEX recent_captures; ALTER TABLE posts DROP COLUMN links;')
  if (queue.reader.searchable) {
    db.exec(`CREATE VIRTUAL TABLE post_search USING fts5(authorName,handle,text,url, content='posts', columnsize=0, tokenize='trigram');
      INSERT INTO post_search(post_search) VALUES('rebuild');`)
  }
  const {queue:upgraded} = await createApp(db,{key:Buffer.alloc(32),now:()=>start,send:assert.fail,botFetch:assert.fail})
  const scope = upgraded.scope('owner')
  assert.equal(upgraded.post(queued).scheduledAt,scheduled)
  assert.equal(upgraded.post(queued).links,undefined)
  const {post} = upgraded.add({url:'https://example.org/main',links:['https://example.org/extra-link']},'owner','portal')
  db.prepare("UPDATE deliveries SET status='sent' WHERE postId=?").run(post.id)
  db.prepare("UPDATE posts SET state='sent',completedAt=? WHERE id=?").run(start+1,post.id)
  assert.deepEqual(upgraded.reader.history(scope,{q:'older post'}).posts.map(p=>p.id),[oldId])
  assert.deepEqual(upgraded.reader.history(scope,{q:'extra-link'}).posts.map(p=>p.id),[post.id])
})

test('a member sees the time of their sent copy, never the hidden rollover day',async t=>{
  const {get,queue,discord,telegram,advance}=await fixture(t)
  queue.channels.configure({previousTimeZone:queue.channels.zone(),timeZone:'UTC',
    limits:queue.bots().map(b=>({id:b.id,revision:b.revision,previousLimit:null,limit:b.id===telegram?1:null}))},'owner')
  const add=(n,targets)=>queue.add({url:'https://x.com/example/status/'+n,targets},'owner').post.id
  const first=add(901,[telegram]), mixed=add(902,[discord,telegram])
  await advance(queue.post(first).scheduledAt)
  const sentAt=queue.post(mixed).scheduledAt
  await advance(sentAt)
  assert.equal(queue.post(mixed).state,'queued')
  const sentTime=async()=> (await get('history','editor')).posts.find(p=>p.id===mixed).completedAt
  const version=async()=> (await get('state?view=history','editor')).historyVersion
  const old=await version()
  assert.equal(await sentTime(),sentAt)
  queue.db.prepare('UPDATE posts SET scheduledAt=scheduledAt+3600000 WHERE id=?').run(mixed)
  assert.equal(await version(),old)
  const late=queue.post(mixed).scheduledAt
  await advance(late)
  assert.equal(queue.post(mixed).state,'sent')
  assert.equal(await sentTime(),sentAt)
  assert.equal(await version(),old)
  assert.equal((await get('history?botId='+discord)).posts[0].completedAt,sentAt)
  assert.equal((await get('history?botId='+telegram)).posts[0].completedAt,late)
})

test('History refreshes when cancellation closes a split post without a new receipt',async t=>{
  const {get,queue,discord,telegram,advance}=await fixture(t)
  queue.changeAccess('editor',[discord,telegram])
  queue.channels.configure({previousTimeZone:queue.channels.zone(),timeZone:'UTC',
    limits:queue.bots().map(b=>({id:b.id,revision:b.revision,previousLimit:null,limit:b.id===telegram?1:null}))},'owner')
  const add=(n,targets)=>queue.add({url:'https://x.com/example/status/'+n,targets},'owner').post.id
  const first=add(951,[telegram]), split=add(952,[discord,telegram])
  await advance(queue.post(first).scheduledAt)
  const at=queue.post(split).scheduledAt
  await advance(at)
  assert.equal(queue.post(split).state,'queued')
  const page=async()=> (await get('history?botId='+discord,'editor')).posts
  const version=async()=> (await get('state?view=history','editor')).historyVersion
  assert.equal((await page()).length,0)
  const before=await version()
  queue.edit(split,{targets:[]},'owner')
  assert.equal(queue.post(split).state,'sent')
  assert.deepEqual((await page()).map(p=>[p.id,p.completedAt]),[[split,at]])
  assert.notEqual(await version(),before,'an open history page needs to fetch the newly visible receipt')
  assert.equal(await version(),(await get('state','editor')).historyVersion)
})

test('removing an older split post refreshes only members who could see the removed receipt',async t=>{
  const {get,queue,discord,telegram,sent,advance}=await fixture(t)
  queue.channels.configure({previousTimeZone:queue.channels.zone(),timeZone:'UTC',
    limits:queue.bots().map(b=>({id:b.id,revision:b.revision,previousLimit:null,limit:b.id===telegram ? 1 : null}))},'owner')
  const first=queue.add({url:'https://x.com/example/status/961',targets:[telegram]},'owner').post.id
  const split=queue.add({url:'https://x.com/example/status/962',targets:[discord,telegram]},'owner').post.id
  await advance(queue.post(first).scheduledAt)
  const at=queue.post(split).scheduledAt
  await advance(at)
  const newer=sent(at+1000,[discord])
  const listing=async()=> (await get('history','editor')).posts.map(p=>p.id)
  const version=async()=> (await get('state?view=history','editor')).historyVersion
  assert.deepEqual(await listing(),[newer,split])
  const seen=await version()
  const hidden=queue.add({url:'https://x.com/example/status/963',targets:[telegram]},'owner').post.id
  queue.remove(hidden,'owner')
  assert.equal(await version(),seen)
  queue.remove(split,'owner')
  assert.deepEqual(await listing(),[newer])
  assert.notEqual(await version(),seen)
  assert.equal(queue.channels.summary(queue.bots(),[],null).bots.find(b=>b.id===discord).sentToday,1)
})

test('History accepts copied X link variants and matches the exact status ID',async t=>{
  const {get,sent,queue}=await fixture(t)
  const wanted=sent(start)
  for(let i=1;i<=11;i++)sent(start+i)
  const supplemental=sent(start+15)
  queue.db.prepare('UPDATE posts SET links=? WHERE id=?').run('https://fxtwitter.com/project/status/998811',supplemental)
  for (const user of ['owner','editor']) {
    for (const [q,id] of [
      ['https://x.com/example/status/1?s=20',wanted],['mobile.twitter.com/example/status/1',wanted],
      ['https://fxtwitter.com/i/web/status/1',wanted],['https://www.x.com/project/status/998811?ref=test',supplemental],
      ['https://x.com/example/status/1',wanted]
    ]) {
      const result=await get('history?q='+encodeURIComponent(q),user)
      assert.deepEqual(result.posts.map(p=>p.id),[id],q)
    }
  }
})

test('History API applies filters to the current grants and rejects ambiguous or invalid choices',async t=>{
  const {get,sent,discord,telegram,queue}=await fixture(t)
  const one=sent(start,[discord,telegram])
  sent(start+1,[discord])
  queue.db.prepare('UPDATE posts SET highlighted=1 WHERE id=?').run(one)
  assert.deepEqual((await get('history?botId='+discord+'&highlightedOnly=1','editor')).posts.map(p=>p.id),[one])
  assert.equal((await get('history?botId='+telegram)).posts.length,1)
  await get('history?botId='+telegram,'editor',403)
  await get('history?botId='+discord+'&botId='+telegram,'owner',400)
  await get('history?highlightedOnly=on','owner',400)
  await get('history?highlightedOnly=0&highlightedOnly=1','editor',400)
  const poll=await get('state?view=history','editor')
  assert.deepEqual(poll.bots,[{id:discord,platform:'discord',group:'Room 101'}])
  queue.changeAccess('editor',[])
  await get('history?botId='+discord,'editor',403)
})
