// Use Playwright CLI run-code --filename tests/browser/default-destinations.js against
// a local dist/. Intercept every request, including all simulated mutations.
async page => {
  const base = 'https://defaults.invalid'
  const general = {id:'a',platform:'discord',name:'Studio',group:'General',target:'101',revision:3}
  const news = {id:'b',platform:'discord',name:'Studio',group:'News',target:'102',revision:2}
  const chat = {id:'c',platform:'telegram',name:'Courier',group:'Release announcements and updates',target:'-100123',revision:1}
  const pending = bot=>({...bot,botId:bot.id,status:'pending'})
  const post = {id:'abc',url:'https://example.org/existing',text:'Existing post',state:'queued',canManage:true,
    scheduledAt:Date.now()+3600_000,highlighted:false,deliveries:[pending(news),pending(chat)]}
  const state = {user:{id:'owner',admin:true,username:'Owner'},buffer:5,users:[],posts:[post],
    bots:[general,news,chat],mainBotId:'a',canHighlight:true,deliveryEnabled:false,
    captureDefaults:null,defaultRevisions:{b:2,c:1}}
  const dialog = page.getByRole('dialog')
  const card = page.getByRole('article')
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
  const main = scope=>button('Discord · General · Main destination · Highlights only',scope)
  const newsTarget = scope=>button('Discord · News',scope)
  const chatTarget = scope=>button('Telegram · Release announcements and updates',scope)
  const all = dialog.getByRole('radio',{name:/^All regular channels/})
  const custom = dialog.getByRole('radio',{name:/^Only channels I choose/})
  const newsBox = dialog.getByRole('checkbox',{name:/News/})
  const chatBox = dialog.getByRole('checkbox',{name:/Release announcements/})
  const acknowledge = dialog.getByRole('checkbox',{name:/^Start my new posts on hold/})
  const highlight = dialog.getByRole('checkbox',{name:'Highlight',exact:true})
  const hold = dialog.getByRole('checkbox',{name:'Keep on hold',exact:true})
  const save = button('Save my defaults',dialog)
  const staleNotice = dialog.getByText(/Reopen it to review the latest settings/)
  const check = (value,description)=>{ if (!value) throw Error(description) }
  const refresh = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const changes=[], unexpected=[]
  let conflict=false
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req=route.request()
    const {origin,pathname:path}=new URL(req.url())
    const method=req.method()
    if (origin===base && method==='GET') {
      if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
        return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
      }
      if (path==='/api/state') return route.fulfill({json:state})
    }
    const saving=method==='PATCH' && path==='/api/settings/default-destinations'
    const adding=method==='POST' && path==='/api/posts'
    if (origin!==base || (!saving && !adding)) {
      unexpected.push(method+' '+req.url())
      return route.abort()
    }
    const body=req.postDataJSON()
    changes.push({path,body})
    if (saving && conflict) {
      conflict=false
      state.captureDefaults=['b','c']
      return route.fulfill({status:409,json:{error:'Defaults changed elsewhere.'}})
    }
    if (saving) state.captureDefaults=body.targets
    return route.fulfill({json:{}})
  })

  const same = (a,b)=>JSON.stringify(a)===JSON.stringify(b)
  const sorted = ids=>ids && [...ids].sort()
  // Compare full payloads without depending on key or destination order.
  function checkDefaults(count,targets,previous,revisions) {
    check(changes.length===count,'Expected '+count+' requests, got '+changes.length)
    const {path,body}=changes.at(-1)
    check(path==='/api/settings/default-destinations' && same(Object.keys(body).sort(),['previous','revisions','targets']) &&
      same(sorted(body.targets),targets) && same(sorted(body.previous),previous) &&
      same(Object.entries(body.revisions).sort(),Object.entries(revisions)),'Wrong defaults payload: '+JSON.stringify(body))
  }
  function checkPost(count,targets,held,highlighted) {
    check(changes.length===count,'Expected '+count+' requests, got '+changes.length)
    const {path,body}=changes.at(-1)
    check(path==='/api/posts' && same(sorted(body.targets),targets) && body.hold===held,'Wrong post payload: '+JSON.stringify(body))
    check(highlighted ? body.highlighted===true && body.mainBotId==='a' && body.mainRevision===3 : !('highlighted' in body),
      'Wrong highlight payload: '+JSON.stringify(body))
  }
  async function checkTargets(scope,expected,label) {
    const pressed=[]
    for (const target of [main(scope),newsTarget(scope),chatTarget(scope)]) {
      pressed.push(await target.getAttribute('aria-pressed')==='true')
    }
    check(same(pressed,expected),label+': '+JSON.stringify(pressed))
  }
  async function openDefaults() {
    await button('Default destinations').click()
    await dialog.getByRole('heading',{name:'Your default destinations'}).waitFor()
  }
  async function openAdd() {
    await button('Add post').click()
    await dialog.getByRole('heading',{name:'Add post'}).waitFor()
  }
  async function submitPost(link) {
    await dialog.getByLabel('Links',{exact:true}).fill(link)
    await button('Add post',dialog).click()
    await dialog.waitFor({state:'hidden'})
  }
  const visit = name=>page.getByRole('link',{name,exact:true}).click()
  const fits = ()=>dialog.evaluate(el=>[el,...el.querySelectorAll('.access-options')].every(item=>item.scrollWidth<=item.clientWidth))

  // Without a saved preference, every channel except main starts selected.
  await page.goto(base+'/')
  await openAdd()
  await checkTargets(dialog,[false,true,true],'Wrong initial selection')
  check(await main(dialog).isDisabled() && !await hold.isChecked(),'Ordinary post exposed main delivery or started on hold')
  await button('Cancel',dialog).click()

  await visit('Settings')
  await page.getByText('All regular channels start selected on your new posts.').waitFor()
  await openDefaults()
  check(await all.isChecked() && !await dialog.getByRole('checkbox').count() && await save.isDisabled(),'Wrong unset defaults')
  await custom.check()
  await dialog.getByText('Channels · 2 of 2 selected',{exact:true}).waitFor()
  await dialog.getByText('The same channels stay selected. Channels added later won’t be.').waitFor()
  check(await dialog.getByRole('checkbox').count()===2 && await newsBox.isChecked() && await chatBox.isChecked() &&
    await dialog.getByText(/The main destination isn’t listed/).count()===1,'Main channel is offered as a default')
  await chatBox.uncheck()
  await dialog.getByText('Telegram · Release announcements and updates will start unselected.').waitFor()
  check(!changes.length,'Saved defaults before confirmation')
  await save.click()
  await dialog.waitFor({state:'hidden'})
  checkDefaults(1,['b'],null,{b:2,c:1})
  await page.getByText('1 of 2 channels start selected on your new posts.').waitFor()

  // A highlight adds or removes main only, including after a manual change.
  await visit('Pipeline')
  await checkTargets(card,[false,true,true],'Defaults changed an existing post')
  await openAdd()
  await checkTargets(dialog,[false,true,false],'New post ignored custom defaults')
  await highlight.check()
  await checkTargets(dialog,[true,true,false],'Highlight changed regular channels')
  await highlight.uncheck()
  await checkTargets(dialog,[false,true,false],'Removing the highlight changed regular channels')
  await chatTarget(dialog).click()
  await newsTarget(dialog).click()
  await highlight.check()
  await checkTargets(dialog,[true,false,true],'Highlight reset a manual selection')
  await submitPost('https://example.org/highlight')
  checkPost(2,['a','c'],false,true)
  await openAdd()
  check(!await highlight.isChecked(),'Highlight carried over to another post')
  await checkTargets(dialog,[false,true,false],'A manual selection replaced the defaults')
  await submitPost('https://example.org/ordinary')
  checkPost(3,['b'],false,false)

  // Empty defaults need an acknowledgement for that exact choice.
  await visit('Settings')
  await openDefaults()
  check(await custom.isChecked() && await newsBox.isChecked() && !await chatBox.isChecked(),'Reopening lost the saved defaults')
  check(!await acknowledge.count(),'Hold warning shown for a selected channel')
  await newsBox.uncheck()
  await acknowledge.waitFor()
  check(!await acknowledge.isChecked() && await save.isDisabled(),'Empty defaults did not require acknowledgement')
  await acknowledge.check()
  check(await save.isEnabled(),'Acknowledged empty defaults cannot be saved')
  await chatBox.check()
  await acknowledge.waitFor({state:'hidden'})
  await chatBox.uncheck()
  await acknowledge.waitFor()
  check(!await acknowledge.isChecked() && await save.isDisabled(),'Acknowledgement survived another choice')
  await acknowledge.check()
  await save.click()
  await dialog.waitFor({state:'hidden'})
  checkDefaults(4,[],['b'],{b:2,c:1})
  await page.getByText('No channels selected. Your new posts start on hold.').waitFor()
  await visit('Pipeline')
  await openAdd()
  await checkTargets(dialog,[false,false,false],'Blank defaults selected a channel')
  check(await hold.isChecked() && await hold.isDisabled(),'Blank defaults did not hold the post')
  await highlight.check()
  await checkTargets(dialog,[true,false,false],'Highlight with blank defaults selected regular channels')
  check(!await hold.isChecked() && await hold.isEnabled(),'Main delivery stayed on hold')
  await highlight.uncheck()
  await checkTargets(dialog,[false,false,false],'Removing the highlight left a channel selected')
  check(await hold.isChecked() && await hold.isDisabled(),'Removing the highlight released the post')
  await submitPost('https://example.org/held')
  checkPost(5,[],true,false)

  // Reload at mobile width. An unrelated refresh keeps edits; new defaults block them.
  await page.setViewportSize({width:360,height:780})
  await openAdd()
  check(await fits(),'Mobile add dialog overflow')
  await button('Cancel',dialog).click()
  await visit('Settings')
  await page.reload()
  await button('Default destinations').waitFor()
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile settings overflow')
  await openDefaults()
  await newsBox.check()
  check(await fits(),'Mobile defaults dialog overflow')
  state.buffer=10
  await refresh()
  await page.getByText('10 min buffer').waitFor()
  check(await newsBox.isChecked() && await save.isEnabled() && !await staleNotice.count(),'Unrelated refresh lost the edits')
  state.captureDefaults=['c']
  await refresh()
  await staleNotice.waitFor()
  check(await save.isDisabled() && await newsBox.isDisabled() && await all.isDisabled() && changes.length===5,'Stale defaults could be submitted')
  check(await fits(),'Mobile stale notice overflow')
  await button('Cancel',dialog).click()

  await openDefaults()
  check(!await newsBox.isChecked() && await chatBox.isChecked() && !await staleNotice.count(),'Reopening kept stale defaults')
  await chatBox.uncheck()
  await acknowledge.check()
  check(await fits(),'Mobile hold acknowledgement overflow')
  news.revision=3
  state.defaultRevisions={b:3,c:1}
  await refresh()
  await staleNotice.waitFor()
  check(!await acknowledge.count() && await save.isDisabled(),'A changed channel left the acknowledgement usable')
  await button('Cancel',dialog).click()

  // The server can still reject a race. Its refreshed state locks the window.
  await openDefaults()
  await newsBox.check()
  await chatBox.uncheck()
  conflict=true
  await save.click()
  await dialog.getByText('Defaults changed elsewhere.').waitFor()
  await staleNotice.waitFor()
  checkDefaults(6,['b'],['c'],{b:3,c:1})
  check(await save.isDisabled(),'Rejected defaults could be resubmitted')
  await button('Cancel',dialog).click()
  await page.getByText('2 of 2 channels start selected on your new posts.').waitFor()
  await openDefaults()
  await all.check()
  await dialog.getByText('The same channels stay selected. Channels added later will be too.').waitFor()
  await save.click()
  await dialog.waitFor({state:'hidden'})
  checkDefaults(7,null,['b','c'],{b:3,c:1})
  await page.getByText('All regular channels start selected on your new posts.').waitFor()

  // Members receive only basic labels, plus the main revision when they have access.
  const limited = ({id,platform,group})=>({id,platform,group})
  state.user={id:'member',admin:false,username:'Member'}
  state.bots=[{...limited(general),revision:3},limited(news),limited(chat)]
  state.captureDefaults=['c']
  await page.reload()
  await page.getByText('1 of 2 channels start selected on your new posts.').waitFor()
  const mainLabel=page.getByText('Main destination · Highlights only',{exact:true})
  check(await mainLabel.count()===1 && await page.locator('.setting-item').filter({hasText:'Discord · General'})
    .getByText('Main destination · Highlights only',{exact:true}).count()===1,'Main channel is not labeled for the member')
  check(await page.getByText('Discord · News',{exact:true}).count()===1 &&
    await page.getByText('Telegram · Release announcements and updates',{exact:true}).count()===1,'Wrong member channel labels')
  check(!await button('Main destination').count() && !await button('Channel limits').count(),'Member can see owner settings')
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile member settings overflow')
  await openDefaults()
  check(await dialog.getByRole('checkbox',{name:'Discord · News',exact:true}).count()===1 &&
    await dialog.getByRole('checkbox',{name:'Telegram · Release announcements and updates',exact:true}).isChecked() &&
    await dialog.getByRole('checkbox').count()===2,'Wrong member default choices')
  check(!await dialog.getByText(/undefined|null/).count() && await fits(),'Broken member dialog')

  // Losing every regular channel closes the open window.
  state.bots=[state.bots[0]]
  state.captureDefaults=[]
  state.defaultRevisions={}
  state.posts=[]
  await refresh()
  await dialog.waitFor({state:'hidden'})
  await page.getByText(/No regular channels assigned to you/).waitFor()
  check(await button('Default destinations').isDisabled(),'Member without regular channels can open defaults')
  check(changes.length===7 && !unexpected.length,'Unexpected requests: '+unexpected.join(', '))
  return 'Default selection, payloads, hold acknowledgement, highlight toggles, stale and rejected saves, member labels and mobile layout passed.'
}
