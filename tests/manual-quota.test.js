import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Pipeline } from '../server/pipeline.js'

const start = Date.UTC(2026,0,1,12)
const at = hour => Date.UTC(2026,0,1,hour)
const today = '2026-01-01', tomorrow = '2026-01-02'
const modes = {buffer:null, daily:{start:'09:00',end:'22:00',timeZone:'UTC'}}

// An in-memory queue with a fixed clock. Sends are recorded, never performed.
async function fixture(t, {daily = null, capped}) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = start
  const sends = []
  const queue = new Pipeline(db,{key:Buffer.alloc(32),now:()=>now,botFetch:assert.fail,checkIdentity:assert.fail,
    check:async ({target})=>({name:'Fixture',group:'Room '+target}),
    send:async (bot,post)=>{
      sends.push({postId:post.id,botId:bot.id,time:now})
      return String(sends.length)
    }})
  db.exec("INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES('owner','Owner',1,zeroblob(0),zeroblob(0))")
  const routes = {}
  for (const [i,name] of ['general','news','topic'].entries()) {
    routes[name] = await queue.connect({platform:'discord',target:String(101+i),token:'fixture'})
  }
  queue.settings({daily})
  const limited = capped.map(name=>routes[name])
  queue.channels.configure({timeZone:'UTC',previousTimeZone:queue.channels.zone(),
    limits:queue.bots().map(({id,revision,dailyLimit})=>({id,revision,previousLimit:dailyLimit,
      limit:limited.includes(id) ? 1 : null}))},'owner')

  const board = ()=>queue.reader.board(queue.scope('owner')).posts
  const row = (postId,botId,day)=>[postId,botId,day].join(' ')
  let seq = 0
  return {
    ...routes, queue, sends, row,
    // Omit time for an automatic post.
    add(targets,time) {
      const {post} = queue.add({url:'https://x.com/fixture/status/'+(++seq),targets},'owner','portal')
      if (time !== undefined) queue.edit(post.id,{mode:'manual',scheduledAt:time},'owner')
      return post.id
    },
    forecast:()=>queue.channels.summary(queue.bots(),board(),null).channelPlan.entries
      .map(e=>row(e.postId,e.botId,e.day)).sort(),
    // Days on which each copy to a limited channel really went out.
    delivered:()=>sends.filter(s=>limited.includes(s.botId))
      .map(s=>row(s.postId,s.botId,new Date(s.time).toISOString().slice(0,10))).sort(),
    // Advance to each due time in turn, as an always-running worker would.
    async step() {
      const next = board().find(p=>p.state==='queued')
      if (!next) return false
      now = Math.max(now,next.scheduledAt)
      await queue.tick()
      return true
    },
    async drain() {
      for (let i=0;i<20;i++) if (!await this.step()) return
      assert.fail('The queue did not settle.')
    },
  }
}

for (const [mode,daily] of Object.entries(modes)) {
  test('an earlier mixed post leaves a full channel to its later custom time in '+mode+' mode',async t=>{
    const f = await fixture(t,{daily,capped:['general']})
    const custom = f.add([f.general],at(18))
    const mixed = f.add([f.general,f.news])
    const expected = [f.row(custom,f.general,today),f.row(mixed,f.general,tomorrow)].sort()
    assert.ok(f.queue.post(mixed).scheduledAt < at(18),'the open channel keeps the early slot')
    assert.deepEqual(f.forecast(),expected)

    await f.step()
    assert.deepEqual(f.sends.map(s=>[s.postId,s.botId]),[[mixed,f.news]],'only the open channel is sent early')
    assert.ok(f.sends[0].time < at(18))
    assert.equal(f.queue.post(mixed).state,'queued')
    assert.ok(f.queue.post(mixed).scheduledAt >= Date.UTC(2026,0,2))
    assert.equal(f.queue.post(custom).scheduledAt,at(18))
    assert.deepEqual(f.forecast(),expected,'the forecast is stable after the partial send')

    await f.drain()
    assert.equal(f.sends.find(s=>s.postId===custom).time,at(18))
    assert.deepEqual(f.delivered(),expected)
    assert.equal(f.sends.length,3,'no copy is repeated')
    for (const id of [custom,mixed]) assert.equal(f.queue.post(id).state,'sent')
  })

  // The second custom post loses general to the first, but must still hold news
  // against an automatic post that is dispatched earlier for an open channel.
  test('a custom post reserves its free channel when another is taken in '+mode+' mode',async t=>{
    const f = await fixture(t,{daily,capped:['general','news']})
    const first = f.add([f.general],at(17))
    const second = f.add([f.general,f.news],at(18))
    const auto = f.add([f.news,f.topic])
    const expected = [f.row(first,f.general,today),f.row(second,f.news,today),
      f.row(second,f.general,tomorrow),f.row(auto,f.news,tomorrow)].sort()
    const forecast = f.forecast()

    await f.drain()
    assert.deepEqual(f.delivered(),expected)
    assert.deepEqual(forecast,expected,'the forecast matches what was delivered')
    assert.ok(f.sends.find(s=>s.postId===auto && s.botId===f.topic).time < at(17))
    assert.equal(f.sends.find(s=>s.postId===second && s.botId===f.news).time,at(18))
    assert.equal(f.sends.length,5,'no copy is repeated')
  })
}

test('a custom time beyond the supported calendar is refused without changing the post',async t=>{
  const f = await fixture(t,{capped:['general']})
  for (const target of [f.general,f.news]) {
    const id = f.add([target])
    const before = f.queue.post(id)
    for (const scheduledAt of [Date.UTC(10000,0,1),8.64e15]) {
      assert.throws(()=>f.queue.edit(id,{mode:'manual',scheduledAt},'owner'),{status:400})
      assert.deepEqual(f.queue.post(id),before)
    }
  }
})
