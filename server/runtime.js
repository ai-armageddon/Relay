import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'

function flag(value, fallback = false) {
  if (value == null) return fallback
  if (value !== 'true' && value !== 'false') throw new Error('Relay flags must be true or false.')
  return value === 'true'
}

export function runtime(env, demo = false, existingLocal = false) {
  const production = env.NODE_ENV === 'production'
  if (production && demo) throw new Error('Demo mode is unavailable in production.')
  const host = demo ? '127.0.0.1' : env.HOST || '127.0.0.1'
  const port = Number(env.PORT || 3912)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.')
  let origin
  if (!demo && env.PUBLIC_URL) {
    let url
    try { url = new URL(env.PUBLIC_URL) } catch { throw new Error('Invalid PUBLIC_URL.') }
    if (url.username || url.password || url.pathname !== '/' || url.hash || url.search ||
      !(url.protocol === 'https:' || (!production && url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname)))) {
      throw new Error('PUBLIC_URL must be a bare HTTPS origin or a development loopback URL.')
    }
    origin = url.origin
  }
  if (production && (!origin || !env.DATA_DIR || !isAbsolute(env.DATA_DIR))) {
    throw new Error('Production requires PUBLIC_URL and an absolute DATA_DIR.')
  }
  if (existingLocal && (demo || !env.PORT || !isAbsolute(env.DATA_DIR || '') ||
      !['127.0.0.1','::1'].includes(host) || flag(env.RELAY_INITIALIZE))) {
    throw new Error('Local upgrades require an explicit PORT, loopback HOST, existing absolute DATA_DIR and initialization off.')
  }
  const initialize = !existingLocal && (!production || flag(env.RELAY_INITIALIZE))
  const manualOnly = !demo && flag(env.RELAY_MANUAL_ONLY)
  const deliveryEnabled = demo || flag(env.RELAY_DELIVERY_ENABLED, !production && !existingLocal && !manualOnly)
  if (production && initialize && deliveryEnabled) throw new Error('Initialize with delivery disabled.')
  // Polls Telegram only once an owner connects an inbox in Settings.
  const telegramInbox = !demo && !manualOnly && flag(env.RELAY_TELEGRAM_INBOX, true)
  const trustLoopbackProxy = !demo && flag(env.RELAY_TRUST_LOOPBACK_PROXY)
  if (trustLoopbackProxy && !['127.0.0.1','::1'].includes(host)) {
    throw new Error('Trusting a local proxy requires a loopback listener.')
  }
  return { production, demo, origin, port, host, dir:resolve(env.DATA_DIR || './data'), initialize, deliveryEnabled, manualOnly, trustLoopbackProxy, telegramInbox }
}

export function openDatabase(filename) {
  const db = new DatabaseSync(filename)
  try {
    // Only one scheduler may run crash recovery or claim work in this database.
    db.exec('PRAGMA busy_timeout=1000; PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; BEGIN EXCLUSIVE; COMMIT;')
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

export function openState({dir, initialize, demo, production}) {
  if (demo) return { db:openDatabase(':memory:'), key:Buffer.alloc(32) }
  const path = resolve(dir, 'relay.sqlite')
  const keyPath = resolve(dir, 'bot.key')
  const existed = existsSync(path)
  if (existed !== existsSync(keyPath)) throw new Error('Incomplete state. Restore relay.sqlite and its matching bot.key together.')
  if (!existed) {
    if (!initialize) throw new Error('No Relay state. Verify the data mount before authorizing initialization.')
    mkdirSync(dir, { recursive:true, mode:0o700 })
    writeFileSync(keyPath, randomBytes(32), { flag:'wx', mode:0o600 })
  }
  if (production && (statSync(dir).mode & 0o077 || statSync(keyPath).mode & 0o077)) {
    throw new Error('Relay state and bot.key must be private to the service user.')
  }
  const key = readFileSync(keyPath)
  if (key.length !== 32) throw new Error('Invalid bot.key. Restore the original key from backup.')
  const db = openDatabase(path)
  if (!initialize) {
    const initialized = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get()
    if (!initialized || !db.prepare('SELECT 1 FROM accounts WHERE admin=1').get()) {
      db.close()
      throw new Error('No administrator. Verify the state and complete authorized setup before normal startup.')
    }
  }
  return { db, key }
}

// The one-time code is available only on the server. Never send it to service logs.
export function setupFile(dir) {
  const path = resolve(dir, 'setup-code')
  return {
    path,
    read() {
      if (!existsSync(path)) writeFileSync(path, randomBytes(18).toString('base64url'), { flag:'wx', mode:0o600 })
      const code = readFileSync(path,'utf8').trim()
      if (!code || statSync(path).mode & 0o077) throw new Error('Invalid or non-private setup file.')
      return code
    },
    clear() {
      if (existsSync(path)) unlinkSync(path)
    }
  }
}

export function startWorker(queue, onFailure, interval = 1000) {
  let active
  const timer = queue.deliveryEnabled && !queue.manualOnly && setInterval(() => {
    if (!active) active = queue.tick().catch(onFailure).finally(() => { active = null })
  }, interval)
  return async () => {
    clearInterval(timer)
    await active
  }
}
