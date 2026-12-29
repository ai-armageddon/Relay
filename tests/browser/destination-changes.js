// Use Playwright CLI run-code --filename tests/browser/destination-changes.js against
// a local dist/. Intercept every request, including all simulated mutations.
async page => {
  const base = 'https://destination-changes.invalid'
  const general = {id:'a',platform:'discord',name:'Studio',group:'General',target:'101',revision:3}
  const news = {id:'b',platform:'discord',name:'Studio',group:'News',target:'102',revision:2}
  const chat = {id:'c',platform:'telegram',name:'Courier',group:'Updates',target:'-100123',revision:1}
  const rejection = 'A destination changed. Review the current channels before trying again.'
  const links = 'https://example.org/draft\nhttps://example.org/second'
  const attempts=[], saved=[], unexpected=[]
  let member=false, chosen=['b'], beforeWrite=null

  const dialog = page.getByRole('dialog')
  const card = page.getByRole('article')
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
  const review = button('Clear changed destinations and review',dialog)
  const submit = button('Add post',dialog)
  const linksField = dialog.getByLabel('Links',{exact:true})
  const note = dialog.locator('[name=text]')
  const hold = dialog.getByRole('checkbox',{name:'Keep on hold',exact:true})
  const check = (value,description)=>{ if (!value) throw Error(description) }
  // Ignore key order when comparing full payloads.
  const key = value=>JSON.stringify(value,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a < b ? -1 : 1)) : v)
  const same = (a,b)=>key(a)===key(b)

  const visible = ()=>member ? [news,chat] : [general,news,chat]
  const revisions = ids=>Object.fromEntries(visible().filter(b=>ids.includes(b.id)).map(b=>[b.id,b.revision]))
  const deliveries = ()=>visible().filter(b=>chosen.includes(b.id))
    .map(({id,platform,group,revision})=>({botId:id,platform,group,revision,status:'pending'}))
  const scheduledAt = Date.now()+3600_000
  const state = ()=>({
    user:member ? {id:'member',admin:false,username:'Member'} : {id:'owner',admin:true,username:'Owner'},
    buffer:5,users:[],mainBotId:null,canHighlight:!member,deliveryEnabled:false,captureDefaults:null,
    defaultRevisions:revisions(['a','b','c']),
    // Members get basic labels. Their revisions arrive only in defaultRevisions.
    bots:member ? visible().map(({id,platform,group})=>({id,platform,group})) : visible(),
    posts:[{id:'abc',url:'https://example.org/existing',text:'Existing post',state:'queued',canManage:!member,
      scheduledAt,highlighted:false,deliveries:deliveries()}],
  })
  // Keep the ID while the destination behind it moves.
  function move(bot,group) { bot.group=group; bot.revision++ }

  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req=route.request()
    const {origin,pathname:path}=new URL(req.url())
    const method=req.method()
    if (origin===base && method==='GET') {
      if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
        return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
      }
      if (path==='/api/state') return route.fulfill({json:state()})
    }
    const adding=method==='POST' && path==='/api/posts'
    const editing=method==='PATCH' && path==='/api/posts/abc'
    if (origin!==base || (!adding && !editing)) {
      unexpected.push(method+' '+req.url())
      return route.abort()
    }
    const body=req.postDataJSON()
    attempts.push({path,body})
    // Apply a queued move here so background polling can never win the race.
    beforeWrite?.()
    beforeWrite=null
    if (!same((adding ? body : body.review)?.targetRevisions,revisions(body.targets))) {
      return route.fulfill({status:409,json:{error:rejection}})
    }
    saved.push(body)
    if (editing) chosen=body.targets
    return route.fulfill({json:{}})
  })

  const refresh = ()=>Promise.all([
    page.waitForResponse(base+'/api/state'),
    page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange'))),
  ])
  async function checkChoices(scope,expected,label) {
    const actual=await scope.locator('.target[aria-pressed=true]').evaluateAll(all=>all.map(el=>el.getAttribute('aria-label')))
    check(same(actual,expected),label+': '+actual.join(', '))
  }
  async function checkDraft(label) {
    check(await linksField.inputValue()===links && await note.inputValue()==='Draft note' && await hold.isChecked(),label+' lost the draft')
  }
  function checkAttempt(count,accepted,path,expected) {
    check(attempts.length===count && saved.length===accepted,'Expected '+count+' requests and '+accepted+' saved, got '+
      attempts.length+' and '+saved.length)
    const attempt=attempts.at(-1)
    const body={...attempt.body,targets:[...attempt.body.targets].sort()}
    check(attempt.path===path && same(body,expected),'Wrong payload: '+JSON.stringify(attempt))
  }
  async function openAdd() {
    await button('Add post').click()
    await dialog.getByRole('heading',{name:'Add post'}).waitFor()
  }
  async function fillDraft() {
    await linksField.fill(links)
    await note.fill('Draft note')
    await hold.check()
  }
  const draft = (targets,targetRevisions)=>({url:'https://example.org/draft',links:['https://example.org/second'],
    text:'Draft note',hold:true,targets,targetRevisions})

  await page.goto(base+'/')
  await openAdd()
  await button('Discord · General',dialog).click()
  await fillDraft()
  await checkChoices(dialog,['Discord · News','Telegram · Updates'],'Wrong starting choices')

  // An unselected destination can move without blocking the draft.
  move(general,'Lobby')
  await refresh()
  await button('Discord · Lobby',dialog).waitFor()
  check(!await review.count() && await submit.isEnabled(),'An unselected destination blocked the draft')

  // A selected one locks the form, even if the disabled button is bypassed.
  move(news,'Launches')
  await refresh()
  await review.waitFor()
  check(await submit.isDisabled() && await button('Telegram · Updates',dialog).isDisabled(),'Stale choices stayed usable')
  await checkDraft('A changed destination')
  await dialog.locator('form').evaluate(form=>form.requestSubmit())
  await refresh()
  check(!attempts.length && await review.isVisible(),'A stale draft was submitted')

  // Clearing drops only the changed choice. The new destination needs a new selection.
  await review.click()
  await review.waitFor({state:'hidden'})
  await checkChoices(dialog,['Telegram · Updates'],'Clearing changed other choices')
  await checkDraft('Clearing')
  await button('Discord · Launches',dialog).click()

  // The server rejects a move that happens after review. The draft survives that too.
  beforeWrite=()=>move(news,'Briefings')
  await submit.click()
  await dialog.getByText(rejection,{exact:true}).waitFor()
  await review.waitFor()
  checkAttempt(1,0,'/api/posts',draft(['b','c'],{b:3,c:1}))
  check(await submit.isDisabled(),'A rejected draft could be resubmitted without review')
  await checkDraft('A rejected save')
  await review.click()
  await button('Discord · Briefings',dialog).click()
  await checkChoices(dialog,['Discord · Briefings','Telegram · Updates'],'Reviewing again changed other choices')
  await checkDraft('Reviewing again')
  await submit.click()
  await dialog.waitFor({state:'hidden'})
  checkAttempt(2,1,'/api/posts',draft(['b','c'],{b:4,c:1}))

  // Dismissing a stale window saves nothing. Reopening starts from current destinations.
  await openAdd()
  await fillDraft()
  move(chat,'Bulletins')
  await refresh()
  await review.waitFor()
  await button('Cancel',dialog).click()
  await dialog.waitFor({state:'hidden'})
  check(attempts.length===2,'Dismissing a stale window sent a request')
  await openAdd()
  check(!await review.count(),'Reopening kept a stale warning')
  await checkChoices(dialog,['Discord · Lobby','Discord · Briefings','Telegram · Bulletins'],'Wrong choices after reopening')
  await fillDraft()
  await submit.click()
  await dialog.waitFor({state:'hidden'})
  checkAttempt(3,2,'/api/posts',draft(['a','b','c'],{a:4,b:4,c:2}))

  // A limited member's card choices carry the same revisions, for visible channels only.
  const edit = (targets,targetRevisions,shown)=>({targets,review:{state:'queued',manual:false,manualTime:null,partnerId:null,
    dayChoice:null,highlighted:false,targetRevisions,
    deliveries:Object.fromEntries(Object.entries(shown).map(([id,revision])=>[id,{status:'pending',revision}]))}})
  const choice = (name,pressed)=>card.getByRole('button',{name,exact:true,pressed})
  member=true
  await page.reload()
  await card.getByText('Shared').waitFor()
  await checkChoices(card,['Discord · Briefings'],'Wrong member choices')
  beforeWrite=()=>move(chat,'Digest')
  await choice('Telegram · Bulletins',false).click()
  await choice('Telegram · Digest',false).waitFor()
  checkAttempt(4,2,'/api/posts/abc',edit(['b','c'],{b:4,c:2},{b:4}))
  await checkChoices(card,['Discord · Briefings'],'A rejected edit changed the card')
  await choice('Telegram · Digest',false).click()
  await choice('Telegram · Digest',true).waitFor()
  checkAttempt(5,3,'/api/posts/abc',edit(['b','c'],{b:4,c:3},{b:4}))
  await choice('Discord · Briefings',true).click()
  await choice('Discord · Briefings',false).waitFor()
  checkAttempt(6,4,'/api/posts/abc',edit(['c'],{c:3},{b:4,c:3}))
  await checkChoices(card,['Telegram · Digest'],'Removing one destination changed another')

  check(!unexpected.length,'Unexpected requests: '+unexpected.join(', '))
  return 'Changed destinations, stale and rejected saves, draft recovery, dismissal and member card snapshots passed.'
}
