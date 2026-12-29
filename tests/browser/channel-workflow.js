// Run against a fresh --offline workspace at 3932 with the built portal.
// No browser mocks. The server uses in-memory data and a local Discord fixture.
async page => {
  const base='http://127.0.0.1:3932'
  const check=(ok,message)=>{ if (!ok) throw Error(message) }
  const dialog=page.getByRole('dialog')
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
  const visit=name=>page.getByRole('link',{name,exact:true}).click()
  const submit=async name=>{
    await button(name,dialog).click()
    await dialog.waitFor({state:'hidden'})
  }
  const state=()=>page.evaluate(async()=>await (await fetch('/api/state',{credentials:'omit',cache:'no-store'})).json())
  const channel=(data,target)=>data.bots.find(b=>b.platform==='discord' && b.target===target)
  const permitted=new Set(), writes=[], errors=[], archive=[]
  page.setDefaultTimeout(5500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const req=route.request(), {origin,pathname}=new URL(req.url())
    const action=req.method()+' '+pathname
    if (origin!==base || req.headers().authorization || req.headers().cookie ||
        (req.method()!=='GET' && !permitted.has(action))) {
      errors.push(action)
      return route.abort()
    }
    if (req.method()!=='GET') writes.push(action)
    if (pathname==='/api/history') archive.push(new URL(req.url()).searchParams.get('botId'))
    return route.continue()
  })
  const initial=await (await page.goto(base+'/api/state')).json()
  const main=channel(initial,'101'), regular=channel(initial,'102')
  check(initial.offline && !initial.demo && !initial.deliveryEnabled && initial.user?.admin &&
    main && regular && main.id===initial.mainBotId && initial.bots.length===2 && initial.posts.length===3 &&
    initial.captureDefaults===null && initial.bots.every(b=>b.dailyLimit===null),'Use a clean offline fixture')
  for (const action of ['POST /api/bots/'+main.id+'/discover','POST /api/bots/'+main.id+'/add',
    'PATCH /api/settings/default-destinations','PATCH /api/settings/channel-limits','POST /api/posts']) {
    permitted.add(action)
  }
  await page.goto(base+'/#settings')
  await button('Find channels for general').click()
  const extra=[/design/i,/announcements/i,/engineering/i,/events/i]
  for (const name of extra) await dialog.getByRole('checkbox',{name}).check()
  await button('Add 4 channels',dialog).click()
  await dialog.waitFor({state:'hidden'})
  const savedSearch=page.getByRole('searchbox',{name:'Search saved destinations'})
  await savedSearch.fill('#DeSiGn')
  check(await button('Upcoming deliveries for design').isVisible() &&
    !await button('Upcoming deliveries for bot-posts').count(),'Saved search did not filter channels')
  await button('Disconnect design from Relay Studio').click()
  await dialog.getByText(/Other destinations will stay connected/).waitFor()
  await button('Cancel',dialog).click()
  await savedSearch.fill('')
  await button('Edit access for Taylor').click()
  const permissions=dialog.getByRole('searchbox',{name:'Search access destinations'})
  await permissions.fill('design')
  await dialog.getByText(/1 selected outside this search/).waitFor()
  check(!await dialog.getByRole('checkbox',{name:/design/i}).isChecked(),'Search granted access')
  await permissions.fill('102')
  check(await dialog.getByRole('checkbox',{name:/bot-posts/}).isChecked(),'Search lost an existing grant')
  await button('Cancel',dialog).click()
  await button('Default destinations').click()
  await dialog.getByRole('radio',{name:/^Only channels I choose/}).check()
  const defaults=dialog.getByRole('searchbox',{name:'Search default destinations'})
  await button('Clear all',dialog).click()
  check(await button('Save my defaults',dialog).isDisabled(),'Clearing every channel bypassed the hold acknowledgement')
  await defaults.fill('bot-posts')
  await button('Select shown',dialog).click()
  await defaults.fill('design')
  await dialog.getByText(/1 selected outside this search/).waitFor()
  await button('Select shown',dialog).click()
  await button('Clear shown',dialog).click()
  await defaults.fill('')
  check(await dialog.getByRole('checkbox',{name:/bot-posts/i}).isChecked(),'Missed regular channel')
  await dialog.getByText('Channels · 1 of 5 selected',{exact:true}).waitFor()
  await dialog.getByText('4 channels will start unselected.',{exact:true}).click()
  await dialog.getByRole('listitem').filter({hasText:'Discord · design'}).waitFor()
  await submit('Save my defaults')

  await button('Channel limits').click()
  const summit=dialog.getByRole('group',{name:/Summit Community/})
  await summit.getByRole('heading',{name:'Summit Community'}).waitFor()
  check(await summit.getByRole('spinbutton').count()===6,'A Discord channel was missing from its server')
  // Leave several hours before the end of today, regardless of when the test runs.
  const zone=new Date().getUTCHours()>=20 ? 'Asia/Tokyo' : 'UTC'
  await dialog.getByRole('combobox',{name:/Time zone/}).selectOption(zone)
  const filter=dialog.getByRole('searchbox',{name:'Search connected destinations'})
  const mainLimit=dialog.getByRole('spinbutton',{name:/Discord · general/})
  await filter.fill('summit community')
  check(await summit.getByRole('spinbutton').count()===6,'Server name did not find all six channels')
  await filter.fill('101')
  check(await dialog.getByRole('spinbutton').count()===1,'Searching by channel ID did not narrow down the inputs')
  await filter.press('Enter')
  await mainLimit.fill('1')
  await filter.fill('BOT-POSTS')
  check(await dialog.getByRole('spinbutton').count()===2 && await mainLimit.inputValue()==='1',
    'Searching hid an edited limit')
  await dialog.getByRole('spinbutton',{name:/Discord · bot-posts/}).fill('20')
  await submit('Save limits')
  await page.reload()
  await button('Channel limits').waitFor()
  await page.getByText('Discord · general · No limit → 1 per day',{exact:true}).waitFor()
  await page.getByText('Discord · bot-posts · No limit → 20 per day',{exact:true}).waitFor()
  const saved=await state()
  check(saved.bots.length===6 && saved.limitTimeZone===zone && channel(saved,'101').dailyLimit===1 &&
    channel(saved,'102').dailyLimit===20 && channel(saved,'104').dailyLimit===null &&
    saved.captureDefaults.join()===regular.id,'Saved settings changed across reload')
  const routes=p=>p.deliveries.map(d=>d.botId).sort().join()
  for (const p of initial.posts) check(routes(saved.posts.find(row=>row.id===p.id))===routes(p),'Retargeted an older post')

  await visit('Pipeline')
  for (const marked of [false,true]) {
    await button('Add post').click()
    const pressed=async name=>await button('Discord · '+name,dialog).getAttribute('aria-pressed')==='true'
    check(await pressed('bot-posts') && !await pressed('design'),'Custom selection did not survive discovery')
    await dialog.getByLabel('Links',{exact:true}).fill('https://example.invalid/'+(marked?'highlight':'regular'))
    await dialog.getByLabel(/Preview note/).fill(marked?'Selected story':'Regular update')
    if (marked) {
      await dialog.getByRole('checkbox',{name:'Highlight',exact:true}).check()
      await dialog.getByRole('status').filter({hasText:'0 of 1 sent today · 1 already planned today'}).waitFor()
    }
    await submit('Add post')
  }
  await page.reload()
  await button('Review highlights').click()
  const result=await state()
  const ordinary=result.posts.find(p=>p.text==='Regular update')
  const highlight=result.posts.find(p=>p.text==='Selected story')
  check(ordinary && highlight && !ordinary.highlighted && highlight.highlighted &&
    routes(ordinary)===regular.id && routes(highlight)===[regular.id,main.id].sort().join(),'Incorrect destinations')
  const plan=result.channelPlan, copies=plan.entries.filter(e=>e.botId===main.id)
  check(copies.length===2 && copies.filter(e=>e.day===plan.today).length===1 &&
    copies.some(e=>e.postId===highlight.id && e.day>plan.today && e.delayed) &&
    plan.entries.some(e=>e.postId===highlight.id && e.botId===regular.id && e.day===plan.today),
  'Main overflow should leave the regular copy available today')
  const review=page.locator('#highlight-plan-posts')
  await review.getByText('Selected story',{exact:true}).waitFor()
  check(!await review.getByText('Regular update',{exact:true}).count(),'Ordinary copy appeared in the main forecast')
  await button('Channel limits',review).click()
  await mainLimit.waitFor()
  check(await mainLimit.evaluate(el=>el===document.activeElement),'The highlight review did not focus the main limit')
  await mainLimit.fill('3')
  await dialog.getByText('3 more today with this limit.',{exact:true}).waitFor()
  await button('Cancel',dialog).click()
  await button('Filter pending main copies',review).click()
  const destination=page.getByRole('combobox',{name:'Filter by destination'})
  const status=page.getByRole('combobox',{name:'Filter by highlight'})
  check(await destination.inputValue()===main.id && await status.inputValue()==='main',
    'Highlight review opened the wrong filters')
  check(!await page.getByRole('article').filter({hasText:'Regular update'}).count(),'Ordinary post in main copies')
  await button('Clear filters').click()
  await page.setViewportSize({width:360,height:780})
  await visit('Settings')
  await button('Upcoming deliveries for general').click()
  await dialog.getByText('Selected story',{exact:true}).waitFor()
  check(!await dialog.getByText('Regular update',{exact:true}).count() &&
    await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),'Unexpected channel review on mobile')
  await button('Show in Pipeline',dialog).click()
  await destination.waitFor()
  check(await destination.inputValue()===main.id && !page.url().includes(main.id),'Wrong pipeline destination')
  await visit('Settings')
  await button('Upcoming deliveries for bot-posts').click()
  const loaded=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/history')
  await button('View History',dialog).click()
  await loaded
  check(await page.getByRole('combobox',{name:'History destination'}).inputValue()===regular.id &&
    !page.url().includes(regular.id) && archive.length>0 && archive.every(id=>id===regular.id),'History initially requested the whole workspace')
  await visit('Pipeline')
  await destination.waitFor()
  check(!await destination.inputValue() && !await status.inputValue(),'A previous channel review changed another visit')
  await visit('Settings')
  await button('Upcoming deliveries for design').click()
  await dialog.getByText('Nothing scheduled',{exact:true}).waitFor()
  await button('Set daily limit',dialog).click()
  const design=dialog.getByRole('spinbutton',{name:/Discord · design/})
  await design.waitFor()
  check(await design.evaluate(el=>el===document.activeElement) && await mainLimit.inputValue()==='1',
    'The channel shortcut lost focus or Cancel saved a change')
  await filter.fill('missing')
  await dialog.getByText('0 of 6 match.',{exact:true}).waitFor()
  await filter.fill('Relay Studio')
  check(await dialog.getByRole('spinbutton').count()===6 && await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),
    'Bot name search or mobile layout failed')
  await button('Cancel',dialog).click()
  check(writes.length===6 && !errors.length && result.bots.every(b=>b.sentToday===0),'Unexpected requests or receipts '+[...writes,...errors].join(', '))

  // A second capture while the owner is reviewing a new main channel must
  // not let them confirm a stale list or remove a highlight's other routes.
  await button('Main destination').click()
  await dialog.getByRole('searchbox',{name:'Search main destinations'}).fill('bot-posts')
  await dialog.getByText(/The selected channel stays visible/).waitFor()
  check(await dialog.getByRole('radio',{name:/general/}).isChecked(),'A filtered main list lost the current selection')
  await dialog.getByRole('radio',{name:/bot-posts/}).check()
  await dialog.getByText('Review affected posts (3)',{exact:true}).click()
  check(await dialog.getByText('Moves to On hold',{exact:true}).count()===2 &&
    await dialog.getByText('Stays on hold',{exact:true}).count()===1,'Wrong initial impact')
  const added=await page.evaluate(async()=> (await fetch('/api/posts',{method:'POST',credentials:'omit',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'https://example.invalid/another',hold:true})})).status)
  check(added===200,'Second capture failed')
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await button('Review updated posts',dialog).waitFor()
  check(await button('Save main destination',dialog).isDisabled() && (await state()).mainBotId===main.id,
    'Unexpected stale confirmation')
  await button('Review updated posts',dialog).click()
  await dialog.getByText('Review affected posts (4)',{exact:true}).click()
  await dialog.getByText('https://example.invalid/another',{exact:true}).waitFor()
  check(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),'Mobile impact list overflow')
  permitted.add('PATCH /api/settings/highlights')
  await submit('Save main destination')
  await page.getByText('Discord · general → Discord · bot-posts',{exact:true}).waitFor()
  const changed=await state()
  check(changed.mainBotId===regular.id && changed.posts.find(p=>p.id===ordinary.id).state==='held' &&
    routes(changed.posts.find(p=>p.id===highlight.id))===routes(highlight) && changed.captureDefaults.length===0,
    'Confirmed main change differed from the review')
  check(writes.length===8 && !errors.length && changed.bots.every(b=>b.sentToday===0),'Unexpected final requests or receipts')
  return 'Discovery, personal defaults, two caps, main and regular forecasts, review shortcuts, stale impact, mobile confirmation and exact post changes passed.'
}
