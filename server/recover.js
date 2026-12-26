// Offline password reset for any login, including the owner. Run only while Relay is stopped.
import { isAbsolute, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { Accounts } from './accounts.js'
import { openState } from './runtime.js'
import pkg from '../package.json' with { type: 'json' }

class Stop extends Error {}
const stop = message => { throw new Stop(message) }

function hidden(prompt) {
  return new Promise((done, reject) => {
    let muted = false
    const output = new Writable({ write(chunk, _, next) { if (!muted) process.stdout.write(chunk); next() } })
    const rl = createInterface({ input:process.stdin, output, terminal:true })
    let answered = false
    rl.on('SIGINT', () => rl.close())
    rl.on('close', () => {
      process.stdout.write('\n')
      if (!answered) reject(new Stop('Canceled. The password was not changed.'))
    })
    rl.question(prompt, answer => {
      answered = true
      rl.close()
      done(answer)
    })
    muted = true
  })
}

async function firstLine() {
  let text = ''
  for await (const chunk of process.stdin) {
    text += chunk
    if (text.includes('\n')) break
  }
  return text.split('\n')[0].replace(/\r$/, '')
}

async function readPassword() {
  if (!process.stdin.isTTY) return firstLine()
  const password = await hidden('New password: ')
  if (await hidden('Repeat new password: ') !== password) stop('The passwords do not match. Nothing was changed.')
  return password
}

async function main(args, env) {
  if (args.includes('--demo')) stop('The demo resets on every start and has no saved passwords.')
  if (args.length !== 1 || args[0].startsWith('-')) stop('Usage: node server/recover.js <username>')
  const production = env.NODE_ENV === 'production'
  if (production && !isAbsolute(env.DATA_DIR || '')) stop('Production requires an absolute DATA_DIR.')
  let state
  try {
    state = openState({ dir:resolve(env.DATA_DIR || './data'), initialize:false, demo:false, production })
  } catch (e) {
    stop([5, 6].includes(e.errcode) ? 'Stop Relay before resetting a password.' : e.message)
  }
  try {
    const accounts = new Accounts(state.db)
    const account = accounts.byName(args[0])
    if (!account) stop('No login named ' + args[0] + '.')
    const password = await readPassword()
    await accounts.setPassword(account.id, password, {
      audit:() => accounts.record(account, 'account.password-reset', {}, 'server')
    })
    console.log('Password updated for ' + account.username + '. Their sessions were signed out.')
  } finally {
    state.db.close()
  }
}

process.umask(0o077)
try {
  await main(process.argv.slice(2), pkg.relayOrigin ? { ...process.env, NODE_ENV:'production' } : process.env)
} catch (e) {
  if (!(e instanceof Stop) && !e.status) throw e
  console.error(e.message)
  process.exitCode = 1
}
