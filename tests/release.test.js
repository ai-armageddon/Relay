import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { packageExtension } from '../scripts/package-extension.js'
import { publicOrigin, releaseTarget, releaseTempDir } from '../scripts/release-target.js'

test('generic release requires one explicit HTTPS origin and rejects unsafe or ambiguous addresses', () => {
  const sample = 'relay.example.org'
  const expected = /Specify one public HTTPS origin/
  assert.throws(() => releaseTarget(['--origin']),expected)
  assert.throws(() => releaseTarget(['--origin','https://'+sample,'extra']),expected)
  for (const invalid of [
    '', sample, 'http://'+sample, 'https://*.example.org', 'https://'+sample+'/sub/..',
    'https://'+sample+'?', 'https://'+sample+'#', 'https://@'+sample,
    'https://'+sample+':0', 'https://'+sample+':65536', 'https://'+sample+':',
    'https://'+sample+'/%2f', 'https://relay..example.org', 'https://'+sample+'/\n',
  ]) assert.throws(() => publicOrigin(invalid), expected)
  const marker = 'omitted-input'
  assert.throws(() => publicOrigin('https://'+marker+'@'+sample), err => !err.message.includes(marker))
})

test('release paths keep generic builds apart by host and port and preserve legacy compatibility', () => {
  assert.throws(() => releaseTarget([],null))
  assert.deepEqual(releaseTarget([],"https://relay.example.org"), {
    origin:'https://relay.example.org', out:resolve('output/repost'), filename:'relay-repost.tar.gz'
  })
  assert.deepEqual(releaseTarget(['--origin','https://RELAY.EXAMPLE.ORG:443/']), {
    origin:'https://relay.example.org', out:resolve('output/releases/relay.example.org'), filename:'relay.tar.gz'
  })
  assert.equal(releaseTarget(['https://relay.example.org:8443']).out,resolve('output/releases/relay.example.org_8443'))
})

test('the packaged extension pins the requested HTTPS origin and leaves generic development files alone', async t => {
  const tmp = releaseTempDir()
  const read = (name,origin) => {
    const filename = join(tmp,name)
    packageExtension(filename, origin)
    return unzipSync(readFileSync(filename))
  }
  const target = 'https://relay.example.org:8443'
  const zip = read('deployed.zip',target)
  const manifest = JSON.parse(Buffer.from(zip['manifest.json']))
  assert.deepEqual(manifest.optional_host_permissions,['https://relay.example.org/*'])
  assert.match(Buffer.from(zip['options.html']).toString(),/id="portal" readonly/)
  const previous = globalThis.chrome
  t.after(() => { if(previous) globalThis.chrome=previous; else delete globalThis.chrome })
  globalThis.chrome = {storage:{local:{setAccessLevel:({accessLevel})=>assert.equal(accessLevel,'TRUSTED_CONTEXTS')}}}
  const portal = await import('data:text/javascript;base64,'+Buffer.from(zip['portal.js']).toString('base64'))
  assert.equal(portal.localPortal,target)
  assert.equal(portal.portalOrigin(target+'/'),target)
  assert.deepEqual(portal.hostAccess(target).origins,manifest.optional_host_permissions)
  assert.throws(()=>portal.portalOrigin('https://relay.example.org'))
  assert.throws(()=>portal.portalOrigin('https://another.example.org:8443'))
  const dev = read('development.zip')
  for (const name of ['manifest.json','portal.js','options.html']) {
    assert.ok(Buffer.from(dev[name]).equals(readFileSync('extension/'+name)))
  }
})
