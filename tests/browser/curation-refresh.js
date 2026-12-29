// After npm run build, use Playwright CLI run-code --filename tests/browser/curation-refresh.js
// in a fresh session. Every request is intercepted locally, including simulated saves.
async page => {
  const base = 'https://curation-refresh.invalid'
  const now = Date.now()
  const changedMessage = 'Your selection changed. Close this window and refresh the selection to check its current highlights.'
  const writes = [], unexpected = [], errors = []
  let state, posts, main, news
  let reply = null // Replaces the next save response.
  let gate = null // Holds save responses until it resolves.

  const check = (ok,message)=>{ if (!ok) throw new Error(message) }
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const field = name=>page.getByRole('checkbox',{name:'Select '+name,exact:true})
  const card = name=>page.getByRole('article').filter({hasText:name+' note'})
  const dialog = page.getByRole('dialog')
  const submitButton = dialog.locator('button[type=submit]')
  const bar = page.locator('.bulk-bar')
  const refresh = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  // Submits even when the button is disabled, so the handler's own guard is tested.
  const forceSubmit = ()=>dialog.locator('form').evaluate(form=>form.requestSubmit())
  const wrote = (count,context)=>check(writes.length===count,context+': expected '+count+' saves, got '+writes.length)
  const canonical = value=>JSON.stringify(value,(key,item)=>item && typeof item==='object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name=>[name,item[name]])) : item)

  const copy = bot=>({...bot,botId:bot.id,status:'pending'})
  function reset(admin=true) {
    main = {id:'main',platform:'discord',group:'Highlights',revision:4}
    news = {id:'news',platform:'telegram',group:'News',revision:2}
    const names = [
      ['ada',[news]],['ben',[news]],['cy',[news]],['gus',[news]],
      ['dee',[main],{highlighted:true}],['eli',[news,main],{highlighted:true}],
      ['fay',[main],{highlighted:true,state:'held',scheduledAt:null}],
    ]
    posts = Object.fromEntries(names.map(([id,bots,extra],i)=>{
      const name = id[0].toUpperCase()+id.slice(1)
      return [id,{id,authorName:name,handle:id,text:name+' note',url:'https://x.com/'+id+'/status/'+(9100+i),
        state:'queued',canManage:true,manual:false,highlighted:false,scheduledAt:now+(i+1)*3600_000,
        deliveries:bots.map(copy),...extra}]
    }))
    state = {user:{id:admin ? 'owner' : 'member',username:admin ? 'Owner' : 'Member',admin},buffer:5,
      deliveryEnabled:false,canHighlight:true,mainBotId:main.id,bots:[main,news],posts:Object.values(posts)}
  }
  function mark(post,highlighted) {
    post.highlighted = highlighted
    post.deliveries = post.deliveries.filter(d=>d.botId!==main.id)
    if (highlighted) post.deliveries.push(copy(main))
    else if (!post.deliveries.length) Object.assign(post,{state:'held',scheduledAt:null,manual:false})
  }
  function apply(body) {
    for (const {id} of body.posts) mark(posts[id],body.highlighted)
  }
  const snapshot = (id,revisions)=>({id,state:posts[id].state,scheduledAt:posts[id].scheduledAt,manual:false,
    highlighted:posts[id].highlighted,dayChoice:null,pairPosition:null,partnerId:null,revisions})
  const batch = (highlighted,mainRevision,...items)=>({highlighted,mainBotId:'main',mainRevision,posts:items})
  function sent(expected,context) {
    check(canonical(writes.at(-1))===canonical(expected),context+' sent the wrong review: '+JSON.stringify(writes.at(-1)))
  }

  async function open(admin) {
    reset(admin)
    await page.reload()
    await button('Select posts').waitFor()
  }
  async function pick(...names) {
    await button('Select posts').click()
    for (const name of names) await field(name).check()
    await bar.getByText(names.length+(names.length===1 ? ' post' : ' posts')+' selected',{exact:true}).waitFor()
  }
  async function review(title,...names) {
    await button('Review selection').click()
    await dialog.getByRole('heading',{name:title,exact:true}).waitFor()
    const items = dialog.getByRole('list',{name:'Selected posts',exact:true}).getByRole('listitem')
    for (const [i,name] of names.entries()) await items.nth(i).getByText(name,{exact:true}).waitFor()
    check(await items.count()===names.length,'Wrong number of posts in review')
  }
  // A stale review shows no post details and can't be saved, even by a forced submit.
  async function stale(message=changedMessage) {
    await dialog.getByText(message,{exact:true}).waitFor()
    const text = await dialog.innerText()
    for (const {authorName} of Object.values(posts)) {
      check(!new RegExp('\\b'+authorName+'\\b').test(text),'Stale dialog still shows '+authorName)
    }
    check(!await dialog.getByRole('listitem').count(),'Stale dialog still lists posts')
    check(await submitButton.isDisabled(),'Stale review can be saved')
    await forceSubmit()
    await button('Cancel',dialog).click()
    await dialog.waitFor({state:'hidden'})
  }
  async function refreshSelection(summary,detail) {
    check(!await button('Review selection').count(),'Stale selection can be reviewed')
    await button('Refresh selection').click()
    await bar.getByText(summary,{exact:true}).waitFor()
    await bar.getByText(detail,{exact:true}).waitFor()
  }
  const dropped = n=>n+(n===1 ? ' post' : ' posts')+' no longer eligible. Check the remaining selection.'
  async function finished(message) {
    await dialog.waitFor({state:'hidden'})
    await bar.waitFor({state:'detached'})
    await page.getByText(message,{exact:true}).waitFor()
  }

  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(4500)
  await page.setViewportSize({width:1280,height:900})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.route('**/*',async route=>{
    const req = route.request(), {origin,pathname:path} = new URL(req.url()), method = req.method()
    if (origin===base && method==='GET') {
      if (path==='/' || path.startsWith('/assets/') || path==='/relay.svg') {
        return route.fulfill({path:'dist'+(path==='/' ? '/index.html' : path)})
      }
      if (path==='/api/state') return route.fulfill({json:state})
    }
    if (origin===base && method==='POST' && path==='/api/posts/highlights') {
      const body = req.postDataJSON(), respond = reply
      reply = null
      writes.push(body)
      if (gate) await gate
      if (respond) return respond(route,body)
      apply(body)
      return route.fulfill({json:{updated:body.posts.length,held:0}})
    }
    unexpected.push(method+' '+origin+path)
    return route.abort()
  })
  reset()
  await page.goto(base+'/#pipeline')

  // Posts move, vanish and get highlighted elsewhere while the review is open.
  await open()
  await pick('Ada','Ben','Cy','Gus')
  await review('Review highlights to add','Ada','Ben','Cy','Gus')
  posts.ben.scheduledAt += 600_000
  state.posts = state.posts.filter(post=>post.id!=='cy')
  mark(posts.gus,true)
  await refresh()
  await stale()
  check(!await card('Cy').count(),'Removed post is still on the board')
  await refreshSelection('2 posts selected',dropped(2))
  check(await field('Ada').isChecked() && await field('Ben').isChecked(),'Refreshing lost an eligible post')
  check(!await field('Gus').count(),'A post highlighted elsewhere can join this selection')
  wrote(0,'Stale review')
  await review('Review highlights to add','Ada','Ben')
  await dialog.getByText('Discord · Highlights',{exact:true}).waitFor()
  let release
  gate = new Promise(resolve=>{ release = resolve })
  const added = batch(true,4,snapshot('ada',{news:2}),snapshot('ben',{news:2}))
  await button('Highlight 2 posts',dialog).click()
  await button('Saving…',dialog).waitFor()
  await forceSubmit()
  await button('Cancel',dialog).click()
  check(await dialog.isVisible(),'Review closed before the save finished')
  release()
  gate = null
  await finished('Highlighted 2 posts')
  wrote(1,'Repeated submit')
  sent(added,'Adding highlights')
  check(posts.gus.highlighted,'A highlight made elsewhere was reversed')

  // Cancel a review that would hold a post, then review again after the main destination changes.
  await open()
  await pick('Dee','Eli','Fay')
  await review('Review highlights to clear','Dee','Eli','Fay')
  await dialog.getByText('Moves to On hold',{exact:true}).waitFor()
  await dialog.getByText('Stays on hold',{exact:true}).waitFor()
  await dialog.getByText('1 post will move to On hold with no destinations.',{exact:true}).waitFor()
  await button('Cancel',dialog).click()
  await dialog.waitFor({state:'hidden'})
  await bar.getByText('3 posts selected',{exact:true}).waitFor()
  wrote(1,'Cancelled bulk hold')
  await review('Review highlights to clear','Dee','Eli','Fay')
  Object.assign(main,{group:'Showcase',revision:5})
  for (const id of ['dee','fay']) posts[id].deliveries = [copy(main)]
  mark(posts.eli,false)
  await refresh()
  await stale()
  // Eli is already cleared, so keeping it would turn this into adding a highlight.
  await refreshSelection('2 posts selected',dropped(1))
  check(!await field('Eli').count(),'A cleared post can join a clearing selection')
  await review('Review highlights to clear','Dee','Fay')
  await dialog.getByText('Discord · Showcase',{exact:true}).waitFor()
  const cleared = batch(false,5,snapshot('dee',{main:5}),snapshot('fay',{main:5}))
  await button('Clear 2 highlights',dialog).click()
  await finished('Cleared highlights from 2 posts. Moved 1 to On hold.')
  wrote(2,'Clearing highlights')
  sent(cleared,'Clearing highlights')
  check(!posts.eli.highlighted,'A cleared highlight was restored')

  // A conflict changes nothing. Only a fresh review can save the remaining post.
  await open()
  await pick('Ada','Ben')
  await review('Review highlights to add','Ada','Ben')
  const conflict = 'The selection changed. Review the posts again. No highlights were changed.'
  reply = route=>{
    mark(posts.ben,true)
    return route.fulfill({status:409,json:{error:conflict}})
  }
  await button('Highlight 2 posts',dialog).click()
  await dialog.getByText(conflict,{exact:true}).waitFor()
  await stale()
  wrote(3,'Conflict')
  await refreshSelection('1 post selected',dropped(1))
  check(await field('Ada').isChecked(),'The conflict lost an eligible post')
  await review('Review highlights to add','Ada')
  const retried = batch(true,4,snapshot('ada',{news:2}))
  await button('Highlight 1 post',dialog).click()
  await finished('Highlighted 1 post')
  wrote(4,'Review after a conflict')
  sent(retried,'Review after a conflict')

  // The save works but its response is lost. It must not be repeated or undone.
  await open()
  await pick('Ada')
  await review('Review highlights to add','Ada')
  reply = (route,body)=>{
    apply(body)
    return route.abort()
  }
  await button('Highlight 1 post',dialog).click()
  await dialog.getByText('The update wasn’t confirmed. Check the current highlights before trying again.',{exact:true}).waitFor()
  await stale()
  await refreshSelection('Select posts to change highlights',dropped(1))
  check(await button('Review selection').isDisabled(),'An empty selection can be reviewed')
  wrote(5,'Lost response')
  check(posts.ada.highlighted,'An unconfirmed highlight was reversed')

  // A member loses control of one selected post, then of the main destination.
  await open(false)
  await pick('Ada','Ben')
  await review('Review highlights to add','Ada','Ben')
  posts.ben.canManage = false
  await refresh()
  await stale()
  await refreshSelection('1 post selected',dropped(1))
  check(!await field('Ben').count(),'A protected post can be selected')
  await review('Review highlights to add','Ada')
  const revoke = ()=>{
    Object.assign(state,{bots:[news],mainBotId:null,canHighlight:false,
      posts:state.posts.filter(post=>!post.highlighted)})
  }
  revoke()
  await refresh()
  await dialog.waitFor({state:'hidden'})
  await bar.waitFor({state:'detached'})
  await card('Ada').waitFor()
  check(!await button('Select posts').count() && !await card('Dee').count(),'Protected posts or actions are still available')
  wrote(5,'Lost access')

  // The server can be the first to report that access was removed.
  await open(false)
  await pick('Ada')
  await review('Review highlights to add','Ada')
  reply = route=>{
    revoke()
    return route.fulfill({status:403,json:{error:'You do not have permission to change highlights.'}})
  }
  await button('Highlight 1 post',dialog).click()
  await dialog.waitFor({state:'hidden'})
  await bar.waitFor({state:'detached'})
  check(!await button('Select posts').count(),'Selection is available after access was refused')
  wrote(6,'Refused save')
  check(!posts.ada.highlighted,'A refused save changed a highlight')

  // Clearing one card's only destination needs its own confirmation.
  await open()
  const star = button('Remove highlight',card('Dee'))
  async function confirmHold() {
    await star.click()
    await dialog.getByRole('heading',{name:'Remove highlight and hold?',exact:true}).waitFor()
    await dialog.getByText('Dee',{exact:true}).waitFor()
  }
  await confirmHold()
  await button('Cancel',dialog).click()
  await dialog.waitFor({state:'hidden'})
  check(await star.getAttribute('aria-pressed')==='true' && posts.dee.state==='queued','Cancel changed the highlight')
  wrote(6,'Cancelled hold')
  await confirmHold()
  posts.dee.scheduledAt += 600_000
  await refresh()
  await stale('The post changed. Close this window to review it again.')
  await confirmHold()
  posts.dee.canManage = false
  await refresh()
  await dialog.waitFor({state:'hidden'})
  await star.waitFor({state:'detached'})
  wrote(6,'Stale hold')
  posts.dee.canManage = true
  await refresh()
  await confirmHold()
  const removed = batch(false,4,snapshot('dee',{main:4}))
  await button('Remove and hold',dialog).click()
  await dialog.waitFor({state:'hidden'})
  await page.getByText('Highlight removed. Post moved to On hold.',{exact:true}).waitFor()
  await button('Highlight post',card('Dee')).waitFor()
  wrote(7,'Confirmed hold')
  sent(removed,'Confirmed hold')

  check(!unexpected.length && !errors.length,'Unexpected requests or page errors: '+[...unexpected,...errors].join(', '))
  return 'Stale, conflicting, unconfirmed and revoked bulk selections, retained choices, exact payloads and last-highlight confirmation passed.'
}
