// Optional repeatable stress test. No HTTP listener, files, or provider calls.
// npm run test:routing -- <queue count> <first seed>
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Pipeline } from '../../server/pipeline.js'
import { localDate } from '../../server/daily.js'

const count=Number(process.argv[2] ?? 140)
const first=Number(process.argv[3] ?? 0)
assert(Number.isSafeInteger(count) && count>0 && count<=50000,'Choose 1 to 50,000 queues.')
assert(Number.isSafeInteger(first) && first>=0 && Number.isSafeInteger(first+count),'Choose a nonnegative seed.')
globalThis.fetch=()=>assert.fail('Network unavailable in routing tests')
const variants=['buffer','daily','member','manual','capped','short','edge']
const zones=['America/Los_Angeles','UTC','Pacific/Auckland','Asia/Kathmandu','Australia/Lord_Howe',
  'Europe/Berlin','America/St_Johns','America/Santiago','Africa/Casablanca','Pacific/Chatham',
  'America/Havana','America/Sao_Paulo','Asia/Beirut','Asia/Tokyo','America/Asuncion','Asia/Gaza',
  'Antarctica/Troll','Europe/Dublin','Pacific/Kiritimati','America/New_York']
const dates=[Date.UTC(2026,2,6),Date.UTC(2026,9,29),Date.UTC(2027,2,25),Date.UTC(2026,8,4),Date.UTC(2027,3,1)]
const totals={queues:0,posts:0,receipts:0,forecasts:0}
const minute=60_000

async function exercise(db,seed,variant) {
  // Use the seed alone to reproduce any queue, independent of previous runs.
  let n=seed+479227
  const random=()=>((n=(Math.imul(n,1664525)+1013904223)>>>0)/4294967296)
  for (let i=0;i<5;i++) random()
  const pick=choices=>choices[Math.floor(random()*choices.length)]
  const timeZone=zones[seed%zones.length]
  const daily=!['buffer','edge'].includes(variant) && (!['manual','member'].includes(variant) || seed%2===0)
  const start=dates[Math.floor(seed/variants.length)%dates.length]+Math.floor(random()*1440)*minute
  let now=start
  const caps=[1+seed%3,pick([1,2,3,4,5]),null]
  const routes=[],posts=[],destinations=[]
  const receipts=new Map(),usage=new Map()
  // Provider exceptions normally become a failed post. Preserve any assertion
  // failure separately so the runner reports it with the originating seed.
  let violation
  function open() {
    return new Pipeline(db,{key:Buffer.alloc(32),now:()=>now,deliveryEnabled:true,
      check:async ({target})=>({name:'Fixture',group:'Room '+target}),botFetch:assert.fail,checkIdentity:assert.fail,
      send:async (bot,post)=>{
        const room=routes.indexOf(bot.id),index=posts.indexOf(post.id)
        const day=localDate(timeZone,now),key=index+'-'+room
        const bucket=day+'-'+room,used=(usage.get(bucket) ?? 0)+1
        try {
          assert(destinations[index].includes(room),'unselected channel')
          assert(room!==0 || post.highlighted,'ordinary post on main')
          assert(!receipts.has(key),'duplicate confirmed copy')
          assert(used<=(caps[room] ?? Infinity),'daily maximum exceeded')
          usage.set(bucket,used)
          receipts.set(key,{index,room,day})
          return String(receipts.size)
        } catch (error) {
          violation=error
          throw error
        }
      }})
  }
  let queue=open()
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES
    ('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Member',0,zeroblob(0),zeroblob(0))`)
  for (const target of ['101','102','103']) routes.push(await queue.connect({platform:'discord',target,token:'fixture'}))
  queue.changeAccess('member',routes)
  const mainBotId=routes[0]
  queue.configureHighlights({mainBotId,previousMainBotId:null,revision:0},'owner')
  queue.settings(daily ? {daily:{start:'07:00',end:variant==='short'?'07:05':'22:00',timeZone,
    ...(variant==='capped' && {limit:pick([1,2,3,6])})}} : {buffer:variant==='edge' ? pick([20,120,480,720]) : 1})
  queue.channels.configure({timeZone,previousTimeZone:queue.channels.zone(),
    limits:routes.map((id,i)=>({id,revision:0,previousLimit:null,limit:caps[i]}))},'owner')

  const size=7+Math.floor(random()*12)
  for (let i=0;i<size;i++) {
    const rooms=pick([[0],[0,1],[0,1,2],[0,2],[1],[1,2],[2],[0,1],[0]])
    const actor=variant==='member' && random()<0.56 ? 'member' : 'owner'
    const {post}=queue.add({url:'https://example.invalid/'+i,targets:rooms.map(j=>routes[j]),
      ...(rooms.includes(0) && {highlighted:true,mainBotId,mainRevision:0})},actor,'portal')
    posts.push(post.id)
    destinations.push(rooms)
    if (variant==='manual' && random()<0.3) {
      queue.edit(post.id,{mode:'manual',scheduledAt:start+minute*(1+Math.floor(random()*2600))},actor)
    }
  }
  function forecast() {
    const board=queue.list(queue.scope('owner'))
    const entries=queue.channels.summary(queue.bots(),board,mainBotId).channelPlan.entries
    const result=entries.map(e=>({index:posts.indexOf(e.postId),room:routes.indexOf(e.botId),day:e.day}))
    // The portal uses the card's scheduled day for an unlimited destination
    // unless the forecast explicitly moves its copy to a different day.
    for (const post of board) if (post.deliveries.some(d=>d.status==='pending' && d.botId===routes[2]) &&
        !entries.some(e=>e.botId===routes[2] && e.postId===post.id)) {
      result.push({index:posts.indexOf(post.id),room:2,day:localDate(timeZone,post.scheduledAt)})
    }
    return result
  }
  const prediction=forecast()
  const next=db.prepare("SELECT min(scheduledAt) AS due FROM posts WHERE state='queued'")
  for (let turn=1;turn<=size*6;turn++) {
    const {due}=next.get()
    if (due===null) break
    now=Math.max(now,due)
    if (turn===3 || turn===size || turn%13===0) {
      const before=forecast()
      queue=open()
      assert.deepEqual(forecast(),before,'reopening changed the forecast')
    }
    await queue.tick()
    if (violation) throw violation
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM posts WHERE state!='sent'").get().n,0,'queue did not drain')
  assert.equal(receipts.size,destinations.flat().length)
  assert.equal(prediction.length,receipts.size)
  for (const entry of prediction) assert.deepEqual(receipts.get(entry.index+'-'+entry.room),entry,'forecast differed from delivery')
  for (const room of [0,1]) if (variant!=='manual') {
    const days=[...receipts.values()].filter(r=>r.room===room).sort((a,b)=>a.index-b.index).map(r=>r.day)
    assert.deepEqual(days,[...days].sort(),'a later automatic post took an earlier day')
  }
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
  totals.queues++
  totals.posts+=size
  totals.receipts+=receipts.size
  totals.forecasts+=prediction.length
}

for (let seed=first;seed<first+count;seed++) {
  const db=new DatabaseSync(':memory:')
  const variant=variants[seed%variants.length]
  try {
    await exercise(db,seed,variant)
  } catch (error) {
    console.error('Reproduce',variant,'with npm run test:routing -- 1',seed)
    throw error
  } finally { db.close() }
  if (totals.queues%500===0) console.log(totals.queues,'synthetic queues verified')
}
console.log('Passed',JSON.stringify(totals))
