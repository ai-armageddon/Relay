import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Never include the raw argument in a diagnostic. Someone could paste a
// password-bearing URL instead of the public portal address by mistake.
export function publicOrigin(value) {
  const invalid = () => { throw new Error('Specify one public HTTPS origin, e.g. https://relay.example.org') }
  if (typeof value !== 'string' || !/^https:\/\/[^\s/:@\\?#%*]+(?::\d+)?\/?$/i.test(value)) invalid()
  let url
  try { url = new URL(value) } catch { invalid() }
  // Only emit a concrete Chrome host pattern. Reject empty or wildcard labels.
  if (url.port === '0' || url.hostname.length > 253 || url.hostname.split('.').some(
    label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
  )) invalid()
  return url.origin
}

export function releaseTarget(args, configuredOrigin = process.env.PUBLIC_URL) {
  // Preserve the original domain-specific, no-argument commands.
  if (!args.length) return {
    origin:publicOrigin(configuredOrigin), out:resolve('output/repost'), filename:'relay-repost.tar.gz'
  }
  const values = args[0] === '--origin' ? args.slice(1) : args
  const origin = publicOrigin(values.length === 1 ? values[0] : null)
  const { hostname, port } = new URL(origin)
  const folder = port ? hostname+'_'+port : hostname
  return { origin, out:resolve('output/releases',folder), filename:'relay.tar.gz' }
}

export function releaseTempDir() {
  const dir = mkdtempSync(join(tmpdir(),'relay-release-'))
  process.once('exit', () => rmSync(dir, {recursive:true, force:true}))
  return dir
}
