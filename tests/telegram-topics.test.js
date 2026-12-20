import test from 'node:test'
import assert from 'node:assert/strict'
import { checkBot, checkIdentity, sendPost, validateBot } from '../server/bots.js'

const tg = {platform:'telegram', token:'1:fixture', target:'-1001456789102'}
const dc = {platform:'discord', token:'fixture', target:'222'}
const forum = {type:'supergroup', title:'Example', id:Number(tg.target), is_forum:true}
const me = {id:100, username:'example_bot', is_bot:true}
const post = {id:'fixture', url:'https://x.com/example/status/5'}

// Capture only the method and the request body. No credentials or full URLs
// are recorded, including on assertion failure.
function fixture(...responses) {
  const calls = []
  const fetch = async (url,options) => {
    calls.push({method:url.split('/').pop(), body:options.body && JSON.parse(options.body)})
    assert.equal(options.redirect,'error')
    const value = responses.shift()
    if (value instanceof Response) return value
    return Response.json({ok:true,result:value})
  }
  return {fetch,calls}
}

test('forum links select the topic root or thread ID, never the linked reply',async () => {
  const topics = [
    ['https://t.me/example_group/42','@example_group'],
    ['t.me/example_group/42/567','@example_group'],
    ['https://t.me/example_group/567?thread=42','@example_group'],
    ['https://t.me/c/1456789102/42',tg.target],
    ['t.me/c/1456789102/42/567/',tg.target],
    ['https://t.me/c/1456789102/567?single&thread=42',tg.target],
    ['https://t.me/c/1456789102/42/567?thread=42',tg.target],
  ]
  for (const [target,chat_id] of topics) {
    const api = fixture(me,forum)
    const info = await checkBot({...tg,target},api.fetch)
    assert.deepEqual(api.calls,[{method:'getMe',body:undefined},{method:'getChat',body:{chat_id}}])
    assert.deepEqual(info,{target:tg.target,name:me.username,group:forum.title,providerId:String(me.id),threadId:42})
  }
})

test('private links use the Telegram channel offset for both short and long IDs',async () => {
  for (const id of [12345,12345678901]) {
    const chat = {...forum,id:-(1000000000000 + id)}
    const api = fixture(me,chat)
    const info = await checkBot({...tg,target:'https://t.me/c/'+id+'/42/88'},api.fetch)
    assert.equal(info.target,String(chat.id))
    assert.equal(info.threadId,42)
  }
  await assert.rejects(checkBot({...tg,target:'t.me/c/997852516353/42'},assert.fail),/topic link/)
})

test('an explicit topic and its parent remain different destinations',async () => {
  for (const threadId of [42,'42',' 42 ']) {
    const api = fixture(me,forum)
    const info = await checkBot({...tg,threadId},api.fetch)
    assert.equal(info.threadId,42)
  }
  for (const threadId of [null,undefined,'']) {
    const api = fixture(me,forum)
    const info = await checkBot({...tg,threadId},api.fetch)
    assert.equal(info.target,tg.target)
    assert.ok(!Object.hasOwn(info,'threadId'))
  }
  const api = fixture(me,forum)
  assert.equal((await checkBot({...tg,target:'https://t.me/example_group',threadId:42},api.fetch)).threadId,42)
})

test('reject invalid, unsafe or ambiguous destinations before provider checks',async () => {
  const api = fixture()
  const invalid = [
    {...tg, target:'https://t.me/example_group/42', threadId:43},
    {...dc, threadId:42},
    ...['https://t.me/c/1456789102','https://t.me/example_group/0',
      'https://t.me/example_group/42/-3', 'https://t.me/joinchat/XyZ',
      'https://t.me/+invite','https://t.me/example_group/42?comment=3',
      'https://t.me/example_group/42?reply=4','https://t.me/example_group/42/71?thread=11',
      'https://t.me/example_group/42?thread=2&thread=3',
      'https://t.me/example_group/42/71/50','https://t.me/example_group/42#bad',
      'https://example.org/example_group/42','https://t.me/c/0123/42',
      'https://t.me/c/1456789102/1.2','-9007199254740993'
    ].map(target=>({...tg,target})),
    ...[0,-1,1.2,false,{},'0','-1','04','1e2','0x20',[],[42],NaN,Infinity,2147483648].map(threadId=>({...tg,threadId})),
  ]
  for (const input of invalid) await assert.rejects(checkBot(input,api.fetch))
  assert.deepEqual(api.calls,[])
  assert.throws(()=>validateBot({...tg,threadId:0}))
  assert.throws(()=>validateBot({...dc,threadId:42}))
})

test('only a visible forum supergroup qualifies for a topic, with no test messages',async () => {
  for (const chat of [{...forum,is_forum:false},{...forum,is_forum:undefined},{...forum,type:'channel'},
      {...forum,type:'group'},{...forum,type:'private'},{...forum,id:forum.id-1}]) {
    const api = fixture(me,chat)
    await assert.rejects(checkBot({...tg,threadId:42},api.fetch),/group|channel/)
    assert.deepEqual(api.calls.map(c=>c.method),['getMe','getChat'])
  }
})

test('a thread is a numeric delivery field, omitted for the parent, never retried as parent',async () => {
  const api = fixture({message_id:1},{message_id:2},{message_id:3})
  await sendPost({...tg,threadId:42},post,api.fetch)
  await sendPost({...tg,threadId:'85'},post,api.fetch)
  await sendPost({...tg,threadId:null},post,api.fetch)
  assert.deepEqual(api.calls.map(c=>c.method),['sendMessage','sendMessage','sendMessage'])
  assert.deepEqual(api.calls.map(c=>c.body.chat_id),[tg.target,tg.target,tg.target])
  assert.deepEqual(api.calls.map(c=>c.body.message_thread_id),[42,85,undefined])
  assert.ok(!Object.hasOwn(api.calls[2].body,'message_thread_id'))

  const rejected=fixture(Response.json({ok:false,description:'untrusted response'},{status:400}))
  await assert.rejects(sendPost({...tg,threadId:42},post,rejected.fetch),error=>{
    assert.match(error.message,/topic/)
    assert.ok(!error.message.includes('untrusted'))
    return true
  })
  assert.equal(rejected.calls.length,1)
  assert.equal(rejected.calls[0].body.message_thread_id,42)
  await assert.rejects(sendPost({...tg,threadId:'bad'},post,rejected.fetch))
  assert.equal(rejected.calls.length,1)
})

test('replacement checks require a stable provider bot ID and no destination or send',async () => {
  const telegram = fixture(me)
  assert.deepEqual(await checkIdentity({platform:tg.platform,token:tg.token},telegram.fetch),
    {name:me.username,providerId:'100'})
  assert.deepEqual(telegram.calls,[{method:'getMe',body:undefined}])
  const discord = fixture(Response.json({username:'example',bot:true,id:'1234567890123456789'}))
  assert.deepEqual(await checkIdentity({platform:dc.platform,token:dc.token},discord.fetch),
    {name:'example',providerId:'1234567890123456789'})
  assert.deepEqual(discord.calls,[{method:'@me',body:undefined}])
  for (const id of [undefined,0,NaN,{},'1e3']) {
    const api=fixture({...me,id})
    await assert.rejects(checkIdentity(tg,api.fetch),/verify/)
  }
  await assert.rejects(checkIdentity(tg,async url=>{throw new Error(url)}),error=>{
    assert.ok(!error.message.includes(tg.token))
    return true
  })
})
