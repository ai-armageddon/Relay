// Playwright CLI run-code --filename tests/browser/toggle.js in a fresh Chromium session.
// Intercept every request. Only the extension worker is mocked across page reloads.
async page => {
  const feed = 'https://toggle.invalid/home'
  const original = '1900000000000000001'
  const quote = '1900000000000000002'
  const saved = new Map()
  const errors = []
  let sequence = 0, reject = '', cached
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  page.setDefaultTimeout(4000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>route.request().url()===feed
    ? route.fulfill({path:'tests/extension/feed.html'}) : route.abort())
  await page.exposeFunction('relayMessage',message=>{
    const {type,id,statusId} = message
    if (type==='relay.saved') {
      if (message.force) cached = undefined
      const index = cached ?? saved
      return {posts:message.statusIds.filter(key=>index.has(key)).map(key=>index.get(key))}
    }
    if (type===reject) return {error:'Rejected '+type}
    if (type==='relay.capture') {
      const key = message.post.url.split('/').pop()
      const id = 'post-'+(++sequence)
      saved.set(key,{id,statusId:key,removable:true})
      return {id,held:key===quote,undoToken:'undo-'+id}
    }
    if (type==='relay.undo' && saved.get(original)?.id===id && message.undoToken==='undo-'+id) saved.delete(original)
    else if (type==='relay.remove' && saved.get(statusId)?.id===id) saved.delete(statusId)
    else errors.push('Unexpected action or stale identity for '+type)
    return {}
  })
  async function load() {
    if (page.url()===feed) await page.reload()
    else await page.goto(feed)
    await page.evaluate(()=>{
      const base = document.createElement('base')
      base.href = 'https://x.com/'
      document.head.prepend(base)
      window.chrome.runtime = {sendMessage:window.relayMessage}
    })
    await page.addStyleTag({path:'extension/content.css'})
    await page.addScriptTag({path:'extension/content.js'})
  }
  const add = selector=>page.locator(selector).getByRole('button',{name:'Add to pipeline',exact:true})
  const remove = selector=>page.locator(selector).getByRole('button',{name:'Remove from pipeline',exact:true,pressed:true})
  const duplicate = ()=>page.locator('#original').evaluate(article=>{
    const copy = article.cloneNode(true)
    copy.id='copy'
    article.after(copy)
  })
  await load()
  const plane = add('#original'), tick = remove('#original')
  await plane.waitFor()
  const icon = await plane.locator('svg').innerHTML()
  reject = 'relay.capture'
  await plane.click()
  await page.getByText('Rejected relay.capture').waitFor()
  check(await plane.isVisible() && !saved.size,'A failed capture appeared saved')
  reject = ''
  await duplicate()
  await add('#copy').waitFor()
  await plane.click()
  await tick.waitFor()
  await remove('#copy').waitFor()
  check(saved.has(original) && await tick.locator('svg').innerHTML()!==icon,'The plane did not change after capture')
  await page.waitForFunction(()=>{
    const button = document.querySelector('#original .relay-x-button')
    const [r,g,b] = getComputedStyle(button,'::before').backgroundColor.match(/\d+/g).map(Number)
    return g>r && g>b
  })
  await page.getByRole('button',{name:'Undo',exact:true}).click()
  await plane.waitFor()
  await add('#copy').waitFor()
  check(!saved.size && await plane.locator('svg').innerHTML()===icon,'Undo did not restore the plane')

  await plane.press('Enter')
  await tick.waitFor()
  await load()
  await tick.waitFor()
  check(!await page.getByRole('button',{name:'Undo'}).count(),'Reload left an undo action')
  await duplicate()
  await remove('#copy').waitFor()
  await page.locator('#recycle').click()
  await plane.waitFor()
  reject = 'relay.remove'
  await remove('#copy').click()
  await page.getByText('Rejected relay.remove').waitFor()
  check(saved.has(original) && await remove('#copy').isVisible(),'Failed removal lost the checkmark')
  reject = ''
  await remove('#copy').click()
  await add('#copy').waitFor()
  check(!saved.size,'The saved post was not removed')
  await add('#quote').click()
  await remove('#quote').waitFor()
  check(saved.has(quote) && !await page.locator('[role=link] .relay-x-button').count(),'Captured the quoted post instead')
  await remove('#quote').click()
  await add('#quote').waitFor()
  check(!saved.size && !await page.locator('[data-clicks]').count(),'Toggle changed an X action')
  // A portal update can prevent removal or clear the check after delivery.
  const refresh = ()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  saved.set(quote,{id:'protected',statusId:quote,removable:false})
  await refresh()
  await page.locator('#quote').getByRole('button',{name:/Review in Relay/,pressed:true}).click()
  await page.getByText(/Review this post in Relay/).waitFor()
  check(saved.has(quote),'Removed a protected entry')
  saved.clear()
  await refresh()
  await add('#quote').waitFor()
  // A portal delete can happen before the focus refresh or while X is
  // still open. Clicking a stale check must not remove a replacement.
  await add('#quote').click()
  await remove('#quote').waitFor()
  const expired = saved.get(quote)
  cached = new Map(saved)
  saved.delete(quote)
  await remove('#quote').click()
  await page.getByText(/No longer in Relay/).waitFor()
  await add('#quote').waitFor()
  await add('#quote').click()
  await remove('#quote').waitFor()
  check(saved.get(quote)?.id!==expired.id,'Failed to re-add a deleted post')
  cached = new Map(saved)
  saved.set(quote,{id:'replacement',statusId:quote,removable:true})
  await remove('#quote').click()
  await page.getByText(/saved again/).waitFor()
  check(saved.get(quote)?.id==='replacement','Deleted a replacement using a stale check')
  saved.delete(quote)
  await refresh()
  await add('#quote').waitFor()
  await add('#quote').click()
  await remove('#quote').waitFor()
  check(saved.has(quote),'Portal removal blocked recapture')
  check(!errors.length,errors.join(', '))
  return 'Capture, undo, removal, failure recovery, reload, duplicate and recycled cards, and quotes passed.'
}
