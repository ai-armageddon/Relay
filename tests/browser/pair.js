// Playwright CLI run-code --filename tests/browser/pair.js in a fresh Chromium session.
// The X feed and extension worker are local fixtures. No portal or account required.
async page => {
  const feed = 'https://pair.invalid/home'
  const first = '1900000000000000002', second = '1900000000000000001'
  const saved = new Map(), pairs = [], errors = []
  let reject = false, sequence = 0
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  page.setDefaultTimeout(4000)
  await page.setViewportSize({width:360,height:800})
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>route.request().url()===feed
    ? route.fulfill({path:'tests/extension/feed.html'}) : route.abort())
  await page.exposeFunction('relayMessage',message=>{
    const {type,id} = message
    if (type==='relay.saved') return {posts:message.statusIds.map(key=>saved.get(key)).filter(Boolean)}
    if (type==='relay.capture') {
      const statusId = message.post.url.split('/').pop()
      const pairCandidate = saved.has(first) ? {id:saved.get(first).id,statusId:first} : undefined
      const id = 'post-'+(++sequence)
      saved.set(statusId,{id,statusId,removable:true})
      return {id,held:false,undoToken:'undo-'+id,pairCandidate}
    }
    if (type==='relay.pair') {
      pairs.push(message)
      if (message.firstId!==saved.get(first)?.id || message.secondId!==saved.get(second)?.id) errors.push('Wrong pair order or stale IDs')
      return reject ? {error:'Previous post unavailable'} : {}
    }
    if (type==='relay.undo' && saved.get(second)?.id===id && message.undoToken==='undo-'+id) saved.delete(second)
    else errors.push('Unexpected action '+type)
    return {}
  })
  const panel = page.locator('.relay-x-pair')
  const pair = panel.getByRole('button',{name:'Pair posts',exact:true})
  const hidden = ()=>panel.waitFor({state:'hidden'})
  const add = selector=>page.locator(selector).getByRole('button',{name:'Add to pipeline',exact:true})
  const tick = selector=>page.locator(selector).getByRole('button',{name:'Remove from pipeline',pressed:true})
  async function offer(keyboard = false) {
    saved.clear()
    await page.goto(feed)
    await page.evaluate(()=>{
      const base = document.createElement('base')
      base.href = 'https://x.com/'
      document.head.prepend(base)
      window.chrome.runtime = {sendMessage:window.relayMessage}
    })
    await page.addStyleTag({path:'extension/content.css'})
    await page.addScriptTag({path:'extension/content.js'})
    await add('#quote').click()
    await tick('#quote').waitFor()
    check(!await panel.count(),'First capture prompted for a pair')
    if (keyboard) await add('#original').press('Enter')
    else await add('#original').click()
    await tick('#original').waitFor()
    await pair.waitFor()
  }
  async function screenshot(size) {
    await page.waitForFunction(()=>[...document.querySelectorAll('.relay-x-button')].every(button=>{
      const [r,g,b] = getComputedStyle(button,'::before').backgroundColor.match(/\d+/g).map(Number)
      return g>r && g>b
    }))
    await page.screenshot({path:'output/playwright/pair-'+size+'.png'})
  }
  await offer()
  await screenshot('mobile')
  check(await panel.getByRole('link').evaluate((link,statusId)=>
    link.href==='https://x.com/i/web/status/'+statusId && link.relList.contains('noreferrer') && link.target==='_blank',first),
  'Wrong link to previous post')
  check(await panel.evaluate(el=>{
    const box = el.getBoundingClientRect()
    return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight
  }),'Pair prompt clipped on mobile')
  await page.evaluate(()=>window.dispatchEvent(new Event('scroll')))
  check(await pair.isVisible(),'A scroll event dismissed a visible pairing prompt')
  await pair.evaluate(button=>button.click())
  check(await pair.isVisible(),'Synthetic click dismissed the prompt')
  await page.keyboard.press('Escape')
  await hidden()
  await offer()
  await panel.getByRole('button',{name:'Keep separate'}).click()
  await hidden()
  check(saved.size===2,'Dismissing removed a post')
  await offer()
  await page.mouse.click(5,5)
  await hidden()
  await offer()
  await page.getByRole('button',{name:'Undo',exact:true}).last().click()
  await hidden()
  await add('#original').waitFor()
  check(saved.size===1 && saved.has(first),'Undo removed the wrong post')
  await offer()
  await page.evaluate(()=>window.update(document.querySelector('#original')))
  await hidden()
  await offer()
  saved.delete(first)
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await hidden()
  await offer()
  await panel.waitFor({state:'hidden',timeout:11000})
  check(saved.size===2,'An expired prompt removed a post')
  check(!pairs.length,'Paired without a trusted choice')
  await page.setViewportSize({width:1200,height:880})
  await offer()
  await screenshot('desktop')
  reject = true
  await pair.click()
  await page.getByText('Previous post unavailable').waitFor()
  await hidden()
  check(saved.size===2 && pairs.length===1,'Failure changed the captures or retried pairing')
  await offer(true)
  reject = false
  check(await pair.evaluate(button=>button===document.activeElement),'Keyboard focus missed the pair action')
  await page.keyboard.press('Enter')
  await page.getByText('Posts paired').waitFor()
  await hidden()
  check(saved.size===2 && pairs.length===2,'Expected one request per explicit choice')
  check(!errors.length,errors.join(', '))
  return 'Pairing, dismissal, Undo, recycled cards, mobile placement and conflict recovery passed.'
}
