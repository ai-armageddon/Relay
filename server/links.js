function invalid(message) {
  throw Object.assign(new Error(message), {status:400})
}

// Only canonical X links participate in status matching. Other sites can
// have paths that end in /status/123 too.
export function xStatus(url) {
  return url?.match(/^https:\/\/(?:x|fxtwitter)\.com\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})$/)?.[1]
}

function normalize(value, allowWeb) {
  // URL parsing alone repairs incomplete schemes and strips tabs/newlines.
  // Require an explicit host and reject userinfo before normalizing.
  const host = typeof value === 'string' && value.match(/^https?:\/\/([^/?#]+)/i)?.[1]
  const url = host && !host.includes('@') && !/[\s\\\x00-\x1f\x7f-\x9f]/.test(value) && URL.parse(value)
  if (!url || !url.hostname || url.hostname.startsWith('.') || url.hostname.includes('..')) {
    invalid('Enter a complete HTTP or HTTPS link without spaces or sign-in details.')
  }
  const match = url.pathname.match(/^\/(\w{1,15}|i\/web)\/status\/(\d{1,22})(?:\/|$)/)
  const fx = url.hostname === 'fxtwitter.com'
  if (match && (fx || /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname))) {
    return {url:'https://' + (fx ? 'fxtwitter.com/' : 'x.com/') + match[1] + '/status/' + match[2], account:match[1]}
  }
  if (!allowWeb) invalid('Use an X post URL like https://x.com/name/status/123.')
  return {url:url.href, hostname:url.hostname}
}

function media(value) {
  const src = typeof value === 'string' && URL.parse(value)
  return src?.protocol === 'https:' && src.host === 'pbs.twimg.com' &&
    !src.username && !src.password && src.href.length <= 2048 ? src.href : ''
}

export function linkMessage(post) {
  return [post.url,...(post.links ?? [])].join('\n')
}

export function preview(input, allowWeb = false) {
  const {url,account,hostname} = normalize(input.url,allowWeb)
  const {links:extra = []} = input
  if (!Array.isArray(extra)) invalid('Provide additional links as a list.')
  if (!allowWeb && extra.length) invalid('Add supplemental links in the portal.')
  const links = extra.map(value => normalize(value,allowWeb).url)
  const seen = new Set()
  for (const link of [url,...links]) {
    const key = xStatus(link) ?? link
    if (seen.has(key)) invalid('Include each link only once.')
    seen.add(key)
  }
  if (linkMessage({url,links}).length > 2000) invalid('Keep all links and line breaks within 2,000 characters.')

  const clean = (str, max) => typeof str === 'string' ? str.trim().slice(0, max) : ''
  const fallback = typeof input.handle === 'string' && /^\w{1,15}$/.test(input.handle) ? input.handle : ''
  const handle = ['i','i/web'].includes(account) ? fallback : account || ''
  return {
    url, ...(links.length > 0 && {links}), handle,
    authorName:hostname || clean(input.authorName,120), text:clean(input.text,26000),
    imageUrl:account ? media(input.imageUrl) : '', avatarUrl:account ? media(input.avatarUrl) : '',
  }
}

// The stored supplemental URLs are already normalized and newline-free.
export function parseLinks(row) {
  if (row.links) row.links = row.links.split('\n')
  else delete row.links
  if (row.url && !xStatus(row.url)) row.webLink = true
  return row
}
