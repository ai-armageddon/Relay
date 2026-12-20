import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { publicOrigin } from './release-target.js'

// Keep the archive self-contained and exclude local files in the source folder.
const paths = ['manifest.json', 'relay.png', 'worker.js', 'portal.js', 'options.js',
  'options.css', 'options.html', 'content.js', 'content.css']
export function packageExtension(destination, origin) {
  const files = Object.fromEntries(paths.map(name => [name, readFileSync('extension/' + name)]))
  if (origin !== undefined) {
    origin = publicOrigin(origin)
    const manifest = JSON.parse(files['manifest.json'])
    // Chrome host permissions use the hostname. The extension also checks
    // the exact HTTPS origin so a nonstandard port stays pinned.
    manifest.optional_host_permissions = ['https://'+new URL(origin).hostname+'/*']
    files['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2))
    const portal = files['portal.js'].toString()
    const defaultValue = "'http://localhost:3912'"
    const originReturn = 'return url.origin;'
    if (!portal.includes(defaultValue) || !portal.includes(originReturn)) throw new Error('Check the extension default before packaging.')
    files['portal.js'] = Buffer.from(portal
      .replace(defaultValue, () => JSON.stringify(origin))
      .replace(originReturn, "if (url.origin !== localPortal) throw new Error('Use the portal this extension was built for.');\n  return url.origin;"))
    files['options.html'] = Buffer.from(files['options.html'].toString()
      .replace('id="portal"', 'id="portal" readonly')
      .replace('Choose where to send posts you save from X.', 'Use the personal key from this Relay portal.'))
  }
  writeFileSync(destination, zipSync(files))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  packageExtension('dist/relay-extension.zip', process.env.RELAY_EXTENSION_ORIGIN || undefined)
}
