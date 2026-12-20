import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createApp } from '../server/app.js'

test('first run, shared queue, member access, extension capture and undo over HTTP', async t => {
  const db = new DatabaseSync(':memory:')
  const code = 'test-setup'
  const { server } = await createApp(db, {
    key: randomBytes(32), setupCode: code,
    check: async bot => ({ name: 'test', group: bot.target }),
    send: async () => assert.fail('no live deliveries in this test'),
  })
  t.after(() => { server.close(); db.close() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const client = (key = '') => {
    let cookie = ''
    return async (path, method='GET', body={}, status=200) => {
      const headers = { 'content-type':'application/json', cookie, origin:base }
      if (key) headers.authorization = 'Bearer ' + key
      const response = await fetch(base + '/api/' + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body) })
      assert.equal(response.status, status, path)
      if (response.headers.get('set-cookie')) {
        assert.match(response.headers.get('set-cookie'), /HttpOnly/)
        cookie = response.headers.get('set-cookie').split(';')[0]
      }
      return response.json()
    }
  }
  const admin = client()
  const member = client()
  const initial = await admin('state')
  assert.equal(initial.setup, true)
  assert.equal(initial.needsCode, true)
  assert.equal(initial.posts, undefined)
  const first = { username:'owner', password:'fake-admin-password' }
  const second = { username:'editor', password:'fake-member-password' }
  await admin('setup','POST',first,403)
  await admin('setup','POST',{ ...first,code })
  await member('setup','POST',{ ...second,code },409)
  await admin('users','POST',second)
  await member('login','POST',second)
  await member('users','POST',{},403)
  await member('bots','POST',{},403)
  await admin('bots','POST',{ platform:'discord', token:'private-bot-value', target:'1234' })
  const team = await admin('state')
  await admin('users/'+team.users[1].id+'/access','PATCH',{botIds:[team.bots[0].id]})
  const { key } = await member('key','POST')
  const extension = client(key)
  assert.deepEqual(await extension('extension'), {username:'editor'})
  await extension('state','GET',{},403)
  await extension('settings','PATCH',{paused:true},403)
  const {post,undoToken} = await extension('posts','POST',{url:'https://x.com/example/status/12345',text:'Captured text'})
  const state = await admin('state')
  assert.equal(state.posts[0].id,post.id)
  assert.equal(state.posts[0].text,'Captured text')
  assert.equal(state.posts[0].deliveries[0].platform, 'discord')
  for (const secret of [key,undoToken,first.password,second.password,'private-bot-value']) {
    assert.equal(JSON.stringify(state).includes(secret), false)
  }
  assert.deepEqual((await member('state')).users,[])
  await admin('posts/'+post.id+'/undo','POST',{undoToken},409)
  await extension('posts/'+post.id+'/undo','POST',{undoToken})
  assert.deepEqual((await admin('state')).posts,[])
  await member('settings','PATCH',{paused:true},403)
  await admin('settings','PATCH',{paused:true})
  assert.equal((await admin('state')).paused,true)
  await admin('users/'+state.users[1].id,'DELETE')
  assert.equal((await member('state')).user,null)
  await extension('extension','GET',{},401)
  await admin('logout','POST')
  assert.equal((await admin('state')).user,null)
})
