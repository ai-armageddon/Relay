// Source-only inputs for server/start.js --offline. This module does not
// serve a separate portal, intercept Relay API responses or open a listener.
import { fail } from '../server/destinations.js'

const owner = {id:'a0000000-0000-4000-8000-000000000001',username:'Alex',admin:true}
const member = 'a0000000-0000-4000-8000-000000000002'
const guild = '9001'
const channels = [
  ['101','general',0],['102','bot-posts',0],['103','announcements',5],
  ['104','design',0],['105','events',0],['106','engineering',0],
].map(([id,name,type])=>({id,name,type,guild_id:guild}))

// Only the read side of the provider boundary is available. No fallback to
// fetch, even if a new endpoint gets added to the standard Discord adapter.
export async function fixtureFetch(url,options) {
  const {origin,pathname} = new URL(url)
  if (origin!=='https://discord.com' || options.method!=='GET') throw new Error('Unavailable offline.')
  if (pathname==='/api/v10/users/@me') return Response.json({id:'1000',bot:true,username:'Relay Studio'})
  if (pathname==='/api/v10/guilds/'+guild) return Response.json({id:guild,name:'Summit Community'})
  if (pathname==='/api/v10/guilds/'+guild+'/channels') return Response.json(channels)
  const channel=channels.find(c=>pathname==='/api/v10/channels/'+c.id)
  return channel ? Response.json(channel) : Response.json({},{status:404})
}

// The in-memory fixture has no login, user sessions or extension keys.
// Limit it to same-origin browser edits on synthetic posts and routes.
export function localActor(req,path,body,origin) {
  const method = req.method
  if (req.headers.authorization !== undefined || (req.headers.origin && req.headers.origin!==origin) ||
      (method!=='GET' && req.headers.origin!==origin) || 'token' in body || 'password' in body) {
    fail(403,'Use the offline workspace without credentials.')
  }
  const allowed =
    (method==='GET' && ['/api/state','/api/history','/api/activity'].includes(path)) ||
    (method==='POST' && ['/api/posts','/api/posts/pair','/api/posts/highlights'].includes(path)) ||
    (method==='POST' && /^\/api\/bots\/[a-f0-9-]+\/(discover|add|server)$/.test(path)) ||
    (method==='POST' && ['/api/bots','/api/bots/check'].includes(path) && body.accountId && body.platform==='discord') ||
    (method==='PATCH' && ['/api/settings/highlights','/api/settings/channel-limits','/api/settings/default-destinations','/api/settings'].includes(path)) ||
    (method==='PATCH' && /^\/api\/users\/[a-f0-9-]+\/access$/.test(path)) ||
    (['PATCH','DELETE'].includes(method) && /^\/api\/(posts|bots)\/[a-f0-9-]+$/.test(path))
  if (!allowed) fail(403,'This action is unavailable during offline testing.')
  return owner
}

export async function seed(queue) {
  const {db} = queue
  const insert = db.prepare('INSERT INTO accounts(id,username,admin,salt,password_hash) VALUES(?,?,?,zeroblob(0),zeroblob(0))')
  insert.run(owner.id,owner.username,1)
  insert.run(member,'Taylor',0)
  // The inert placeholder is only used to exercise local format validation.
  const general = await queue.connect({platform:'discord',target:'101',token:'fixture'})
  const {accountId,revision} = queue.bots()[0]
  const posts = await queue.connect({platform:'discord',accountId,target:'102'})
  queue.changeAccess(member,[posts])
  queue.configureHighlights({mainBotId:general,previousMainBotId:null,revision},owner.id)
  const samples = [
    ['Mia Chen','miachen',4,'Studio notes from the weekend design meetup.',false,false],
    ['Evan Brooks','evanbrooks',3,'First light on the Matterhorn. Two hours of waiting for one perfect minute.',true,false],
    ['Forma Studio','formastudio',1,'The next community launch is ready for review.',false,true],
  ]
  for (const [i,[authorName,handle,avatar,text,highlighted,hold]] of samples.entries()) {
    const {post} = queue.add({authorName,handle,text,url:'https://x.com/'+handle+'/status/'+(i+1),
      highlighted,hold,mainBotId:general,mainRevision:revision},owner.id,'portal')
    db.prepare('UPDATE posts SET avatarUrl=?,imageUrl=? WHERE id=?')
      .run('sample:'+avatar,i===1?'sample:0':'',post.id)
  }
}
