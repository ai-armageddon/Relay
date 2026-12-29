// After npm run build, run in a fresh Playwright CLI session with run-code --filename tests/browser/history-filters.js.
// All requests are intercepted. No running server or real account is needed.
async page => {
  const base = 'https://history-filters.invalid'
  // Members receive only these fields, so matching names are told apart by a short ID.
  const news = {id:'a1b2c3d4-0000-4000-8000-000000000001',platform:'discord',group:'Announcements'}
  const events = {id:'e5f6a7b8-0000-4000-8000-000000000002',platform:'discord',group:'Announcements'}
  const chat = {id:'c9d0e1f2-0000-4000-8000-000000000003',platform:'telegram',group:'Community & friends with a deliberately long sample chat name'}
  const state = {user:{id:'member',username:'Member',admin:false},historyOnly:true,bots:[news,events,chat],posts:[],historyVersion:'v1',buffer:5}
  const search = 'Tea & coffee +1 #50%'
  const posts = [
    ...Array(3).fill([news,false,search]),
    ...Array(3).fill([events,true,search]),
    ...Array(3).fill([news,true,'Another sample']),
    ...Array(27).fill([news,true,search]),
  ].map(([bot,highlighted,text],i)=>({
    id:String(i),state:'sent',authorName:'Studio '+i,handle:'studio'+i,avatarUrl:'sample:1',imageUrl:'',
    url:'https://x.com/studio'+i+'/status/'+(i+1),text,highlighted,completedAt:Date.now()-i*3600000,
    deliveries:[{botId:bot.id,platform:bot.platform,group:bot.group,status:'sent'}],
  }))
  const requests=[], unexpected=[]
  let failNext=false
  const check=(ok,message)=>{if (!ok) throw new Error(message)}
  const same=(a,b)=>JSON.stringify(Object.entries(a).sort())===JSON.stringify(Object.entries(b).sort())
  const button=name=>page.getByRole('button',{name,exact:true})
  const items=page.getByRole('article')
  const filters=page.getByRole('group',{name:'History filters'})
  const destination=filters.getByRole('combobox',{name:'History destination'})
  const highlights=filters.getByRole('button',{name:'Highlights only',exact:true})
  const field=page.getByRole('searchbox',{name:'Search sent posts'})
  const refresh=async()=>{
    const response=page.waitForResponse(base+'/api/state?view=history')
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await response
  }
  // Each action must cause exactly one read, with exactly these decoded parameters.
  const read=async(step,action,expected,count)=>{
    const before=requests.length
    const response=page.waitForResponse(r=>r.url().startsWith(base+'/api/history'))
    await action()
    await response
    if (count===null) await page.getByRole('alert').getByText('Try later').waitFor()
    else if (count) await page.getByText(count+' posts shown · Newest first',{exact:true}).waitFor()
    else await page.getByRole('heading',{name:/^No (matching posts|posts sent yet)$/}).waitFor()
    check(requests.length===before+1,step+': expected one request, got '+(requests.length-before))
    check(same(requests.at(-1),expected),step+': unexpected query '+JSON.stringify(requests.at(-1)))
    if (count!==null) check(await items.count()===count,step+': unexpected number of posts')
  }
  const controls=async(step,q,botId,pressed)=>{
    check(await field.inputValue()===q,step+': unexpected search')
    check(await destination.inputValue()===botId,step+': unexpected destination')
    check(await highlights.getAttribute('aria-pressed')===String(pressed),step+': unexpected highlights toggle')
    check(await filters.getByRole('button',{name:'Clear all',exact:true}).count()===Number(!!botId || pressed),step+': unexpected reset control')
  }
  const labels=async(step,expected)=>{
    const found=await destination.getByRole('option').allTextContents()
    check(JSON.stringify(found)===JSON.stringify(expected),step+': unexpected labels '+JSON.stringify(found))
  }

  page.setDefaultTimeout(4500)
  await page.setViewportSize({width:1200,height:850})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()), path=url.pathname, method=route.request().method()
    if (method!=='GET') {
      unexpected.push(method+' '+path)
      return route.abort()
    }
    if (url.origin!==base) return route.abort()
    if (path==='/' || path.startsWith('/assets/') || ['/relay.svg','/samples.webp'].includes(path)) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state') return route.fulfill({json:state})
    if (path!=='/api/history') {
      if (path.startsWith('/api/')) unexpected.push(method+' '+path)
      return route.abort()
    }
    const query=Object.fromEntries(url.searchParams)
    requests.push(query)
    if (failNext) {
      failNext=false
      return route.fulfill({status:503,json:{error:'Try later'}})
    }
    const granted=state.bots.map(b=>b.id)
    if (query.botId && !granted.includes(query.botId)) {
      return route.fulfill({status:403,json:{error:'Select only destinations available to this login.'}})
    }
    const matches=posts.filter(p=>granted.includes(p.deliveries[0].botId) &&
      (!query.botId || p.deliveries[0].botId===query.botId) &&
      (query.highlightedOnly!=='1' || p.highlighted) && (!query.q || p.text.includes(query.q)))
    const start=query.before ? 25 : 0
    return route.fulfill({json:{posts:matches.slice(start,start+25),next:matches.length>start+25 ? 'cursor+/=' : null}})
  })

  await read('First page',()=>page.goto(base+'/#history'),{},25)
  await controls('First page','','',false)
  await labels('Member',['All destinations','Discord · Announcements · a1b2c3','Discord · Announcements · e5f6a7','Telegram · '+chat.group])

  const byNews={botId:news.id}
  const highlighted={...byNews,highlightedOnly:'1'}
  const combined={...highlighted,q:search}
  await read('Destination',()=>destination.selectOption({label:'Discord · Announcements · a1b2c3'}),byNews,25)
  await read('Highlights',()=>highlights.press('Space'),highlighted,25)
  await read('Highlights off',()=>highlights.click(),byNews,25)
  await read('Highlights on',()=>highlights.click(),highlighted,25)
  await read('Search',()=>field.fill('  '+search+'  '),combined,25)
  check(await items.filter({hasText:search}).filter({hasText:'Highlighted'}).count()===25,'Combined filters showed another post')

  // A failed page and its retry keep every filter and the cursor.
  const older={...combined,before:'cursor+/='}
  failNext=true
  await read('Load more',()=>button('Load more').click(),older,null)
  await read('Retry',()=>button('Try again').click(),older,27)
  check(!await button('Load more').count(),'Load more remained after the last page')

  // Polling offers a refresh without disturbing the filtered, expanded list.
  const settled=requests.length
  state.historyVersion='v2'
  await refresh()
  await button('Refresh results').waitFor()
  check(requests.length===settled && await items.count()===27,'Polling reset filtered history')
  await controls('Polling','  '+search+'  ',news.id,true)
  await read('Refresh',()=>button('Refresh results').click(),combined,25)
  await read('Load more after refresh',()=>button('Load more').click(),older,27)
  await controls('After refresh','  '+search+'  ',news.id,true)

  // Clearing the search leaves the other filters. Both resets clear everything.
  await read('Other destination',()=>destination.selectOption(events.id),{...combined,botId:events.id},3)
  await read('Clear search',()=>button('Clear search').click(),{botId:events.id,highlightedOnly:'1'},3)
  await controls('Clear search','',events.id,true)
  await read('No matches',()=>destination.selectOption(chat.id),{botId:chat.id,highlightedOnly:'1'},0)
  await read('Show all posts',()=>button('Show all posts').click(),{},25)
  await controls('Show all posts','','',false)
  check(await field.evaluate(e=>e===document.activeElement),'Reset did not focus the search')

  await page.setViewportSize({width:360,height:780})
  await read('Mobile destination',()=>destination.selectOption(chat.id),{botId:chat.id},0)
  await read('Mobile highlights',()=>highlights.click(),{botId:chat.id,highlightedOnly:'1'},0)
  await read('Mobile search',()=>field.fill(search),{botId:chat.id,highlightedOnly:'1',q:search},0)
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Filters overflow on mobile')
  for (const control of [field,destination,highlights,button('Clear all'),button('Clear search')]) {
    const box=await control.boundingBox()
    check(box && box.x>=0 && box.x+box.width<=360,'A filter control is cut off on mobile')
  }
  await read('Clear all',()=>button('Clear all').click(),{},25)
  await controls('Clear all','','',false)
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Results overflow on mobile')

  // Losing the selected destination forgets every filter, even if access returns.
  await read('Destination before revocation',()=>destination.selectOption(news.id),byNews,25)
  await read('Highlights before revocation',()=>highlights.click(),highlighted,25)
  await read('Search before revocation',()=>field.fill(search),combined,25)
  await read('Lost grant',async()=>{
    state.bots=[events,chat]
    state.historyVersion='v3'
    await refresh()
  },{},3)
  await controls('Lost grant','','',false)
  await labels('Lost grant',['All destinations','Discord · Announcements','Telegram · '+chat.group])
  await read('Restored grant',async()=>{
    state.bots=[news,events,chat]
    state.historyVersion='v4'
    await refresh()
  },{},25)
  await controls('Restored grant','','',false)
  await read('No grants',async()=>{
    state.bots=[]
    state.historyVersion='v5'
    await refresh()
  },{},0)
  check(!await destination.count(),'Destination filter remained without any grants')
  check(!unexpected.length,'Unexpected requests: '+unexpected.join(', '))
  return 'History filters, encoded queries, pagination, retry, refresh, resets, member labels, lost access and mobile layout passed.'
}
