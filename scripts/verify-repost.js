// Local release rehearsal only. No user creation, token issuance or provider requests.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, existsSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import { releaseTarget, releaseTempDir } from './release-target.js'

const args = process.argv.slice(2)
// Explicit offline alternative for environments that prohibit listening sockets.
// It exercises the real request handler but does not verify TCP transport.
const inProcess = args.includes('--in-process')
const {origin:target, out, filename} = releaseTarget(args.filter(arg=>arg!=='--in-process'))
const archive = resolve(out,filename)
const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
assert.equal(readFileSync(archive+'.sha256','utf8').trim(),hash+'  '+filename)
const files = execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).trim().split('\n')
assert.ok(files.every(name => /^(server\/|dist\/|dist\/assets\/|package\.json|server\/\w+\.js|dist\/(index\.html|third-party-notices\.txt|relay\.svg|relay-share-82b62e996df81fdc\.webp|relay-extension\.zip|assets\/[\w-]+\.(css|js|woff2)))$/.test(name)))
const dir = releaseTempDir()
execFileSync('tar',['-xzf',archive,'-C',dir])
const manifest = JSON.parse(readFileSync(join(dir,'package.json')))
assert.equal(manifest.relayOrigin,target)
assert.equal(manifest.dependencies,undefined)
const env = {PUBLIC_URL:target,DATA_DIR:join(dir,'empty-state'),RELAY_DELIVERY_ENABLED:'false',RELAY_INITIALIZE:'false'}
const refused = spawnSync(process.execPath,['server/start.js'],{cwd:dir,env,encoding:'utf8',timeout:5000})
assert.equal(refused.status,1)
assert.match(refused.stderr,/No Relay state/)
assert.ok(!existsSync(env.DATA_DIR))
const { createApp } = await import(pathToFileURL(join(dir,'server/app.js')))
const { runtime,openDatabase } = await import(pathToFileURL(join(dir,'server/runtime.js')))
const options = runtime({...env,NODE_ENV:'production'})
const db = openDatabase(':memory:')
// A symbol cannot equal any value from an HTTP JSON request.
const {server,queue} = await createApp(db,{...options,setupCode:Symbol()})
assert.equal(queue.deliveryEnabled,false)
try {
  let base
  if (!inProcess) {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    base = 'http://127.0.0.1:'+server.address().port
  }
  async function read(path) {
    let response
    if (inProcess) {
      const headers = new Headers()
      let status = 200
      const req = {method:'GET',url:path,headers:{host:new URL(target).host},socket:{remoteAddress:'127.0.0.1'}}
      const res = {
        setHeader(name,value) { headers.set(name,value) },
        writeHead(code,values) { status=code; for (const [name,value] of Object.entries(values)) headers.set(name,value) },
        end(body) { response = new Response(body,{status,headers}) }
      }
      await server.listeners('request')[0](req,res)
      assert.ok(response,'Handler did not end the response')
    } else response = await fetch(base+path,{redirect:'error'})
    assert.equal(response.status,200)
    assert.equal(response.headers.get('set-cookie'),null)
    return response
  }
  assert.deepEqual(await (await read('/healthz')).json(),{status:'ok'})
  assert.deepEqual(await (await read('/api/state')).json(),{user:null,demo:false,setup:true,needsCode:true})
  const html = await (await read('/')).text()
  assert.ok(html.includes(`<link rel="canonical" href="${target}/"`))
  assert.ok(html.includes(`property="og:url" content="${target}/"`))
  assert.ok(html.includes(`property="og:image" content="${target}/relay-share-82b62e996df81fdc.webp"`))
  assert.ok(html.includes(`name="twitter:image" content="${target}/relay-share-82b62e996df81fdc.webp"`))
  assert.match(html, /name="twitter:card" content="summary_large_image"/)
  assert.match(html, /property="og:image:alt" content="[^"]+"/)
  assert.match(html, /name="twitter:image:alt" content="[^"]+"/)
  const share = await read('/relay-share-82b62e996df81fdc.webp')
  assert.equal(share.headers.get('content-type'),'image/webp')
  const image = Buffer.from(await share.arrayBuffer())
  assert.equal(image.subarray(0,4).toString(),'RIFF')
  assert.equal(image.subarray(8,12).toString(),'WEBP')
  assert.equal(image.subarray(12,16).toString(),'VP8L')
  assert.equal(image[20],0x2f)
  const dimensions=image.readUInt32LE(21)
  assert.equal((dimensions & 0x3fff)+1,1200)
  assert.equal(((dimensions >>> 14) & 0x3fff)+1,630)
  assert.ok(share.headers.get('cache-control')?.includes('no-store'))
  assert.equal(share.headers.get('x-content-type-options'),'nosniff')
  assert.ok(image.equals(readFileSync('web/public/relay-share-82b62e996df81fdc.webp')))
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m=>m[1])
  assert.ok(assets.some(asset=>asset.endsWith('.js')))
  assert.ok(assets.some(asset=>asset.endsWith('.css')))
  for (const asset of assets) {
    const content = await (await read(asset)).text()
    assert.ok(content.length>0)
    assert.ok(!content.includes('relay-local-demo'))
  }
  assert.match(await (await read('/third-party-notices.txt')).text(),/OPEN FONT LICENSE/i)
  const zip = await read('/relay-extension.zip')
  assert.equal(zip.headers.get('content-type'),'application/zip')
  const bytes = Buffer.from(await zip.arrayBuffer())
  assert.ok(bytes.equals(readFileSync(resolve(out,'relay-extension.zip'))))
  const extension = unzipSync(bytes)
  const manifest = JSON.parse(Buffer.from(extension['manifest.json']))
  assert.deepEqual(manifest.optional_host_permissions,['https://'+new URL(target).hostname+'/*'])
  assert.deepEqual(manifest.content_scripts[0].matches,['https://x.com/*','https://www.x.com/*','https://mobile.x.com/*'])
  assert.ok(Buffer.from(extension['portal.js']).toString().includes(target))
  console.log('Pass: release checksum, allowlist, empty-state refusal, '+(inProcess?'in-process request handling (no TCP listener)':'isolated HTTP readiness')+', anonymous state, UI assets, social cards and target-only ZIP')
} finally {
  if (server.listening) await new Promise(resolve=>server.close(resolve))
  db.close()
}
