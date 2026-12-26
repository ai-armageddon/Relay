import { accessSync } from 'node:fs'
import { createApp } from './app.js'
import { runtime, openState, setupFile, startWorker } from './runtime.js'
import pkg from '../package.json' with { type: 'json' }

process.umask(0o077)
const env = pkg.relayOrigin ? { ...process.env, NODE_ENV:'production' } : process.env
const options = runtime(env, process.argv.includes('--demo'), pkg.relayExistingLocal)
if (pkg.relayOrigin && options.origin !== pkg.relayOrigin) throw new Error('PUBLIC_URL differs from the packaged extension origin.')
const { host, port, origin, demo, dir } = options
for (const asset of ['index.html','relay-extension.zip']) accessSync(new URL('../dist/'+asset, import.meta.url))
const { db, key } = openState(options)
const setup = !demo && setupFile(dir)
const { server, queue, accounts, inbox } = await createApp(db, { ...options, key, setup })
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
  console.log('Relay' + (demo ? ' (simulated, in memory)' : '') + ' is running at ' + (origin || 'http://'+host+':'+port))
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
