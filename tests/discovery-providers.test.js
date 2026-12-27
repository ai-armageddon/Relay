import test from 'node:test'
import assert from 'node:assert/strict'
import { BotError, checkBot, discoverDiscordChannels, discoverTelegramTopics } from '../server/bots.js'

const discord = {token:'fixture.discord',target:'1234567890123456789'}
const guildId = '987654321012345678'
const anchor = {id:discord.target, guild_id:guildId, type:0, name:'introductions'}
const telegram = {token:'123:fixture_telegram',target:'-1001234567890',dedicated:true}
const forum = {id:Number(telegram.target),type:'supergroup',is_forum:true,title:'Community'}
const noWebhook = {url:''}

// Record only paths without credentials. No call can reach either provider.
function fixture(...results) {
  const calls = []
  async function fetch(url,options) {
    const isTelegram = url.startsWith('https://api.telegram.org/bot'+telegram.token+'/')
    const path = isTelegram ? url.split('/').pop() : url.replace('https://discord.com/api/v10/','')
    calls.push([options.method,path,options.body && JSON.parse(options.body)])
    assert.equal(options.redirect,'error')
    assert.ok(options.signal instanceof AbortSignal)
    if (!isTelegram) assert.equal(options.headers.Authorization,'Bot '+discord.token)
    const result = results.shift()
    if (result instanceof Error) throw result
    if (result instanceof Response) return result
    return Response.json(isTelegram ? {ok:true,result} : result)
  }
  return {calls,fetch}
}

test('Discord discovers only server text and announcement channels with minimal labels',async () => {
  const news = {...anchor,id:'321',type:5,parent_id:'77',name:'news',topic:'private channel topic'}
  const api = fixture(anchor,[
    news,anchor,news,
    {...anchor,type:4,id:'77',name:'Team'},
    ...[1,2,3,10,11,12,13,15,16].map(type=>({...anchor,type,id:String(type)})),
    {...anchor,id:'333',guild_id:'444'}, {...anchor,id:'445',name:''},
    {...anchor,id:'123/456'}, {...anchor,id:789}, null,
  ])
  const found = await discoverDiscordChannels(discord,api.fetch)
  assert.equal(found.guildId,guildId)
  assert.deepEqual(found.channels.sort((a,b)=>a.id.localeCompare(b.id)),[
    {id:anchor.id,name:anchor.name},{id:'321',name:'news',category:'Team'},
  ])
  assert.deepEqual(api.calls,[
    ['GET','channels/'+discord.target,undefined],
    ['GET','guilds/'+guildId+'/channels',undefined],
  ])
})

test('Discord refuses unsafe IDs and cannot switch servers using a mismatched response',async () => {
  for (const target of ['../guilds/123','01','0',123]) {
    const api = fixture()
    await assert.rejects(discoverDiscordChannels({...discord,target},api.fetch),BotError)
    assert.equal(api.calls.length,0)
  }
  for (const channel of [{...anchor,id:'9'}, ...[undefined,123,'1/2','0'].map(guild_id=>({...anchor,guild_id}))]) {
    const api = fixture(channel)
    await assert.rejects(discoverDiscordChannels(discord,api.fetch),BotError)
    assert.equal(api.calls.length,1)
  }
  for (const bad of [{},Response.json({message:discord.token},{status:403}),new Error(discord.token)]) {
    const api = fixture(anchor,bad)
    await assert.rejects(discoverDiscordChannels(discord,api.fetch),
      error=>error instanceof BotError && !error.message.includes(discord.token))
  }
})

test('Telegram flags a verified forum parent for topic discovery',async () => {
  for (const [chat,threadId,expected] of [[forum,undefined,true],[forum,21,undefined],
    [{...forum,type:'group',is_forum:false},undefined,undefined]]) {
    const api = fixture({id:123,is_bot:true,username:'fixture'},chat)
    const info = await checkBot({...telegram,platform:'telegram',threadId},api.fetch)
    assert.equal(info.forum,expected)
  }
})

test('Telegram discovers topic IDs and latest service metadata only from the selected forum',async () => {
  const topic = {chat:forum,is_topic_message:true,message_thread_id:21}
  const api = fixture(forum,noWebhook,[
    {message:{...topic,forum_topic_created:{name:'Old name',icon_color:1234}}},
    {message:{...topic,forum_topic_edited:{name:'Announcements'}}},
    {message:{...topic,forum_topic_closed:{}}},
    {message:{...topic,forum_topic_reopened:{}}},
    {message:{...topic,from:{username:'private'},text:'private',reply_to_message:{...topic,message_thread_id:44}}},
    {edited_message:{...topic,message_thread_id:22,text:'private',forward_origin:{chat:forum}}},
    {message:{...topic,message_thread_id:23,forum_topic_closed:{}}},
    {message:{chat:forum,message_id:30,forum_topic_created:{name:'Feedback'}}},
    {message:{chat:forum,message_id:31,is_topic_message:true}},
    {message:{...topic,chat:{...forum,id:-1},message_thread_id:24}},
    {message:{...topic,chat:{type:'private',id:42},message_thread_id:25}},
    {message:{chat:forum,message_thread_id:26,reply_to_message:topic}},
    {channel_post:{...topic,message_thread_id:27}},
    ...[undefined,'28',0,1,-1,1.5,2147483648].map(message_thread_id=>({message:{...topic,message_thread_id}})),
    null,
  ])
  const found = await discoverTelegramTopics(telegram,api.fetch)
  found.topics.sort((a,b)=>a.threadId-b.threadId)
  assert.deepEqual(found,{title:forum.title,limited:false,topics:[
    {threadId:21,name:'Announcements'}, {threadId:22}, {threadId:23,closed:true}, {threadId:30,name:'Feedback'},
  ]})
  assert.deepEqual(api.calls,[
    ['POST','getChat',{chat_id:telegram.target}],
    ['GET','getWebhookInfo',undefined],
    ['POST','getUpdates',{limit:100,timeout:0}],
  ])
})

test('Telegram reports a full batch without advancing the update cursor',async () => {
  const api = fixture(forum,noWebhook,Array(100).fill({message:{chat:forum}}))
  assert.deepEqual(await discoverTelegramTopics(telegram,api.fetch),{title:forum.title,topics:[],limited:true})
  assert.equal(api.calls.length,3)
})

test('Telegram uses only the matching root name and never replaces a newer title',async () => {
  const reply = (id, overrides) => ({message:{
    chat:forum,is_topic_message:true,message_thread_id:id,text:'unrelated',
    reply_to_message:{chat:forum,message_id:id,forum_topic_created:{name:'Original'},...overrides},
  }})
  const api = fixture(forum,noWebhook,[
    reply(4),reply(5,{chat:{...forum,id:-1}}),reply(6,{message_id:9}),
    {message:{chat:forum,message_thread_id:7,forum_topic_edited:{name:'Current'}}},reply(7),
    {message:{chat:forum,message_id:8,forum_topic_created:{}}},
    {message:{chat:forum,reply_to_message:reply(9).message}},
  ])
  const {topics} = await discoverTelegramTopics(telegram,api.fetch)
  assert.deepEqual(topics.sort((a,b)=>a.threadId-b.threadId),[
    {threadId:4,name:'Original'},{threadId:5},{threadId:6},{threadId:7,name:'Current'},
  ])
})

test('Telegram requires consent, an exact forum match and no webhook before reading updates',async () => {
  for (const input of [{dedicated:false},{dedicated:'true'}, {token:'invalid'},
    {target:'@other_chat'}, {target:'-01'}, {target:'-9007199254740993'}]) {
    const api = fixture()
    await assert.rejects(discoverTelegramTopics({...telegram,...input},api.fetch),BotError)
    assert.equal(api.calls.length,0)
  }
  for (const chat of [{...forum,id:-5},{...forum,is_forum:false},{...forum,type:'channel'},{}]) {
    const api = fixture(chat)
    await assert.rejects(discoverTelegramTopics(telegram,api.fetch),BotError)
    assert.equal(api.calls.length,1)
  }
  for (const webhook of [{url:'https://example.org/private'},{}]) {
    const api = fixture(forum,webhook)
    await assert.rejects(discoverTelegramTopics(telegram,api.fetch),
      error=>error instanceof BotError && !error.message.includes('private'))
    assert.equal(api.calls.length,2)
  }
  for (const bad of [{},new Error(telegram.token),Response.json({ok:false,description:telegram.token},{status:409})]) {
    const api = fixture(forum,noWebhook,bad)
    await assert.rejects(discoverTelegramTopics(telegram,api.fetch),
      error=>error instanceof BotError && !error.message.includes(telegram.token))
    assert.equal(api.calls.length,3)
  }
})
