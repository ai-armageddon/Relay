import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createApp } from '../server/app.js'

const start = Date.UTC(2026,0,1,12)

async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const {queue} = await createApp(db,{
    key:Buffer.alloc(32), now:()=>start, botFetch:assert.fail, send:assert.fail,
    check:async ({target})=>({name:'Sample bot',group:'Room '+target}),
  })
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES
    ('owner','owner',1,zeroblob(0),zeroblob(0)),('editor','editor',0,zeroblob(0),zeroblob(0))`)
  const news = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  const general = await queue.connect({platform:'telegram',target:'-202',token:'fixture'})
  const secret = await queue.connect({platform:'telegram',target:'-303',token:'fixture'})
  queue.changeAccess('editor',[news,general])
  let seq = 0
  // Any destination in `failed` leaves the post in the owner's active queue.
  function sent(at, targets, {text='Sample',highlighted=false,links=null,failed=[]} = {}) {
    const id = randomUUID()
    db.prepare(`INSERT INTO posts(id,url,handle,authorName,text,links,creator,createdAt,state,manual,highlighted)
      VALUES(?,?,'example','Sample',?,?,'owner',?,'queued',0,?)`)
      .run(id,'https://x.com/example/status/'+(++seq),text,links,at-10000,+highlighted)
    const delivery = db.prepare("INSERT INTO deliveries(postId,botId,status,authorizedBy) VALUES(?,?,?,'owner')")
    for (const bot of targets) delivery.run(id,bot,'sent')
    for (const bot of failed) delivery.run(id,bot,'failed')
    db.prepare('UPDATE posts SET state=?,completedAt=? WHERE id=?').run(failed.length ? 'failed' : 'sent',at,id)
    return id
  }
  const history = (as,options) => queue.reader.history(queue.scope(as),options)
  const ids = (as,options) => history(as,options).posts.map(p=>p.id)
  function pages(as,options) {
    const result = []
    let before = null
    do {
      const page = history(as,{...options,before})
      result.push(page.posts.map(p=>p.id))
      before = page.next
      assert.ok(result.length < 10,'Pagination did not finish')
    } while (before)
    return result
  }
  return {db,queue,sent,history,ids,pages,news,general,secret}
}

test('destination and highlight filters work alone and together for owners and members',async t=>{
  const {sent,ids,news,general} = await fixture(t)
  const a = sent(start+1,[news])
  const b = sent(start+2,[news],{highlighted:true})
  const c = sent(start+3,[general],{highlighted:true})
  const d = sent(start+4,[news,general])
  for (const as of ['owner','editor']) {
    assert.deepEqual(ids(as),[d,c,b,a])
    assert.deepEqual(ids(as,{botId:null,highlightedOnly:false}),[d,c,b,a])
    assert.deepEqual(ids(as,{botId:news}),[d,b,a])
    assert.deepEqual(ids(as,{botId:general}),[d,c])
    assert.deepEqual(ids(as,{highlightedOnly:true}),[c,b])
    assert.deepEqual(ids(as,{botId:news,highlightedOnly:true}),[b])
  }
})

test('filters apply before pagination, including tied timestamps',async t=>{
  const {sent,pages,news,general} = await fixture(t)
  const expected = []
  for (let i=0;i<60;i++) {
    const at = start+Math.floor(i/4)
    expected.push({at,id:sent(at,[news],{text:'Launch note',highlighted:true})})
    sent(at,[news],{text:'Launch note'})
    sent(at,[general],{text:'Launch note',highlighted:true})
    sent(at,[news],{text:'Other',highlighted:true,links:null})
  }
  const order = expected.sort((a,b)=>b.at-a.at || (a.id<b.id ? 1 : -1)).map(p=>p.id)
  for (const as of ['owner','editor']) {
    const found = pages(as,{q:'launch',botId:news,highlightedOnly:true})
    assert.deepEqual(found.map(p=>p.length),[25,25,10])
    assert.deepEqual(found.flat(),order)
    // 120 highlighted posts reached this destination, without a search.
    const feed = pages(as,{botId:news,highlightedOnly:true})
    assert.deepEqual(feed.map(p=>p.length),[25,25,25,25,20])
    assert.equal(new Set(feed.flat()).size,120)
  }
})

test('indexed, short and supplemental URL searches combine with both filters',async t=>{
  const {queue,sent,ids,news,general} = await fixture(t)
  const links = 'https://example.org/zq-extra'
  const match = sent(start,[news],{highlighted:true,links})
  sent(start+1,[news],{links})
  sent(start+2,[general],{highlighted:true,links})
  sent(start+3,[news],{highlighted:true})
  const {searchable} = queue.reader
  for (const mode of new Set([searchable,false])) {
    queue.reader.searchable = mode
    for (const as of ['owner','editor']) for (const q of ['zq-extra','ZQ']) {
      assert.deepEqual(ids(as,{q,botId:news,highlightedOnly:true}),[match],as+' '+q)
    }
  }
})

test('deleted copies still match, while unsent copies do not',async t=>{
  const {db,sent,ids,history,news,general} = await fixture(t)
  const id = sent(start,[news,general])
  db.prepare('UPDATE deliveries SET deletedAt=? WHERE postId=? AND botId=?').run(start+5,id,news)
  const unsent = sent(start+1,[general],{failed:[news]})
  for (const as of ['owner','editor']) for (const q of ['','sample']) {
    assert.deepEqual(ids(as,{q,botId:news}),[id])
    assert.equal(history(as,{q,botId:news}).posts[0].deliveries.find(d=>d.botId===news).deletedAt,start+5)
    // The member can see the failure, so this post is still active for them.
    assert.ok(!ids(as,{q,botId:general}).includes(unsent))
  }
})

test('partial history is filtered and paged without revealing the hidden failure',async t=>{
  const {sent,history,ids,news,general,secret} = await fixture(t)
  const partial = sent(start,[news],{text:'Shared match',highlighted:true,failed:[secret]})
  const plain = sent(start+1,[news],{text:'Shared match',failed:[secret]})
  assert.deepEqual(ids('editor',{botId:news}),[plain,partial])
  assert.deepEqual(ids('editor',{highlightedOnly:true}),[partial])
  assert.deepEqual(ids('editor',{botId:general}),[])
  assert.deepEqual(ids('owner',{botId:news}),[])
  for (let i=0;i<25;i++) sent(start+10+i,[news],{text:'Shared match',highlighted:true})
  for (const q of ['','match']) {
    const options = {q,botId:news,highlightedOnly:true}
    const first = history('editor',options)
    assert.equal(first.posts.length,25)
    const last = history('editor',{...options,before:first.next})
    assert.deepEqual(last.posts.map(p=>p.id),[partial])
    assert.equal(last.next,null)
    assert.equal(last.posts[0].state,'sent')
    assert.ok(!JSON.stringify(last).includes(secret))
  }
})

test('forbidden and unknown destinations get the same refusal, with or without matches',async t=>{
  const {queue,sent,history,news,secret} = await fixture(t)
  sent(start,[news,secret],{text:'Shared match'})
  const refusal = (as,options) => {
    try { history(as,options) } catch ({status,message}) { return {status,message} }
    assert.fail('Expected a refusal')
  }
  const unknown = refusal('editor',{botId:randomUUID()})
  assert.equal(unknown.status,403)
  assert.deepEqual(refusal('editor',{botId:secret}),unknown)
  assert.deepEqual(refusal('editor',{botId:secret,q:'match',highlightedOnly:true}),unknown)
  assert.deepEqual(refusal('editor',{botId:''}),unknown)
  assert.deepEqual(refusal('owner',{botId:randomUUID()}),unknown)
  // Matching a permitted copy must not disclose the other route.
  const page = history('editor',{botId:news})
  assert.equal(page.posts.length,1)
  assert.ok(!JSON.stringify(page).includes(secret))
  assert.ok(!JSON.stringify(page).includes('Room -303'))
  queue.changeAccess('editor',[])
  assert.deepEqual(refusal('editor',{botId:news}),unknown)
  assert.deepEqual(history('editor',{highlightedOnly:true}),{posts:[],next:null})
})

test('filter values are validated',async t=>{
  const {history,news} = await fixture(t)
  for (const options of [{botId:1},{botId:[news]},{botId:{}},{highlightedOnly:'true'},{highlightedOnly:1},
    {highlightedOnly:null},{botId:news,before:'invalid'}]) {
    assert.throws(()=>history('owner',options),{status:400},JSON.stringify(options))
  }
})

test('a cursor uses the latest visible receipt, with no duplicate older copies on later pages',async t=>{
  const {db,news,general,secret,history,sent}=await fixture(t)
  const rows=[]
  const update=db.prepare("UPDATE deliveries SET sentAt=?,historyAt=? WHERE postId=? AND botId=?")
  for (let n=0;n<75;n++) {
    const id=sent(start+100000-n,[news,general,secret],{highlighted:n%2===0,text:'Release match'})
    const early=start+Math.floor(n/3), late=start+1000+Math.floor(n/4)
    update.run(early,early,id,news)
    update.run(late,late,id,general)
    update.run(start+100000-n,start+100000-n,id,secret)
    rows.push({id,early,late,marked:n%2===0})
  }
  for (const q of ['','ma','release']) for (const botId of [null,news]) for (const highlightedOnly of [false,true]) {
    const which=botId===null?'late':'early'
    const expected=rows.filter(p=>!highlightedOnly || p.marked).sort((a,b)=>b[which]-a[which] || (a.id<b.id?1:-1))
    const found=[]
    let before=null
    do {
      const page=history('editor',{q,botId,highlightedOnly,before})
      found.push(...page.posts.map(p=>[p.id,p.completedAt]))
      before=page.next
      assert.ok(found.length<=expected.length)
    } while (before)
    assert.deepEqual(found,expected.map(p=>[p.id,p[which]]))
  }
})

test('a legacy whole-post history index is upgraded to receipt times without changing the sent records',async t=>{
  const {db,news,secret,sent}=await fixture(t)
  const id=sent(start,[news,secret])
  db.prepare("UPDATE deliveries SET sentAt=? WHERE botId=? AND postId=?").run(start-500,news,id)
  db.exec("PRAGMA user_version=0")
  const read=async()=>{
    const {queue}=await createApp(db,{key:Buffer.alloc(32),now:()=>start,botFetch:assert.fail,send:assert.fail})
    const page=queue.reader.history(queue.scope('editor'))
    assert.equal(page.posts[0].completedAt,start-500)
    assert.equal(queue.reader.history(queue.scope('owner')).posts[0].completedAt,start)
    assert.equal(db.prepare('SELECT count(*) AS n FROM deliveries WHERE postId=?').get(id).n,2)
  }
  await read()
  await read()
})

for (const version of [0,1]) test('upgrading a partial delivery keeps its old date and does not charge today, version '+version,async t=>{
  const {db,queue,news,secret,sent}=await fixture(t)
  const old=start-4*86400_000
  queue.settings({daily:{start:'09:00',end:'22:00',timeZone:'UTC',limit:1}})
  const id=sent(old,[news],{failed:[secret]})
  // The original confirmed copy predates provider message IDs. A grant for
  // the failed copy is absent, so startup will cancel it and close the post.
  db.prepare("UPDATE deliveries SET authorizedBy='editor' WHERE postId=? AND botId=?").run(id,secret)
  db.prepare("UPDATE deliveries SET historyAt=NULL WHERE postId=?").run(id)
  db.exec('DROP INDEX IF EXISTS channel_sends_by_post')
  if (version===0) db.exec('DROP TABLE channel_sends')
  db.exec('PRAGMA user_version='+version)
  for (let i=0;i<2;i++) {
    const {queue:next}=await createApp(db,{key:Buffer.alloc(32),now:()=>start,botFetch:assert.fail,send:assert.fail})
    assert.equal(next.post(id).state,'sent')
    assert.equal(next.sentToday(),0)
    assert.equal(next.channels.summary(next.bots(),[],null).bots.find(b=>b.id===news).sentToday,0)
    for (const role of ['owner','editor']) {
      const row=next.reader.history(next.scope(role)).posts.find(p=>p.id===id)
      assert.equal(row.completedAt,old)
      assert.equal(row.deliveries[0].sentAt,undefined)
    }
    assert.deepEqual(db.prepare('SELECT botId,sentAt FROM channel_sends WHERE postId=?').all(id)
      .map(row=>[row.botId,row.sentAt]),[[news,old]])
  }
})

test('a later private retry keeps the legacy receipt time and history version of another member',async t=>{
  const {db,news,secret,sent}=await fixture(t)
  const old=start-2*86400_000
  const id=sent(old,[news],{failed:[secret]})
  db.prepare('UPDATE posts SET undoUntil=? WHERE id=?').run(old,id)
  db.exec('PRAGMA user_version=0')
  let now=start
  const {queue}=await createApp(db,{key:Buffer.alloc(32),now:()=>now,botFetch:assert.fail,
    send:async bot=>{assert.equal(bot.id,secret);return 'synthetic'}})
  const read=()=>queue.reader.history(queue.scope('editor'),{botId:news}).posts[0].completedAt
  const fingerprint=()=>queue.reader.board(queue.scope('editor'),true).historyVersion
  assert.equal(read(),old)
  const before=fingerprint()
  queue.edit(id,{mode:'auto'},'owner')
  now=queue.post(id).scheduledAt
  await queue.tick()
  assert.equal(queue.post(id).state,'sent')
  assert.equal(read(),old)
  assert.equal(fingerprint(),before)
})
