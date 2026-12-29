import test from 'node:test'
import assert from 'node:assert/strict'
import { channelPlan } from '../server/forecast.js'
import { shiftDate } from '../server/daily.js'

const timeZone = 'America/Los_Angeles'
const time = (day, hour) => Date.UTC(2026,0,day,hour+8)
const now = time(1,12)
const bot = (id, dailyLimit = null, sentToday = 0) => ({id,dailyLimit,sentToday})
const post = (id, scheduledAt, botIds, extra = {}) => ({id,scheduledAt,state:'queued',manual:false,highlighted:false,createdAt:0,
  deliveries:botIds.map(botId=>({botId,status:'pending'})),...extra})
const plan = (posts, bots, mainBotId = null) => channelPlan({posts,bots,mainBotId,timeZone,now})
const rows = (...args) => plan(...args).entries.map(e=>[e.postId,e.botId,e.day.slice(-2),e.delayed])

test('only exhausted copies move, retaining priority over later automatic posts', () => {
  const posts = [post('a',time(1,13),['x','y']),post('b',time(1,14),['x','y']),post('c',time(2,9),['x'])]
  assert.deepEqual(plan(posts,[bot('x',1),bot('y',5)]),{today:'2026-01-01',timeZone,entries:[
    {postId:'a',botId:'x',day:'2026-01-01',delayed:false},
    {postId:'a',botId:'y',day:'2026-01-01',delayed:false},
    {postId:'b',botId:'y',day:'2026-01-01',delayed:false},
    {postId:'b',botId:'x',day:'2026-01-02',delayed:true},
    {postId:'c',botId:'x',day:'2026-01-03',delayed:true},
  ]})
})

test('today\'s sends use capacity and each deferred copy finds its own day', () => {
  const posts = [post('b',time(1,13),['x','z']),post('c',time(2,9),['z'],{manual:true})]
  assert.deepEqual(rows(posts,[bot('x',1,1),bot('z',1,1)]),
    [['b','x','02',true],['c','z','02',false],['b','z','03',true]])
})

test('the main destination is listed without a limit, for highlights only', () => {
  const posts = [post('a',time(1,13),['main','open'],{highlighted:true}),post('b',time(3,13),['main'])]
  const bots = [bot('main'),bot('open')]
  assert.deepEqual(rows(posts,bots,'main'),[['a','main','01',false]])
  assert.deepEqual(rows(posts,bots),[])
})

test('posts and copies that are not waiting to send are left out', () => {
  const settled = ['sent','failed','sending'].map(status=>({botId:'x',status}))
  const posts = [
    post('held',null,['x'],{state:'held'}),
    post('failed',null,['x'],{state:'failed'}),
    post('untimed',null,['x']),
    post('settled',time(1,13),[],{deliveries:settled}),
    post('removed-bot',time(1,13),['gone']),
    post('distant',8.64e15,['x']),
  ]
  assert.deepEqual(rows(posts,[bot('x',1)]),[])
  // An active send is not listed, but it is about to use the last slot.
  const sending = post('now',time(1,12),['x'],{state:'sending'})
  assert.deepEqual(rows([sending,post('a',time(1,13),['x'])],[bot('x',1)]),[['a','x','02',true]])
})

test('a pair waits for room for both posts and stays together', () => {
  const pair = [
    post('first',time(1,13),['x','main'],{pairPosition:1,highlighted:true}),
    post('second',time(1,13),['x','main'],{pairPosition:2,highlighted:true}),
  ]
  const posts = [...pair,post('single',time(1,14),['x'])]
  assert.deepEqual(rows(posts,[bot('x',2,1),bot('main')],'main'),[
    ['single','x','01',false],
    ['first','x','02',true],['first','main','02',true],
    ['second','x','02',true],['second','main','02',true],
  ])
  // Relay holds a pair that can never fit.
  assert.deepEqual(rows(pair,[bot('x',1),bot('main')],'main'),[])
  // The follower goes out alone once the first post has started.
  pair[0].state = 'sending'
  assert.deepEqual(rows(pair,[bot('x',2)]),[['second','x','01',false]])
})

test('overdue posts go out today and equal times go out oldest first', () => {
  const late = time(0,9)
  const posts = [post('new',late,['x'],{createdAt:2}),post('old',late,['x'],{createdAt:1})]
  assert.deepEqual(rows(posts,[bot('x',2)]),[['old','x','01',false],['new','x','01',false]])
  assert.deepEqual(rows(posts,[bot('x',1)]),[['old','x','01',false],['new','x','02',true]])
})

test('a long backlog fills one day at a time without changing its inputs', () => {
  const posts = Array.from({length:1000},(_,i)=>post('p'+i,time(1,13)+i,['x']))
  const bots = [bot('x',1)]
  const before = structuredClone({posts,bots})
  const {entries} = plan(posts,bots)
  assert.deepEqual(entries.map(e=>e.postId),posts.map(p=>p.id))
  assert.deepEqual(entries.map(e=>e.day),posts.map((_,i)=>shiftDate('2026-01-01',i)))
  assert.deepEqual({posts,bots},before)
})
