import test from 'node:test'
import assert from 'node:assert/strict'
import { BotError, discoverDiscordChannels } from '../server/bots.js'

const discord = {token:'fixture.discord',target:'1234567890123456789'}
const guildId = '987654321012345678'
const anchor = {id:discord.target, guild_id:guildId, type:0, name:'introductions'}
// Record only paths without credentials. No call can reach either provider.
function fixture(...results) {
  const calls = []
  async function fetch(url,options) {
    const path = url.replace('https://discord.com/api/v10/','')
    calls.push([options.method,path,options.body && JSON.parse(options.body)])
    assert.equal(options.redirect,'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(options.headers.Authorization,'Bot '+discord.token)
    const result = results.shift()
    if (result instanceof Error) throw result
    if (result instanceof Response) return result
    return Response.json(result)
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
