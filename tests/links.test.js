import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createApp } from '../server/app.js'

const primary = 'https://example.org/demo?v=2#video'
const repo = 'https://github.com/example/project#build-zq'
const xPost = 'https://x.com/demo/status/123'

// Use the portal and extension APIs in-process. The only recipient is the mock.
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.UTC(2026,0,1,8)
  const send = t.mock.fn(async ()=>'mock receipt')
  const options = {key:Buffer.alloc(32),now:()=>now,send,botFetch:assert.fail,
    check:async ({target})=>({name:'Sample bot',group:target})}
  let {server,queue,accounts} = await createApp(db,options)
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash)
    VALUES ('owner','Owner',1,zeroblob(0),zeroblob(0)),('ed','Editor',0,zeroblob(0),zeroblob(0))`)
  const shared = await queue.connect({platform:'discord',target:'101',token:'mock'})
  const privateBot = await queue.connect({platform:'telegram',target:'-202',token:'mock'})
  queue.changeAccess('ed',[shared])
  function client(auth) {
    return async (method,path,body={},expected=200)=>{
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      Object.assign(req,{method,url:'/api/'+path,headers:{'content-type':'application/json',...auth}})
      const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await server.listeners('request')[0](req,res)
      assert.equal(res.status,expected,method+' '+path+' returned '+res.status)
      return res.data
    }
  }
  return {
    owner:client({cookie:'relay='+accounts.newSession('owner')}),
    editor:client({cookie:'relay='+accounts.newSession('ed')}),
    extension:client({authorization:'Bearer '+accounts.issueKey('owner')}),
    shared,privateBot,send,
    reopen:async ()=>{({server,queue}=await createApp(db,options))},
    run:async time=>{now=time;await queue.tick()},
  }
}

test('a manual web post keeps its supplemental links through hold, restart, delivery and History search',async t=>{
  const {owner,editor,shared,reopen,run,send} = await fixture(t)
  const links = [repo,'http://docs.example.org/guide?a=1&b=2']
  const text = 'Internal note'
  const {post} = await editor('POST','posts',{url:primary,links,text,hold:true})
  assert.equal(post.state,'held')
  await reopen()
  const [item] = (await owner('GET','state')).posts
  assert.equal(item.webLink,true)
  assert.equal(item.authorName,'example.org')
  assert.equal(item.url,primary)
  assert.equal(item.text,text)
  assert.deepEqual(item.links,links)
  assert.deepEqual(item.deliveries.map(d=>d.botId),[shared])
  await editor('PATCH','posts/'+post.id,{mode:'auto'})
  await run((await editor('GET','state')).posts[0].scheduledAt)
  assert.equal(send.mock.callCount(),1)
  const delivered = send.mock.calls[0].arguments[1]
  assert.equal(delivered.url,primary)
  assert.deepEqual(delivered.links,links)
  await reopen()
  for (const q of ['example.org/demo','PROJECT#build','zq']) {
    const {posts} = await editor('GET','history?q='+encodeURIComponent(q))
    assert.deepEqual(posts.map(p=>p.id),[post.id],q)
    assert.deepEqual(posts[0].links,links)
    assert.equal(posts[0].webLink,true)
  }
  await owner('PATCH','users/ed/access',{botIds:[]})
  assert.deepEqual((await editor('GET','history?q=project')).posts,[])
})

test('a web URL ending in /status/123 neither collides with X nor creates a checkmark',async t=>{
  const {owner,extension} = await fixture(t)
  const url = 'https://example.org/status/123'
  const web = await owner('POST','posts',{url})
  assert.deepEqual((await extension('GET','extension/saved')).posts,[])
  const {post} = await owner('POST','posts',{url:'https://mobile.twitter.com/demo/status/123?s=20',links:[repo]})
  const item = (await owner('GET','state')).posts.find(p=>p.id===post.id)
  assert.equal(item.url,xPost)
  assert.ok(!item.webLink)
  assert.deepEqual(item.links,[repo])
  await extension('POST','posts',{url:'https://fxtwitter.com/i/status/123'},409)
  await extension('POST','extension/remove',{id:web.post.id,statusId:'123'},409)
  await owner('POST','posts',{url:'https://EXAMPLE.org:443/status/123'},409)
  await owner('POST','posts',{url:'https://other.example.org/status/123'})
  await owner('POST','posts',{url:url+'?version=2'})
  assert.equal((await owner('GET','state')).posts.length,4)
})

test('manual URL duplicate checks honor destination visibility and block overlaps on edit',async t=>{
  const {owner,editor,privateBot,shared} = await fixture(t)
  const {post} = await owner('POST','posts',{url:primary,links:[repo],targets:[privateBot]})
  assert.deepEqual((await editor('GET','state')).posts,[])
  await editor('POST','posts',{url:primary,targets:[privateBot]},403)
  await editor('POST','posts',{url:primary})
  await owner('PATCH','posts/'+post.id,{targets:[privateBot,shared]},409)
  const [visible] = (await editor('GET','state')).posts
  assert.ok(!JSON.stringify(visible).includes(repo))
})

test('a member can find a supplemental link in their completed part of a shared post',async t=>{
  const {owner,editor,privateBot,shared,run,send} = await fixture(t)
  const {post} = await owner('POST','posts',{url:xPost,links:[repo]})
  send.mock.mockImplementation(async bot=>{
    if (bot.id===privateBot) throw new Error('Mock provider failure')
  })
  await run((await owner('GET','state')).posts[0].scheduledAt)
  const lookup = 'history?q=github.com'
  assert.deepEqual((await owner('GET',lookup)).posts,[])
  const [item] = (await editor('GET',lookup)).posts
  assert.equal(item.id,post.id)
  assert.deepEqual(item.links,[repo])
  assert.deepEqual(item.deliveries.map(d=>d.botId),[shared])
})

test('manual submissions reject malformed, duplicated and oversized links before saving anything',async t=>{
  const {owner} = await fixture(t)
  for (const value of [null,42,{},'','/post','ftp://example.org/repo','javascript:alert(1)',
    'https://user:password@example.org','https://example.org/a b','https://example.org/a\nhttps://example.org/b']) {
    await owner('POST','posts',{url:value},400)
    await owner('POST','posts',{url:primary,links:[repo,value]},400)
  }
  for (const links of [null,repo,{},[primary],[repo,repo]]) {
    await owner('POST','posts',{url:primary,links},400)
  }
  await owner('POST','posts',{url:xPost,links:['https://fxtwitter.com/i/status/123']},400)
  const atLimit = repo.padEnd(2000-primary.length-1,'a')
  await owner('POST','posts',{url:primary,links:[atLimit+'a']},400)
  assert.deepEqual((await owner('GET','state')).posts,[])
  await owner('POST','posts',{url:primary,links:[atLimit]})
})

test('the X extension cannot submit arbitrary web links or attach supplemental links',async t=>{
  const {owner,extension} = await fixture(t)
  await extension('POST','posts',{url:primary},400)
  await extension('POST','posts',{url:xPost,links:[repo]},400)
  assert.deepEqual((await owner('GET','state')).posts,[])
})
