import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createApp } from '../server/app.js'

const minute = 60_000
const hour = 60 * minute
const zone = 'America/Los_Angeles'
const formatDay = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
const window = {start:'01:30',end:'22:00',timeZone:zone}
// Each start is a local midnight two days before the clocks change.
// The change day itself runs from one local midnight to the next.
const seasons = [
  {name:'spring',seed:11,start:Date.UTC(2026,2,6,8),day:[Date.UTC(2026,2,8,8),Date.UTC(2026,2,9,7)]},
  {name:'autumn',seed:29,start:Date.UTC(2026,9,30,7),day:[Date.UTC(2026,10,1,7),Date.UTC(2026,10,2,8)]},
]

// The real handler, pipeline and schema. The test keeps its own record of chosen
// routes and confirmed messages, and never asks Relay whether a send was allowed.
async function fixture(t,{start,daily}) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = start, app, main, hang, attempts = 0, failures = 0, chaos = false, seq = 0
  const caps = new Map(), routes = new Map(), marked = new Set()
  const confirmed = new Map(), blocked = new Set(), violations = []
  const today = ()=>formatDay.format(now)
  const count = botId=>[...confirmed.values()].filter(m=>m.botId===botId && m.day===today()).length
  const full = botId=>count(botId)>=(caps.get(botId) ?? Infinity)
  const network = async ()=>{violations.push('network access');throw new Error('No network')}
  t.mock.method(globalThis,'fetch',network)

  // Relay turns a provider exception into a failed delivery, so an assertion
  // thrown here would be swallowed. Collect violations and check them outside.
  async function send(bot,post) {
    const key = post.id+'/'+bot.id
    const flag = (bad,reason)=>{if (bad) violations.push(`${reason}: room ${bot.target} on ${today()}`)}
    flag(bot.platform!=='discord' || bot.token!=='fixture','unexpected provider route')
    flag(!routes.get(post.id)?.has(bot.id),'destination was not selected')
    flag(bot.id===main && !marked.has(post.id),'unmarked post on main')
    flag(confirmed.has(key),'confirmed message repeated')
    flag(blocked.has(key),'failed copy retried without a request')
    flag(full(bot.id),'daily cap exceeded')
    attempts++
    if (hang && bot.id===hang.botId) {
      blocked.add(key)
      hang.started()
      hang = null
      return new Promise(()=>{})
    }
    if (chaos && attempts%4===0) {
      failures++
      blocked.add(key)
      throw new Error('Simulated failure')
    }
    confirmed.set(key,{botId:bot.id,postId:post.id,day:today(),at:now})
    return String(1000+attempts)
  }
  async function reopen() {
    app = await createApp(db,{key:Buffer.alloc(32),now:()=>now,send,botFetch:network,
      check:async ({target,threadId})=>({name:'Fixture',group:'Room '+target,threadId})})
    t.mock.method(app.accounts,'session',id=>app.accounts.list().find(a=>a.id===id))
  }
  async function call(method,path,body={}) {
    const headers = {'content-type':'application/json',cookie:'relay=owner'}
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers,url:'/api/'+path})
    const res = {setHeader(){},writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await app.server.listeners('request')[0](req,res)
    assert.notEqual(res.status,500,method+' '+path)
    return res
  }
  async function request(...args) {
    const {status,data} = await call(...args)
    assert.equal(status,200,args[0]+' '+args[1]+': '+JSON.stringify(data))
    return data
  }

  await reopen()
  db.exec("INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES('owner','Owner',1,zeroblob(0),zeroblob(0))")
  const ids = []
  for (const target of ['101','102','103','104']) ids.push(await app.queue.connect({platform:'discord',target,token:'fixture'}))
  main = ids[0]
  ids.forEach((id,i)=>caps.set(id,[1,2,3,null][i]))
  await request('PATCH','settings',{daily})
  await request('PATCH','settings/highlights',{mainBotId:main,previousMainBotId:null,revision:0})
  const {limitTimeZone,bots} = await request('GET','state')
  await request('PATCH','settings/channel-limits',{timeZone:zone,previousTimeZone:limitTimeZone,
    limits:bots.map(b=>({id:b.id,revision:b.revision,limit:caps.get(b.id),previousLimit:b.dailyLimit}))})

  const highlight = highlighted=>({highlighted,mainBotId:main,mainRevision:0})
  const scheduledAt = id=>db.prepare('SELECT scheduledAt FROM posts WHERE id=?').get(id).scheduledAt
  const pending = id=>db.prepare("SELECT botId FROM deliveries WHERE postId=? AND status='pending'").all(id).map(d=>d.botId)
  const revisions = id=>Object.fromEntries(pending(id).map(botId=>[botId,0]))
  // Without explicit targets a capture goes to every destination except main.
  async function add(targets,starred=!!targets?.includes(main)) {
    const url = 'https://x.com/fixture/status/'+(++seq)
    const {post:{id}} = await request('POST','posts',{url,targets,...(starred && highlight(true))})
    routes.set(id,new Set(targets ?? ids.slice(1)))
    if (starred) marked.add(id)
    return id
  }
  const confirm = id=>call('POST','posts/'+id+'/send-now',{scheduledAt:scheduledAt(id),targets:pending(id),revisions:revisions(id)})
  const expected = ()=>[...routes].flatMap(([id,set])=>[...set].map(botId=>id+'/'+botId))
  return {
    ids,reopen,request,call,add,confirmed,expected,
    failures:()=>failures, now:()=>now, chaos:value=>{chaos=value},
    outstanding:()=>expected().some(key=>!confirmed.has(key)),
    // Unlinked, queued posts with no delivery started.
    editable:()=>db.prepare(`SELECT id FROM posts p WHERE state='queued'
      AND NOT EXISTS (SELECT 1 FROM post_pairs WHERE p.id IN (firstId,secondId))
      AND NOT EXISTS (SELECT 1 FROM deliveries WHERE postId=p.id AND status!='pending') ORDER BY rowid`).all().map(p=>p.id),
    manual:(id,time)=>request('PATCH','posts/'+id,{mode:'manual',scheduledAt:time}),
    async mark(id) {
      const value = !marked.has(id)
      await request('PATCH','posts/'+id,highlight(value))
      if (value) {marked.add(id);routes.get(id).add(main)}
      else {marked.delete(id);routes.get(id).delete(main)}
    },
    pair:(...posts)=>{
      const [first,second] = posts.map(id=>({id,state:'queued',manual:false,dayChoice:null,scheduledAt:scheduledAt(id),revisions:revisions(id)}))
      return call('POST','posts/pair',{first,second})
    },
    async sendNow(id) {
      now += 11_000
      const before = attempts, refused = pending(id).some(full)
      const {status} = await confirm(id)
      assert.ok(refused ? status===409 : [200,502].includes(status),'Send now returned '+status+(refused ? ' at' : ' below')+' the cap')
      if (refused) assert.equal(attempts,before)
    },
    // Lose the process while the provider still has an unconfirmed message.
    async crash(id,botId) {
      now += 11_000
      const started = new Promise(resolve=>{hang={botId,started:resolve}})
      await Promise.race([started,confirm(id).then(({status})=>assert.fail('Delivery ended early with '+status))])
      await reopen()
    },
    async retry() {
      for (const {id} of db.prepare(`SELECT DISTINCT p.id FROM posts p JOIN deliveries d ON d.postId=p.id
        WHERE p.state!='sent' AND d.status!='sent' AND (p.state IN ('held','failed') OR d.status='failed') ORDER BY p.rowid`).all()) {
        await request('PATCH','posts/'+id,{mode:'auto'})
        for (const botId of routes.get(id)) blocked.delete(id+'/'+botId)
      }
    },
    // Poll at most once a minute, skipping the minutes with nothing due.
    async run(end) {
      for (let i=0;;i++) {
        assert.ok(i<400,'the worker keeps replanning without finishing')
        const next = db.prepare("SELECT min(scheduledAt) AS at FROM posts WHERE state='queued'").get().at
        if (next===null || Math.max(now+minute,next)>end) break
        now = Math.max(now+minute,next)
        await app.queue.tick()
      }
      now = Math.max(now,end)
      assert.deepEqual(violations,[])
      const state = await request('GET','state')
      assert.deepEqual(state.bots.map(b=>[b.id,b.sentToday]),state.bots.map(b=>[b.id,count(b.id)]))
    },
  }
}

for (const {name,seed,start,day} of seasons) for (const daily of [null,window]) {
  const mode = name+', '+(daily ? 'daily' : 'buffer')+' mode'

  test('mixed work over several days and restarts keeps every delivery rule, '+mode,async t=>{
    const f = await fixture(t,{start,daily})
    const [main,news,chat,open] = f.ids
    let value = seed
    const random = ()=>(value=(value*1664525+1013904223)%2**32)/2**32
    const pick = list=>list[Math.floor(random()*list.length)]
    const some = ()=>[news,chat,open].filter(()=>random()<0.5)

    // One copy is confirmed and another is in flight when the server stops.
    await f.crash(await f.add([chat,open]),open)
    assert.equal(f.confirmed.size,1)
    const plain = await f.add([open])
    assert.equal((await f.call('PATCH','posts/'+plain,{targets:[main]})).status,400)
    await f.add([open],true) // Marked, but main was deliberately left out.
    assert.equal((await f.pair(await f.add([main]),await f.add([main,open]))).status,409)
    f.chaos(true)

    for (let turn=0;turn<20;turn++) {
      const kind = random(), others = some()
      const fresh = await f.add(kind<0.25 ? undefined : kind<0.65 ? (others.length ? others : [news]) : [main,...others])
      if (turn%4===0) {
        const pair = [await f.add([news,open]),await f.add([main,news])]
        assert.equal((await f.pair(...pair)).status,200)
      }
      if (turn%2===1) await f.manual(fresh,f.now()+Math.floor(2+random()*330)*minute)
      if (turn%4===3) await f.retry()
      if (turn%4===2) await f.mark(pick(f.editable()))
      // Unmarking a post that was only for main holds it, which can empty this list.
      const candidates = f.editable()
      if (turn%4!==0 && candidates.length) await f.sendNow(pick(candidates))
      if (turn%3===2) await f.reopen()
      await f.run(start+(turn+1)*6*hour)
    }
    assert.ok(f.failures()>0)

    // Once the provider recovers, everything still selected goes out exactly once.
    f.chaos(false)
    for (let i=0;i<40 && f.outstanding();i++) {
      await f.retry()
      if (i%5===0) await f.reopen()
      await f.run(f.now()+24*hour)
    }
    assert.deepEqual([...f.confirmed.keys()].sort(),f.expected().sort())
  })

  test('the cap follows local midnight on the day the clocks change, '+mode,async t=>{
    const [from,to] = day
    const f = await fixture(t,{start:from-hour,daily})
    const posts = []
    for (const time of [from-minute,from,to-2*minute,to-minute,to]) {
      posts.push(await f.add([f.ids[1]]))
      await f.manual(posts.at(-1),time)
    }
    const sent = ()=>[...f.confirmed.values()].map(m=>m.postId)
    await f.run(from+hour)
    await f.reopen()
    // The first belongs to the day before. The fourth is over the cap of two.
    await f.run(to-1)
    assert.deepEqual(sent(),posts.slice(0,3))
    await f.reopen()
    await f.run(to+23*hour)
    assert.deepEqual(sent().sort(),[...posts].sort())
    assert.ok([...f.confirmed.values()].slice(3).every(m=>m.at>=to))
  })
}
