import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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

test('Relay has complete static social metadata and an accessible lossless share WebP', () => {
  const head = readFileSync('web/index.html','utf8').split('</head>')[0]
  const origin = 'https://repost.agentcmd.cloud'
  const tags = new Map()
  for (const [,name,value] of head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]+)"\s*\/>/g)) {
    assert.ok(!tags.has(name),`Duplicate meta tag: ${name}`)
    tags.set(name,value)
  }
  assert.match(head,/<title>Relay · Pipeline<\/title>/)
  assert.match(head,/<link rel="icon" href="\/relay\.svg"/)
  assert.ok(head.includes(`rel="canonical" href="${origin}/"`))
  assert.ok(tags.get('description')?.includes('Discord and Telegram'))
  assert.equal(tags.get('og:type'),'website')
  assert.equal(tags.get('og:site_name'),'Relay')
  assert.equal(tags.get('og:url'),origin+'/')
  assert.ok(tags.get('og:title')?.includes('Relay'))
  assert.equal(tags.get('og:description'),tags.get('description'))
  assert.equal(tags.get('og:image'),origin+'/relay-share-82b62e996df81fdc.webp')
  assert.equal(tags.get('og:image:type'),'image/webp')
  assert.equal(tags.get('twitter:card'),'summary_large_image')
  for (const name of ['title','description','image','image:alt']) {
    assert.equal(tags.get('twitter:'+name),tags.get('og:'+name))
  }
  assert.match(tags.get('og:image:alt'),/Relay paper-plane logo.*Discord and Telegram/)
  const image=readFileSync('web/public/relay-share-82b62e996df81fdc.webp')
  assert.equal(image.subarray(0,4).toString(),'RIFF')
  assert.equal(image.subarray(8,12).toString(),'WEBP')
  assert.equal(image.subarray(12,16).toString(),'VP8L')
  assert.equal(image[20],0x2f)
  const dimensions=image.readUInt32LE(21)
  const width=(dimensions & 0x3fff)+1, height=((dimensions >>> 14) & 0x3fff)+1
  assert.equal(width,1200)
  assert.equal(height,630)
  assert.equal(Number(tags.get('og:image:width')),width)
  assert.equal(Number(tags.get('og:image:height')),height)
  assert.equal('relay-share-'+createHash('sha256').update(image).digest('hex').slice(0,16)+'.webp','relay-share-82b62e996df81fdc.webp')
  assert.ok(image.length < 5_000_000)
})
