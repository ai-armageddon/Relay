// Build a new local release without writing to a live dist/ or inspecting data/.
import { build } from 'vite'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { packageExtension } from './package-extension.js'
import pkg from '../package.json' with { type: 'json' }

const out = resolve('output/local-upgrades')
mkdirSync(out,{recursive:true})
const stage = mkdtempSync(join(out,'relay-'))
const dist = join(stage,'dist')
await build({
  root:'web', mode:'repost', configFile:false, envFile:false, publicDir:false, logLevel:'warn',
  build:{outDir:dist,emptyOutDir:false,sourcemap:false}
})
copyFileSync('web/public/relay.svg',join(dist,'relay.svg'))
copyFileSync('web/public/relay-share-82b62e996df81fdc.webp',join(dist,'relay-share-82b62e996df81fdc.webp'))
copyFileSync('web/public/third-party-notices.txt',join(dist,'third-party-notices.txt'))
packageExtension(join(dist,'relay-extension.zip'))
mkdirSync(join(stage,'server'))
for (const name of ['accounts','app','bots','channels','daily','defaults','destinations','forecast','history','inbox','links','pipeline','recover','runtime','start']) {
  copyFileSync('server/'+name+'.js',join(stage,'server',name+'.js'))
}
writeFileSync(join(stage,'package.json'),JSON.stringify({
  name:pkg.name,version:pkg.version,engines:pkg.engines,type:'module',private:true,
  relayExistingLocal:true,scripts:{serve:'node server/start.js'}
},null,2)+'\n')
console.log('Local upgrade staged in',relative(process.cwd(),stage))
console.log('No server started. See docs/access.md before applying to existing state.')
