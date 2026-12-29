// Use Playwright CLI run-code --filename tests/browser/channel-limits.js against
// a local dist/. Intercept every request, including all simulated mutations.
async page => {
  const base = 'https://limits.invalid'
  const general = {id:'a',platform:'discord',name:'Studio',group:'General',target:'101',guildId:'900',guildName:'Summit',revision:3,dailyLimit:null,sentToday:2}
  const news = {id:'b',platform:'discord',name:'Studio',group:'News',target:'102',guildId:'900',guildName:'Summit',revision:0,dailyLimit:3,sentToday:3}
  const chat = {id:'c',platform:'telegram',name:'Courier',group:'Release announcements and updates',target:'-100123',revision:1,dailyLimit:null,sentToday:0}
  const state = {user:{id:'owner',admin:true,username:'Owner'},buffer:5,daily:null,users:[],posts:[],
    bots:[general,chat,news],mainBotId:'a',canHighlight:true,deliveryEnabled:false,limitTimeZone:'Europe/Paris'}
  const dialog = page.getByRole('dialog')
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
  const field = name=>dialog.getByRole('spinbutton',{name:'Daily limit for '+name,exact:true})
  const mainField = field('Discord · General · Studio')
  const newsField = field('Discord · News · Studio')
  const save = button('Save limits',dialog)
  const row = name=>page.getByRole('listitem').filter({hasText:name})
  const check = (value,description)=>{ if (!value) throw Error(description) }
  const refresh = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const changes=[]
  let conflict=false
  // Compare the full payload without depending on key or destination order.
  function checkPayload({method,path,body},timeZone,previousTimeZone,expected) {
    check(method==='PATCH' && path==='/api/settings/channel-limits','Wrong request')
    check(Object.keys(body).sort().join()==='limits,previousTimeZone,timeZone' && body.timeZone===timeZone &&
      body.previousTimeZone===previousTimeZone,'Wrong time zone snapshot')
    check(body.limits.every(l=>Object.keys(l).sort().join()==='id,limit,previousLimit,revision'),'Wrong limit fields')
    const rows=body.limits.map(l=>[l.id,l.revision,l.limit,l.previousLimit]).sort((a,b)=>a[0]<b[0] ? -1 : 1)
    check(JSON.stringify(rows)===JSON.stringify(expected),'Wrong limits: '+JSON.stringify(rows))
  }
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req=route.request()
    const {origin,pathname:path}=new URL(req.url())
    if (origin!==base) return route.abort()
    if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state') return route.fulfill({json:state})
    if (path!=='/api/settings/channel-limits') return route.abort()
    const body=req.postDataJSON()
    changes.push({method:req.method(),path,body})
    if (conflict) {
      general.revision++
      return route.fulfill({status:409,json:{error:'Limits changed elsewhere.'}})
    }
    for (const {id,limit} of body.limits) state.bots.find(bot=>bot.id===id).dailyLimit=limit
    state.limitTimeZone=body.timeZone
    return route.fulfill({json:{}})
  })

  await page.goto(base+'/#settings')
  await page.getByText('1 of 3 destinations have a daily limit.').waitFor()
  await button('Channel limits').click()
  await dialog.getByRole('heading',{name:'Channel limits'}).waitFor()
  const groups=dialog.locator('.limit-group')
  check((await groups.locator('h3').allTextContents()).join('|')==='Summit|Telegram','Discord and Telegram are interleaved')
  check((await groups.first().locator('label').allTextContents()).join('|')==='General|News' &&
    (await groups.last().locator('label').allTextContents()).join()==='Release announcements and updates',
    'Channels did not stay with their server')
  check(await mainField.inputValue()==='' && await mainField.getAttribute('placeholder')==='No limit' &&
    await newsField.inputValue()==='3','Wrong initial limits')
  check(await dialog.getByText('Main destination · Highlights only').count()===1 &&
    await dialog.getByRole('listitem').filter({hasText:'General'}).getByText('Main destination · Highlights only').count()===1,'Main channel is not labeled')
  await dialog.getByText('2 sent today',{exact:true}).waitFor()
  await dialog.getByText('3 / 3 today',{exact:true}).waitFor()
  check(await save.isDisabled(),'Unchanged limits could be saved')
  for (const value of ['0','1441','1.5']) {
    await mainField.fill(value)
    check(!await mainField.evaluate(el=>el.validity.valid),'Accepted '+value)
    await save.click()
  }
  check(await dialog.isVisible() && !changes.length,'Submitted an invalid limit')
  await mainField.fill('12')
  await newsField.fill('')
  general.sentToday=4
  await refresh()
  await dialog.getByText('4 sent today',{exact:true}).waitFor()
  check(await mainField.inputValue()==='12' && await newsField.inputValue()==='' && await save.isEnabled(),'Count refresh lost the edits')
  await dialog.getByRole('combobox',{name:'Time zone'}).selectOption('UTC')
  await save.click()
  await dialog.waitFor({state:'hidden'})
  check(changes.length===1,'Expected one save')
  checkPayload(changes[0],'UTC','Europe/Paris',[['a',3,12,null],['b',0,null,3],['c',1,null,null]])
  await row('General').getByText('4 / 12 today',{exact:true}).waitFor()
  check(!await row('News').getByText(/today|a day/).count(),'Unlimited destination still shows a limit')

  await page.setViewportSize({width:360,height:780})
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile settings overflow')
  await button('Channel limits').click()
  check(await dialog.evaluate(el=>[el,el.querySelector('.limit-list')].every(item=>item.scrollWidth===item.clientWidth)),'Mobile dialog overflow')
  await newsField.fill('7')
  news.dailyLimit=9
  await refresh()
  await dialog.getByText(/Reopen this window/).waitFor()
  check(await save.isDisabled() && await newsField.isDisabled() && changes.length===1,'Stale limits could be submitted')
  await button('Cancel',dialog).click()

  // A daily schedule controls the time zone. The server can still reject a race.
  state.daily={start:'09:00',end:'21:00',timeZone:'UTC'}
  await refresh()
  await page.getByText(/9:00 AM – 9:00 PM · UTC/).waitFor()
  await button('Channel limits').click()
  check(await newsField.inputValue()==='9','Reopening kept a stale limit')
  check(!await dialog.getByRole('combobox').count() && await dialog.getByText(/automatic schedule’s time zone, UTC/).count()===1,'Daily time zone is editable')
  await mainField.fill('1440')
  conflict=true
  await save.click()
  await dialog.getByText('Limits changed elsewhere.').waitFor()
  await dialog.getByText(/Reopen this window/).waitFor()
  check(await save.isDisabled() && changes.length===2,'Rejected limits could be resubmitted')
  checkPayload(changes[1],'UTC','UTC',[['a',3,1440,12],['b',0,9,9],['c',1,null,null]])

  // Losing owner access closes the open dialog and hides the setting.
  state.user.admin=false
  state.mainBotId=null
  delete state.limitTimeZone
  state.bots=[{id:'b',platform:'discord',name:'Studio',group:'News',target:'102',revision:0}]
  await refresh()
  await dialog.waitFor({state:'hidden'})
  await page.reload()
  await page.getByRole('heading',{name:'Destinations'}).waitFor()
  check(!await button('Channel limits').count() && !await page.locator('.limit-usage').count(),'Member can see channel limits')
  return 'Channel limit labels, edits, payload, counts, stale and rejected saves, daily zone, mobile layout and member access passed.'
}
