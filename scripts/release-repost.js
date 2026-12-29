import { build } from 'vite'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { packageExtension } from './package-extension.js'
import { releaseTarget, releaseTempDir } from './release-target.js'
import pkg from '../package.json' with { type: 'json' }

const {origin, out, filename} = releaseTarget(process.argv.slice(2))
mkdirSync(out, { recursive:true })
const stage = releaseTempDir()
mkdirSync(resolve(stage,'server'))
const dist = resolve(stage, 'dist')
await build({
  root:'web', mode:'repost', configFile:false, envFile:false, publicDir:false, logLevel:'warn',
  // A portable release may target a different public HTTPS origin.
  plugins:[{name:'relay-share-origin',transformIndexHtml:html=>html.replaceAll('https://repost.agentcmd.cloud/',origin+'/')}],
  build:{outDir:dist, emptyOutDir:false, sourcemap:false}
})
copyFileSync('web/public/relay.svg',resolve(dist,'relay.svg'))
copyFileSync('web/public/relay-share-82b62e996df81fdc.webp',resolve(dist,'relay-share-82b62e996df81fdc.webp'))
copyFileSync('web/public/third-party-notices.txt',resolve(dist,'third-party-notices.txt'))
packageExtension(resolve(dist,'relay-extension.zip'), origin)
for (const name of ['accounts','app','bots','channels','daily','defaults','destinations','forecast','history','inbox','links','pipeline','recover','runtime','start']) {
  copyFileSync('server/'+name+'.js', resolve(stage,'server',name+'.js'))
}
const manifest = {
  name:pkg.name, version:pkg.version, engines:pkg.engines, type:'module', private:true, relayOrigin:origin,
  scripts:{start:'node server/start.js'}
}
writeFileSync(resolve(stage,'package.json'), JSON.stringify(manifest,null,2)+'\n')
// Only the staged server, static assets and runtime manifest go to the host.
const entries = readdirSync(stage,{recursive:true})
if (entries.some(p=>!(/^(server|dist|dist\/assets|package\.json|server\/\w+\.js|dist\/(index\.html|third-party-notices\.txt|relay\.svg|relay-share-82b62e996df81fdc\.webp|relay-extension\.zip|assets\/[\w-]+\.(css|js|woff2)))$/.test(p)))) {
  throw new Error('Unexpected file in release')
}
const output = resolve(out,filename)
// Do not include the builder's local account, group or extended metadata.
execFileSync('tar',[
  '--format=ustar','--numeric-owner','--owner=0','--group=0',
  '-czf',output,'-C',stage,'package.json','server','dist'
],{env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}})
const hash = createHash('sha256').update(readFileSync(output)).digest('hex')
writeFileSync(output+'.sha256',hash+'  '+filename+'\n')
copyFileSync(resolve(dist,'relay-extension.zip'),resolve(out,'relay-extension.zip'))
console.log('Portal',origin)
console.log('Release folder',relative(process.cwd(),out))
console.log('Archive',filename)
console.log('SHA-256',hash)
