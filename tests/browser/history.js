// After npm run build, run in a fresh Playwright CLI session with run-code --filename tests/browser/history.js.
// All requests are intercepted. No running server or real account is needed.
async page => {
  const base = 'https://history.invalid'
  const state = {user:{id:'a',username:'Owner',admin:true},bots:[],posts:[],historyVersion:'v1',buffer:5}
  const posts = Array.from({length:26},(_,i)=>({
    id:String(i),state:'sent',authorName:'Studio '+i,handle:'studio'+i,avatarUrl:'sample:1',
    url:'https://x.com/studio'+i+'/status/'+(i+1),imageUrl:i%2 ? '' : 'sample:4',
    text:i===25 ? 'Tea & coffee' : 'A new post from the studio. '.repeat(i%3+1),
    completedAt:Date.now()-i*3600000,deliveries:[{botId:'1',platform:'discord',group:'Announcements',status:'sent'}],
  }))
  let retry=true
  const requests=[]
  const check=(ok,message)=>{if (!ok) throw new Error(message)}
  const button=name=>page.getByRole('button',{name,exact:true})
  const items=page.getByRole('article')
  const field=page.getByRole('searchbox',{name:'Search sent posts'})
  const refresh=async()=>{
    const response=page.waitForResponse(base+'/api/state?view=history')
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await response
  }
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()), path=url.pathname
    if (url.origin!==base || route.request().method()!=='GET') return route.abort()
    if (path==='/' || path.startsWith('/assets/') || ['/relay.svg','/samples.webp'].includes(path)) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state') return route.fulfill({json:state})
    if (path!=='/api/history') return route.abort()
    const q=url.searchParams.get('q'), before=url.searchParams.get('before')
    requests.push({q,before})
    if (!state.user.admin) return route.fulfill({json:{posts:[],next:null}})
    if (q) return route.fulfill({json:{posts:q==='Tea & coffee' ? [posts[25]] : [],next:null}})
    if (!before) return route.fulfill({json:{posts:posts.slice(0,25),next:'cursor+/='}})
    if (retry) {
      retry=false
      return route.fulfill({status:503,json:{error:'Try later'}})
    }
    return route.fulfill({json:{posts:posts.slice(25),next:null}})
  })
  await page.goto(base+'/#pipeline')
  await page.getByRole('heading',{name:'Pipeline'}).waitFor()
  check(!requests.length,'Pipeline eagerly loaded History')
  await page.getByRole('link',{name:'History'}).click()
  await button('Load more').waitFor()
  check(await items.count()===25 && requests.length===1,'Unexpected first page')
  await button('Load more').click()
  await button('Try again').click()
  await items.nth(25).waitFor()
  check(requests.length===3 && requests.slice(1).every(r=>r.before==='cursor+/='),'Cursor missing on retry')
  await items.last().getByTitle('View preview').click()
  await refresh()
  await page.getByRole('dialog').getByText('Tea & coffee').waitFor()
  await button('Close').click()
  state.historyVersion='v2'
  await refresh()
  await button('Refresh results').waitFor()
  check(await items.count()===26 && requests.length===3,'Polling reset expanded history')
  await field.fill('Te')
  await field.fill('Tea & coffee')
  await page.getByText('1 post shown · Newest first').waitFor()
  check(requests.length===4 && requests[3].q==='Tea & coffee','Search missing, duplicated or encoded incorrectly')
  await field.fill('unmatched')
  await page.getByText('No matching posts').waitFor()
  await button('Clear search').click()
  await button('Load more').waitFor()
  await page.setViewportSize({width:360,height:780})
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'History overflows on mobile')
  await items.first().getByTitle('View preview').click()
  state.user.admin=false
  await refresh()
  await page.getByText('No posts sent yet').waitFor()
  check(!await page.getByRole('dialog').count() && !await items.count(),'Preview or results survived a change in access')
  return 'History pagination, retry, debounced search, refresh, previews, access changes and mobile layout passed.'
}
