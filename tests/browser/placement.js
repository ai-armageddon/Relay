// Playwright CLI run-code --filename tests/browser/placement.js
// Use a fresh Chromium profile with extension/ loaded unpacked. All page traffic
// is intercepted. Only the local fixture's native actions are clicked.
async page => {
  const fixture = 'tests/extension/feed.html'
  const output = 'output/playwright/placement/'
  const baseline = 'https://control.invalid/home'
  const feed = 'https://x.com/home'
  const widths = [1200, 390, 320]
  const order = ['reply', 'retweet', 'like', 'analytics', 'bookmark', 'share']
  const article = page.locator('#original')
  const share = article.locator('[data-action=share]')
  const plane = article.getByRole('button', {name:'Add to pipeline', exact:true})
  const tip = page.locator('.relay-x-tooltip')
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const resize = width => page.setViewportSize({width, height:880})
  const errors = []
  page.setDefaultTimeout(3500)
  page.on('pageerror', error => errors.push(error.name))
  await page.route('**/*', route => {
    const request = route.request()
    if (request.method() === 'GET' && [baseline,feed].includes(request.url())) {
      return route.fulfill({path:fixture})
    }
    return route.abort()
  })

  const geometry = () => page.locator('.actions').evaluateAll(rows => rows.map(row => {
    const rect = el => {
      const {left, right, top, bottom, width, height} = el.getBoundingClientRect()
      return {left,right,top,bottom,width,height,x:(left+right)/2,y:(top+bottom)/2}
    }
    const native = [...row.querySelectorAll('[data-action]')].map(el => ({name:el.dataset.action,...rect(el)}))
    const button = row.querySelector('.relay-x-button')
    return {native, row:rect(row), button:button && rect(button)}
  }))
  const unique = async stage => {
    check(await page.locator('article').evaluateAll(cards => cards.every(card =>
      card.querySelectorAll('.relay-x-button').length === 1 &&
      card.querySelector('.actions')?.lastElementChild.matches('button.relay-x-button') &&
      !card.querySelector('[data-testid="Tweet-User-Avatar"] .relay-x-button,[role=link] .relay-x-button')
    )), 'Expected one final action button per top-level post after ' + stage)
  }

  // Same markup on an unrelated host measures Share's original slot.
  await page.goto(baseline)
  check(await page.locator('.relay-x-button').count() === 0, 'Unexpected injection outside X')
  const before = {}
  for (const width of widths) {
    await resize(width)
    before[width] = await geometry()
  }
  await page.goto(feed)
  await plane.waitFor()
  const shifts = []
  for (const width of widths) {
    await resize(width)
    await unique('resize to '+width)
    const after = await geometry()
    check(after.length === 2, 'Timeline and detail rows required')
    for (const [i, {native,button,row}] of after.entries()) {
      const old = before[width][i]
      const sharing = native.at(-1)
      const context = width + 'px, row ' + i
      check(native.map(n=>n.name).join() === order.join(), 'Native order changed at ' + context)
      check(Math.abs(row.height-old.row.height) < 1, 'Row height changed at ' + context)
      check(native.every((n,j) => n.left <= old.native[j].left+1 && (!j || native[j-1].right <= n.left+1)),
        'Native actions overlap or moved right at ' + context)
      check(button.width >= 24 && button.height >= 24 && button.right <= row.right+1, 'Bad hit area at ' + context)
      check(sharing.right <= button.left && button.left-sharing.right <= 8, 'Incorrect spacing after Share at ' + context)
      check(Math.abs(button.x-old.native.at(-1).x) <= 2, 'Missed original Share slot at ' + context)
      check(Math.abs(button.y-sharing.y) <= 1, 'Incorrect vertical alignment at ' + context)
      shifts.push(Math.round(old.native.at(-1).x-sharing.x))
    }
    await plane.hover()
    await tip.waitFor()
    check(await tip.innerText() === 'Add to pipeline', 'Wrong tooltip')
    check(await tip.evaluate(el => {
      const r=el.getBoundingClientRect()
      return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && parseFloat(getComputedStyle(el).fontSize)>=13
    }), 'Tooltip clipped or too small')
    if (width !== 390) await page.screenshot({path:output+'feed-'+width+'.png'})
    await page.mouse.move(0,0)
  }

  await resize(widths[0])
  for (const action of order) {
    const control = article.locator('[data-action="'+action+'"]')
    await control.click()
    check(await control.getAttribute('data-clicks') === '1', 'Native action changed: '+action)
  }
  await page.mouse.move(0,0)
  await share.focus()
  await page.keyboard.press('Tab')
  check(await plane.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle !== 'none'),
    'Share must tab to Relay with a visible focus ring')
  await tip.waitFor()
  await page.keyboard.press('Escape')
  await tip.waitFor({state:'hidden'})

  await page.locator('#append').click()
  await page.locator('#recycle').click()
  check(await page.locator('article').count() === 3, 'Missing appended post')
  await unique('append and recycle')
  const row = article.locator('.actions')
  await row.evaluate(el => el.replaceWith(el.cloneNode(true)))
  await unique('row replacement')
  await plane.hover()
  await tip.waitFor()
  await row.evaluate(el => el.remove())
  await tip.waitFor({state:'hidden'})
  check(await article.locator('.relay-x-button').count() === 0, 'Detached row left a button')
  await article.evaluate(el => window.actions(el,false))
  await plane.waitFor()
  await row.evaluate(el => el.removeAttribute('role'))
  await unique('late role-free row')
  await plane.evaluate(el => el.after(el.cloneNode(true)))
  await unique('cloned successor')
  await plane.evaluate(el => el.before(el.cloneNode(true)))
  await unique('cloned predecessor')
  check(errors.length === 0, 'Uncaught page exception')
  return {widths,shareShiftPixels:shifts,placement:'pass'}
}
