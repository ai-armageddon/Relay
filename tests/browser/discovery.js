// Run with Playwright CLI run-code --filename tests/browser/discovery.js
// against a local dist/ in a fresh session. No provider requests leave the page.
async page => {
  const base = 'https://discovery.invalid'
  const discord = {id:'a1',accountId:'a',platform:'discord',name:'Studio',target:'101',group:'general',revision:1,accountRevision:4}
  const telegram = {id:'b1',accountId:'b',platform:'telegram',name:'Newsbot',target:'-202',group:'Club',revision:2,accountRevision:6}
  const channels = [{id:'101',name:'general'},{id:'1234567890123456789',name:'design',category:'Studio'},{id:'103',name:'updates'}]
  const topics = [{threadId:41,name:'Events'},{threadId:42,name:'Archive',closed:true},{threadId:43,name:'Launches'},{threadId:44,name:'Projects'}]
  const state = {user:{id:'owner',username:'Owner',admin:true},buffer:5,users:[],posts:[],
    bots:[discord,telegram,{...telegram,id:'b2',threadId:41,group:'Club · Events · Topic 41'}]}
  const calls = []
  const newChannel = {...discord,id:'c1',accountId:'c',name:'Publisher',target:'505',group:'studio'}
  const newForum = {...telegram,id:'d1',accountId:'d',name:'Community',target:'-606',group:'Arts'}
  let retry = true
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  const dialog = page.getByRole('dialog')
  const button = (name,scope=dialog)=>scope.getByRole('button',{name})
  const choice = name=>dialog.getByRole('checkbox',{name})
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req = route.request(), {origin,pathname} = new URL(req.url())
    if (origin!==base) return route.abort()
    if (req.method()==='GET') {
      if (pathname==='/api/state') return route.fulfill({json:state})
      if (pathname==='/' || pathname.startsWith('/assets/') || pathname==='/relay.svg') {
        return route.fulfill({path:'dist'+(pathname==='/' ? '/index.html' : pathname)})
      }
      return route.abort()
    }
    const body = req.postDataJSON()
    calls.push({pathname,body,method:req.method()})
    if (pathname==='/api/bots/check' || pathname==='/api/bots') {
      const routeInfo = body.platform==='discord' ? newChannel : newForum
      if (body.target!==routeInfo.target || body.token!=='synthetic') return route.abort()
      if (pathname.endsWith('/check')) {
        return route.fulfill({json:{target:routeInfo.target,group:routeInfo.group,forum:routeInfo===newForum}})
      }
      state.bots.push(routeInfo)
      return route.fulfill({json:{botId:routeInfo.id}})
    }
    if (pathname==='/api/bots/c1/discover') {
      if (retry) {
        retry = false
        return route.fulfill({status:400,json:{error:'Fixture lookup failed'}})
      }
      return route.fulfill({json:{scanId:'retry',guildId:'400',channels:[{id:'505',name:'studio'}]}})
    }
    if (pathname==='/api/bots/a1/discover') return route.fulfill({json:{scanId:'channels',guildId:'900',channels}})
    if (pathname==='/api/bots/b1/discover') return route.fulfill({json:{scanId:'topics',title:'Club',topics,limited:true}})
    const source = [discord,telegram].find(b=>pathname==='/api/bots/'+b.id+'/add')
    if (!source) return route.abort()
    state.bots.filter(b=>b.accountId===source.accountId).forEach(b=>b.accountRevision++)
    const added = body.ids.map(id=>source===discord
      ? {...source,id:'a'+id,target:id,group:channels.find(c=>c.id===id).name}
      : {...source,id:'b'+id,threadId:Number(id),group:'Club · Topic '+id})
    state.bots.push(...added)
    return route.fulfill({json:{botIds:added.map(b=>b.id)}})
  })

  await page.goto(base+'/#settings')
  await button(/Find channels/,page).click()
  check(await choice(/general/).isDisabled(),'Already connected channel was selectable')
  await choice(/design/).check()
  const search = dialog.getByRole('searchbox')
  await search.fill('updates')
  check(!await choice(/design/).count(),'Search did not filter the channel list')
  await choice(/updates/).check()
  check(calls.length===1,'Selecting channels sent a mutation')
  await button('Add 2 channels').click()
  await dialog.waitFor({state:'hidden'})
  check(calls[0].body.revision===1 && calls[0].body.accountRevision===4,'Wrong Discord snapshot')
  check(calls[1].pathname==='/api/bots/a1/add' && calls[1].body.scanId==='channels' &&
    calls[1].body.ids.slice().sort().join() === '103,1234567890123456789','Lost selection or channel precision')

  await page.setViewportSize({width:360,height:780})
  const openTopics = button(/Find topics/,page).first()
  await openTopics.click()
  const scan = button('Scan topics')
  check(await scan.isDisabled() && calls.length===2,'Telegram polled before consent')
  await button('Done').click()
  await openTopics.click()
  await choice(/No other app reads/).check()
  await scan.click()
  check(await choice(/Events/).isDisabled() && await choice(/Archive/).isDisabled(),'Connected or closed topic was selectable')
  await dialog.getByText(/100/).first().waitFor()
  check(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth),'Mobile dialog overflow')
  await choice(/Launches/).check()
  await choice(/Projects/).check()
  check(calls.length===3 && calls[2].body.dedicated===true && calls[2].body.revision===2 &&
    calls[2].body.accountRevision===6,'Wrong Telegram consent or snapshot')
  await button('Add 2 topics').click()
  await dialog.waitFor({state:'hidden'})
  check(calls.length===4 && calls[3].pathname==='/api/bots/b1/add' && calls[3].body.scanId==='topics' &&
    calls[3].body.ids.slice().sort().join()==='43,44','Wrong topic request')
  await openTopics.click()
  await button('Enter manually').click()
  await dialog.getByLabel('Topic ID (optional)',{exact:true}).waitFor()
  check(await dialog.getByLabel('Group or channel',{exact:true}).inputValue()===telegram.target,'Manual entry lost the chat ID')
  check(!await dialog.locator('.bot-secret').count() && calls.length===4,'Manual fallback requested a credential or read updates')
  check(calls.every(c=>c.method==='POST' && !('token' in c.body)),'Unexpected request or credential')
  check(calls.filter(c=>c.pathname.endsWith('/add')).every(c=>c.body.ids.every(id=>typeof id==='string')),'IDs must be strings')
  await button('Cancel').click()
  // The initial route is already saved if discovery fails or the owner opts out.
  for (const source of [newChannel,newForum]) {
    await button('Connect bot',page).click()
    if (source===newForum) await button('Telegram').click()
    await dialog.getByLabel('Bot token',{exact:true}).fill('synthetic')
    await dialog.getByLabel(source===newForum ? 'Group or channel' : 'Channel ID or link',{exact:true}).fill(source.target)
    await button('Check destination').click()
    await button('Connect bot').click()
    if (source===newChannel) {
      await dialog.getByText('Fixture lookup failed').waitFor()
      await button('Scan channels').click()
      await choice(/studio/).waitFor()
      check(await choice(/studio/).isDisabled(),'Initial channel should stay connected after retry')
    } else {
      await button('Scan topics').waitFor()
      check(await button('Scan topics').isDisabled() && calls.at(-1).pathname==='/api/bots','Unexpected automatic Telegram poll')
    }
    await button('Done').click()
    await page.getByText(source.group,{exact:true}).first().waitFor()
  }
  check(calls.every(c=>!c.pathname.endsWith('/discover') || !('token' in c.body)),'Lookup included credentials')
  state.user.admin=false
  await page.reload()
  await page.getByRole('heading',{name:'Destinations'}).waitFor()
  check(!await button(/Find channels|Find topics/,page).count(),'Member can discover destinations')
  return 'Connection, retry, filtering, multi-select, Telegram consent, partial results, disabled choices and manual entry passed.'
}
