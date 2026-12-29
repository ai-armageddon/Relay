// After npm run build, use Playwright CLI run-code --filename tests/browser/pipeline-filters.js
// in a fresh session. Every request is intercepted locally. No mutation is expected.
async page => {
  const base = 'https://pipeline-filters.invalid'
  const news = {id:'a',platform:'discord',group:'News'}
  const updates = {id:'b',platform:'telegram',group:'Updates'}
  const main = {id:'c',platform:'discord',group:'Highlights'}
  const now = Date.now()
  const copy = (bot,status='pending')=>({...bot,botId:bot.id,status,revision:0})
  const post = (id,text,extra)=>({id:String(id),text,state:'queued',canManage:true,manual:false,highlighted:false,
    scheduledAt:now+(id+1)*300000,authorName:'Writer',handle:'writer',url:'https://x.com/writer/status/'+(9000+id),deliveries:[copy(news)],...extra})
  const special = {
    5:['Amber pair',{pairPosition:1,highlighted:true,deliveries:[copy(news),copy(main)]}],
    6:['Birch pair',{pairPosition:2,deliveries:[copy(updates)]}],
    10:['Cedar split',{highlighted:true,deliveries:[copy(news),copy(main,'sent')]}],
    12:['Dune star',{highlighted:true,deliveries:[copy(updates)]}],
    // This pair straddles the 25-card page boundary.
    24:['Elm first',{pairPosition:1}],
    25:['Elm second',{pairPosition:2}],
    27:['Distant launch',{authorName:'Quill Harbor',handle:'quillharbor',url:'https://x.com/quillharbor/status/9027'}],
    28:['Web bundle',{webLink:true,authorName:'Example',handle:'',url:'https://example.org/story',
      links:['https://example.net/extra-notes','https://x.com/source/status/7777']}],
  }
  const state = {user:{id:'owner',username:'Owner',admin:true},buffer:5,deliveryEnabled:true,canHighlight:true,
    mainBotId:main.id,bots:[news,updates,main],posts:[
      ...Array.from({length:30},(_,i)=>post(i,...(special[i] ?? ['Note '+i]))),
      post(30,'Idle draft',{state:'held',scheduledAt:null,deliveries:[]}),
      post(31,'Held star',{state:'held',scheduledAt:null,highlighted:true,deliveries:[copy(main)]}),
      post(32,'Failed star',{state:'failed',highlighted:true,deliveries:[copy(main,'failed')]}),
    ]}
  const unexpected = []
  const check = (ok,message)=>{ if (!ok) throw new Error(message) }
  const filters = page.getByRole('search',{name:'Filter pipeline posts',exact:true})
  const search = filters.getByRole('searchbox',{name:'Search the pipeline',exact:true})
  const destination = filters.getByRole('combobox',{name:'Filter by destination',exact:true})
  const highlight = filters.getByRole('combobox',{name:'Filter by highlight',exact:true})
  const clear = filters.getByRole('button',{name:'Clear filters',exact:true})
  const option = name=>filters.getByRole('option',{name,exact:true})
  const cards = page.getByRole('article')
  const card = text=>cards.filter({hasText:text})
  const context = page.getByText('Doesn’t match your filters.',{exact:true})
  const refresh = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  // The exact summary and every visible card, in board order.
  async function results(summary,...texts) {
    await filters.getByText(summary,{exact:true}).waitFor()
    for (const [i,text] of texts.entries()) await cards.nth(i).filter({hasText:text}).waitFor()
    check(await cards.count()===texts.length,'Wrong number of cards for: '+summary)
  }
  async function partner(text,position) {
    await card(text).getByText('Shown because it’s paired with the post '+position+' it.').waitFor()
    check(await context.count()===1,'Pair context is on the wrong cards')
  }
  // One failed post, 26 scheduled posts and two held posts.
  async function unfiltered() {
    await page.getByRole('button',{name:'Show 4 more · 4 remaining',exact:true}).waitFor()
    check(await cards.count()===29 && !await card('Distant launch').count(),'Expected the first page of the full board')
    check(!await context.count() && !await clear.count(),'Filter state is still visible')
    check(await search.inputValue()==='' && await destination.inputValue()==='' && await highlight.inputValue()==='','A filter was not cleared')
    for (const [i,text] of [[6,'Amber pair'],[7,'Birch pair'],[25,'Elm first'],[26,'Elm second']]) {
      check(await cards.nth(i).filter({hasText:text}).getByText(/^Paired · [12] of 2$/).count()===1,text+' was separated from its pair')
    }
  }
  page.setDefaultTimeout(4500)
  await page.setViewportSize({width:1280,height:900})
  await page.route('**/*',route=>{
    const req = route.request(), {origin,pathname:path} = new URL(req.url())
    if (req.method()!=='GET' || (path.startsWith('/api/') && path!=='/api/state')) {
      unexpected.push(req.method()+' '+path)
      return route.abort()
    }
    if (origin!==base) return route.abort()
    if (path==='/' || path.startsWith('/assets/') || path==='/relay.svg') {
      return route.fulfill({path:'dist'+(path==='/' ? '/index.html' : path)})
    }
    return path==='/api/state' ? route.fulfill({json:state}) : route.abort()
  })

  await page.goto(base+'/#pipeline')
  await unfiltered()

  // Search reaches cards that haven't been mounted yet.
  for (const query of ['QUILL HARBOR','distant LAUNCH','@quillharbor','https://x.com/quillharbor/status/9027',
    'https://mobile.twitter.com/quillharbor/status/9027?s=20&t=synthetic#top','fxtwitter.com/i/web/status/9027']) {
    await search.fill(query)
    await results('1 of 33 posts match','Distant launch')
  }
  for (const query of ['example.org/story','example.net/EXTRA-notes','https://www.twitter.com/source/status/7777?utm_source=test']) {
    await search.fill(query)
    await results('1 of 33 posts match','Web bundle')
  }
  // A shorter post ID is a different post.
  await search.fill('https://twitter.com/quillharbor/status/902')
  await results('0 of 33 posts match')
  await page.getByRole('heading',{name:'No matching posts',exact:true}).waitFor()
  await clear.click()
  await unfiltered()
  check(await search.evaluate(node=>node===document.activeElement),'Clearing did not return focus to search')

  // A filtered pair keeps both halves, in order, and explains the extra one.
  await search.fill('elm second')
  await results('1 of 33 posts match · 1 more for pair context','Elm first','Elm second')
  await partner('Elm first','after')
  await search.fill('elm')
  await results('2 of 33 posts match','Elm first','Elm second')
  check(!await context.count(),'A matching pair is labeled as context')
  await clear.click()
  await unfiltered()

  await destination.selectOption({label:'Telegram · Updates'})
  await results('2 of 33 posts match · 1 more for pair context','Amber pair','Birch pair','Dune star')
  await partner('Amber pair','after')
  await page.getByRole('heading',{name:'Scheduled 2 of 30',exact:true}).waitFor()
  await highlight.selectOption({label:'Highlighted'})
  await results('1 of 33 posts match','Dune star')
  await destination.selectOption({label:'All destinations'})
  await results('5 of 33 posts match · 1 more for pair context','Failed star','Amber pair','Birch pair','Cedar split','Dune star','Held star')
  await partner('Birch pair','before')
  await highlight.selectOption({label:'Not highlighted'})
  await filters.getByText('28 of 33 posts match · 1 more for pair context',{exact:true}).waitFor()
  await partner('Amber pair','after')

  await highlight.selectOption({label:'All highlight states'})
  await destination.selectOption({label:'No destination'})
  await results('1 of 33 posts match','Idle draft')
  await page.getByRole('heading',{name:'No scheduled posts match',exact:true}).waitFor()
  await clear.click()
  await unfiltered()

  // Sent and failed copies for the main destination are not pending.
  await page.setViewportSize({width:360,height:780})
  await highlight.selectOption({label:'Pending for main destination'})
  await results('2 of 33 posts match · 1 more for pair context','Amber pair','Birch pair','Held star')
  await partner('Birch pair','before')
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile overflow')
  for (const control of [search,destination,highlight,clear]) {
    const box = await control.boundingBox()
    check(box && box.width>0 && box.x>=0 && box.x+box.width<=360,'A filter control is cut off on mobile')
  }
  // Turning off the main destination must not leave an invisible filter behind.
  state.mainBotId = null
  await refresh()
  await option('Pending for main destination').waitFor({state:'detached'})
  await unfiltered()

  Object.assign(state,{user:{id:'member',username:'Member',admin:false},canHighlight:false,bots:[news,updates],posts:[
    post(0,'Shared news',{canManage:false}),
    post(1,'Shared updates',{canManage:false,deliveries:[copy(updates)]}),
    post(2,'Own idle',{state:'held',scheduledAt:null,deliveries:[]}),
    post(3,'Shared idle',{state:'held',scheduledAt:null,canManage:false,deliveries:[]}),
  ]})
  await page.reload()
  await card('Shared news').waitFor()
  check(!await option('Discord · Highlights').count() && !await option('Pending for main destination').count(),'Member can filter by a hidden destination')
  // Only someone who manages a post can tell that it has no destination.
  await destination.selectOption({label:'No destination'})
  await results('1 of 4 posts match','Own idle')
  state.posts[2].canManage = false
  await refresh()
  await results('0 of 4 posts match')
  await destination.selectOption({label:'Telegram · Updates'})
  await results('1 of 4 posts match','Shared updates')

  // Losing a destination removes its option, posts and active filter.
  state.bots = [news]
  state.posts = state.posts.filter(item=>item.text!=='Shared updates')
  await refresh()
  await option('Telegram · Updates').waitFor({state:'detached'})
  await card('Shared news').waitFor()
  check(await cards.count()===3 && !await card('Shared updates').count(),'Wrong posts after access was removed')
  check(await destination.inputValue()==='' && !await clear.count(),'The revoked destination is still filtering the board')
  check(!unexpected.length,'Unexpected requests: '+unexpected.join())
  return 'Hidden-page search, link aliases, destination and highlight filters, pairs, member access, mobile layout and no writes passed.'
}
