import { accessSync } from 'node:fs'
import { createApp } from './app.js'
import { runtime, openDatabase, openState, setupFile, startWorker } from './runtime.js'
import pkg from '../package.json' with { type: 'json' }

process.umask(0o077)
const env = pkg.relayOrigin ? { ...process.env, NODE_ENV:'production' } : process.env
const demoFlag = process.argv.includes('--demo')
const offline = process.argv.includes('--offline')
if (offline && (demoFlag || env.NODE_ENV === 'production' || pkg.relayOrigin || pkg.relayExistingLocal || !pkg.scripts?.['local:offline'])) {
  throw new Error('Offline testing requires a development source checkout without --demo.')
}
// Never inherit a data directory, delivery settings, proxy or inbox from
// the normal workspace. The only shared resource is the standard dist build.
const options = runtime(offline ? {
  PORT:env.PORT || '3931', RELAY_DELIVERY_ENABLED:'false', RELAY_TELEGRAM_INBOX:'false'
} : env, demoFlag, pkg.relayExistingLocal)
if (offline) {
  options.origin = 'http://127.0.0.1:'+options.port
  options.offline = await import('../scripts/offline-workspace.js')
  options.botFetch = options.offline.fixtureFetch
  globalThis.fetch = async () => { throw new Error('Network disabled during offline testing.') }
}
if (pkg.relayOrigin && options.origin !== pkg.relayOrigin) throw new Error('PUBLIC_URL differs from the packaged extension origin.')
const { host, port, origin, demo, dir } = options
for (const asset of ['index.html','relay-extension.zip']) accessSync(new URL('../dist/'+asset, import.meta.url))
const { db, key } = offline ? {db:openDatabase(':memory:'),key:Buffer.alloc(32)} : openState(options)
const setup = !demo && !offline && setupFile(dir)
const { server, queue, accounts, inbox } = await createApp(db, { ...options, key, setup })
if (offline) await options.offline.seed(queue)
let stopping = false
let stopWorker
let stopInbox = async () => {}

async function shutdown(failed = false) {
  if (stopping) return
  stopping = true
  if (failed) process.exitCode = 1
  const closed = new Promise(resolve => server.close(resolve))
  await Promise.all([closed, stopWorker(), stopInbox()])
  db.close()
}

server.listen(port, host, () => {
  console.log('Relay' + (offline ? ' (offline test, in memory)' : demo ? ' (simulated, in memory)' : '') + ' is running at ' + (origin || 'http://'+host+':'+port))
  if (!accounts.count()) console.log('Initial administrator setup requires the private file ' + setup.path)
  if (!options.deliveryEnabled) console.log('Delivery disabled by server configuration.')
  else if (options.manualOnly) console.log('Manual delivery only. Automatic delivery is off.')
  if (options.telegramInbox) stopInbox = inbox.start()
  else if (!demo) console.log('Telegram inbox disabled by server configuration.')
  stopWorker = startWorker(queue, e => {
    console.error('Queue stopped', e.code || e.name)
    void shutdown(true)
  })
  process.on('SIGTERM', () => shutdown())
  process.on('SIGINT', () => shutdown())
})
