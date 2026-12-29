import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Pipeline } from '../server/pipeline.js'

const day = n => '2026-01-0'+n
const dayOf = time => new Date(time).toISOString().slice(0,10)
const modes = {buffer:null, daily:{start:'09:00',end:'22:00',timeZone:'UTC'}}

// An in-memory queue at noon on January 1. Sends are recorded locally.
async function fixture(t,daily,{generalLimit=1,newsLimit=null,buffer=5}={}) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.UTC(2026,0,1,12), seq = 0
  const sends = []
  const queue = new Pipeline(db,{key:Buffer.alloc(32),now:()=>now,botFetch:assert.fail,checkIdentity:assert.fail,
    check:async ({target})=>({name:'Fixture',group:'Room '+target}),
    send:async (bot,post)=>{
      sends.push({postId:post.id,botId:bot.id,time:now})
      return String(sends.length)
    }})
  db.exec(`INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES
    ('owner','Owner',1,zeroblob(0),zeroblob(0)),('member','Member',0,zeroblob(0),zeroblob(0))`)
  const general = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  const news = await queue.connect({platform:'discord',target:'102',token:'fixture'})
  const open = await queue.connect({platform:'discord',target:'103',token:'fixture'})
  queue.changeAccess('member',[general,news,open])
  queue.configureHighlights({mainBotId:general,previousMainBotId:null,revision:0},'owner')
  queue.settings({daily,buffer})
  queue.channels.configure({timeZone:'UTC',previousTimeZone:queue.channels.zone(),
    limits:queue.bots().map(({id,revision,dailyLimit})=>({id,revision,previousLimit:dailyLimit,
      limit:id===general ? generalLimit : id===news ? newsLimit : null}))},'owner')

  const board = ()=>queue.reader.board(queue.scope('owner')).posts
  const f = {
    general, news, open,
    add:(targets,actor='owner')=>queue.add({url:'https://x.com/fixture/status/'+(++seq),targets,
      ...(targets.includes(general) && {highlighted:true,mainBotId:general,mainRevision:0})},actor,'portal').post.id,
    at:time=>{now=time},
    scheduledDay:id=>dayOf(queue.post(id).scheduledAt),
    later:id=>queue.edit(id,{day:'next'},'owner'),
    estimates:()=>queue.channels.summary(queue.bots(),board(),general).channelPlan.entries,
    forecast:(bot=general)=>Object.fromEntries(queue.channels.summary(queue.bots(),board(),general).channelPlan.entries
      .filter(e=>e.botId===bot).map(e=>[e.postId,e.day])),
    delivered:(bot=general)=>Object.fromEntries(sends.filter(s=>s.botId===bot).map(s=>[s.postId,dayOf(s.time)])),
    received:botId=>sends.filter(s=>s.botId===botId).map(s=>s.postId),
    // Advance to the next due time, or poll at once if it has already passed.
    async step() {
      const next = board().find(p=>p.state==='queued')
      if (!next) return false
      now = Math.max(now,next.scheduledAt)
      await queue.tick()
      return true
    },
    async drain() {
      for (let i=0;i<20;i++) if (!await f.step()) return
      assert.fail('The queue did not settle.')
    },
  }
  return f
}

for (const moved of [false,true]) test('a resumed post frees a slot for an unlimited channel'+(moved?' unless its day was chosen':''),async t=>{
  const f=await fixture(t,{...modes.daily,limit:2},{newsLimit:1})
  // The two remaining copies of the second post use one slot tomorrow.
  // That displaces two single-channel reservations and leaves one gap.
  f.add([f.general,f.news])
  f.add([f.general,f.news,f.open])
  f.add([f.general])
  f.add([f.news])
  const fresh=f.add([f.open])
  assert.equal(f.scheduledDay(fresh),day(3))
  if (moved) f.later(fresh)
  const entry=f.estimates().find(e=>e.postId===fresh && e.botId===f.open)
  if (moved) {
    assert.equal(f.scheduledDay(fresh),day(4))
    assert.equal(entry,undefined)
  } else assert.deepEqual(entry,{postId:fresh,botId:f.open,day:day(2),earlier:true,delayed:false})
  await f.drain()
  assert.equal(f.delivered(f.open)[fresh],moved ? day(4) : day(2))
})

test('a workspace limit can defer even a destination with no channel cap',async t=>{
  const f=await fixture(t,{...modes.daily,limit:2})
  f.add([f.general])
  f.add([f.general,f.news])
  f.add([f.news])
  const last=f.add([f.open])
  assert.equal(f.scheduledDay(last),day(2))
  const entry=f.estimates().find(e=>e.postId===last && e.botId===f.open)
  assert.deepEqual(entry,{postId:last,botId:f.open,day:day(3),delayed:true})
  await f.drain()
  assert.equal(f.delivered(f.open)[last],day(3))
})

for (const [rule,daily] of Object.entries({
  'two workspace slots':{...modes.daily,limit:2},
  'a two-minute window':{start:'12:05',end:'12:06',timeZone:'UTC'}
})) test('a resumed highlight takes one slot on its new day with '+rule,async t=>{
  const f=await fixture(t,daily,{newsLimit:20})
  const first=f.add([f.general])
  const mixed=f.add([f.general,f.news])
  const next=f.add([f.news])
  const last=f.add([f.news])
  assert.equal(f.scheduledDay(last),day(2))
  const highlights={[first]:day(1),[mixed]:day(2)}
  const regular={[mixed]:day(1),[next]:day(2),[last]:day(3)}
  assert.deepEqual(f.forecast(),highlights)
  assert.deepEqual(f.forecast(f.news),regular)
  await f.drain()
  assert.deepEqual(f.delivered(),highlights)
  assert.deepEqual(f.delivered(f.news),regular)
})

test('the forecast allows room for a long buffer around a resumed copy',async t=>{
  const f=await fixture(t,null,{newsLimit:20,buffer:300})
  const first=f.add([f.general])
  const mixed=f.add([f.general,f.news])
  const next=f.add([f.news])
  assert.equal(f.scheduledDay(next),day(1))
  const highlights={[first]:day(1),[mixed]:day(2)}
  const regular={[mixed]:day(1),[next]:day(2)}
  assert.deepEqual(f.forecast(),highlights)
  assert.deepEqual(f.forecast(f.news),regular)
  await f.drain()
  assert.deepEqual(f.delivered(),highlights)
  assert.deepEqual(f.delivered(f.news),regular)
})

for (const [mode,daily] of Object.entries(modes)) {
  // A copy requeued for tomorrow stays ahead of later work due today.
  test('the forecast keeps a rolled-over copy ahead of a later sibling in '+mode+' mode',async t=>{
    const f = await fixture(t,daily)
    const first = f.add([f.general])
    const older = f.add([f.general,f.news])
    const newer = f.add([f.general,f.news])
    assert.deepEqual(f.forecast(),{[first]:day(1),[older]:day(2),[newer]:day(3)})

    await f.step()
    await f.step()
    assert.deepEqual(f.received(f.general),[first])
    assert.deepEqual(f.received(f.news),[older],'older is partially sent and newer has not started')
    assert.equal(f.scheduledDay(older),day(2))
    const forecast = f.forecast()

    await f.drain()
    assert.deepEqual(f.delivered(),{[first]:day(1),[older]:day(2),[newer]:day(3)})
    assert.deepEqual(forecast,{[older]:day(2),[newer]:day(3)},'the forecast matches what was delivered')
  })

  // A post deferred in full needs a place in line before its first dispatch.
  test('newer mixed posts do not overtake a fully deferred post in '+mode+' mode',async t=>{
    const f = await fixture(t,daily)
    const first = f.add([f.general])
    const waiting = f.add([f.general])
    assert.equal(f.scheduledDay(waiting),day(2))
    const mixed = f.add([f.general,f.news])
    assert.equal(f.scheduledDay(waiting),day(2),'the new capture leaves the shown date alone')

    // First, mixed to news, then whichever copy general receives on January 2.
    for (let i=0;i<3;i++) await f.step()
    assert.equal(f.received(f.general).length,2)
    const latest = f.add([f.general,f.news])
    await f.drain()
    assert.deepEqual(f.delivered(),{[first]:day(1),[waiting]:day(2),[mixed]:day(3),[latest]:day(4)})
  })

  // Sleeping through two different due times preserves the original order.
  test('an overdue rolled-over copy goes out before a later sibling in '+mode+' mode',async t=>{
    const f = await fixture(t,daily)
    const first = f.add([f.general])
    const older = f.add([f.general,f.news])
    const newer = f.add([f.general,f.news])
    await f.step()
    await f.step()
    assert.deepEqual(f.received(f.news),[older])

    // The worker sleeps through both remaining due times.
    f.at(Date.UTC(2026,0,3,12))
    await f.drain()
    assert.deepEqual(f.received(f.news),[older,newer],'no copy is repeated')
    assert.deepEqual(f.delivered(),{[first]:day(1),[older]:day(3),[newer]:day(4)})
  })

  test('a mixed member post keeps its earlier place after one copy sends in '+mode+' mode',async t=>{
    const f=await fixture(t,daily)
    const first=f.add([f.general])
    const mixed=f.add([f.general,f.news],'member')
    const later=f.add([f.general])
    const expected={[first]:day(1),[mixed]:day(2),[later]:day(3)}
    assert.deepEqual(f.forecast(),expected)
    await f.drain()
    assert.deepEqual(f.delivered(),expected)
    assert.deepEqual(f.delivered(f.news),{[mixed]:day(1)})
  })

  test('a protected mixed channel cannot take an earlier reserved copy in '+mode+' mode',async t=>{
    const f=await fixture(t,daily,{generalLimit:2,newsLimit:2})
    const a=f.add([f.general])
    const b=f.add([f.general,f.news])
    const c=f.add([f.news])
    f.add([f.open],'member')
    const d=f.add([f.general])
    const e=f.add([f.general,f.open],'member')
    const later=f.add([f.general,f.news])
    f.add([f.open],'member')
    const last=f.add([f.news])
    const expected={[a]:day(1),[b]:day(1),[d]:day(2),[e]:day(2),[later]:day(3)}
    const news={[b]:day(1),[c]:day(1),[later]:day(2),[last]:day(2)}
    assert.deepEqual(f.forecast(),expected)
    await f.drain()
    assert.deepEqual(f.delivered(),expected)
    assert.deepEqual(f.delivered(f.news),news)
  })

  test('a later post can keep its other route without displacing an earlier member in '+mode+' mode',async t=>{
    const f=await fixture(t,daily,{generalLimit:2})
    const first=f.add([f.general],'member')
    const second=f.add([f.general],'member')
    const mixed=f.add([f.general,f.news])
    const expected={[first]:day(1),[second]:day(1),[mixed]:day(2)}
    assert.deepEqual(f.forecast(),expected)
    await f.drain()
    assert.deepEqual(f.delivered(),expected)
    assert.deepEqual(f.delivered(f.news),{[mixed]:day(1)})
  })
}
