// Run against the built portal using Playwright CLI. Every request is intercepted.
async page=>{
  const base='https://partial-deliveries.invalid'
  const now=Date.now()
  const main={id:'main',group:'General',platform:'discord',revision:2}
  const regular={id:'news',group:'Updates',platform:'discord',revision:1}
  const other={id:'other',group:'Roundup',platform:'telegram',revision:3}
  const leg=(bot,status='pending')=>({...bot,botId:bot.id,status})
  const post={id:'00000000-0000-4000-8000-000000000001',url:'https://example.invalid/item',authorName:'Studio',
    text:'Split delivery',canManage:true,state:'queued',scheduledAt:now+3600000,manual:false,highlighted:true,
    deliveries:[leg(main),leg(regular,'sent')]}
  const state={user:{id:'owner',username:'Owner',admin:true},deliveryEnabled:false,mainBotId:main.id,
    bots:[main,regular,other],posts:[post],buffer:5,canHighlight:true}
  const writes=[],errors=[]
  const dialog=page.getByRole('dialog'),card=page.getByRole('article')
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
  const pending=button(card,'Discord · General · Main destination · Highlights only')
  const done=button(card,'Discord · Updates')
  const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const check=(ok,label)=>{if (!ok) throw Error(label)}
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const req=route.request(),{origin,pathname}=new URL(req.url())
    if (origin===base && req.method()==='GET') {
      if (pathname==='/' || pathname==='/relay.svg' || pathname.startsWith('/assets/')) {
        return route.fulfill({path:'dist'+(pathname==='/'?'/index.html':pathname)})
      }
      if (pathname==='/api/state') return route.fulfill({json:state})
    }
    if (origin===base && req.method()==='PATCH' && pathname==='/api/posts/'+post.id) {
      writes.push(req.postDataJSON())
      state.posts=[]
      return route.fulfill({json:{}})
    }
    errors.push(req.method()+' '+pathname)
    return route.abort()
  })
  await page.goto(base+'/')
  check(await done.isDisabled() && await pending.isEnabled(),'Confirmed copy could be edited')
  await pending.click()
  await dialog.getByRole('heading',{name:'Remove the last unsent copy?'}).waitFor()
  await dialog.getByText('Discord · General',{exact:true}).waitFor()
  await dialog.getByText(/The post moves to History/).waitFor()
  await button(dialog,'Cancel').click()
  check(!writes.length && await pending.getAttribute('aria-pressed')==='true','Cancel mutated a copy')
  await button(card,'Post options').click()
  await button(card,'Remove').click()
  await dialog.getByText(/removes the post and its receipts/).waitFor()
  post.deliveries.push(leg(other))
  await refresh()
  await dialog.getByRole('alert').waitFor()
  check(await button(dialog,'Remove').isDisabled(),'Stale removal was allowed')
  await button(dialog,'Cancel').click()
  post.deliveries.pop()
  await refresh()
  await page.waitForFunction(()=>document.querySelector('button[aria-label="Telegram · Roundup"]')?.getAttribute('aria-pressed')==='false')
  await page.setViewportSize({width:360,height:780})
  await pending.click()
  check(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),'Narrow dialog overflow')
  await button(dialog,'Remove and archive').click()
  await page.getByText('Unsent copy removed. Post moved to History.',{exact:true}).waitFor()
  await card.waitFor({state:'hidden'})
  const body=writes[0]
  check(writes.length===1 && body.targets.length===0 && body.review.deliveries.main.revision===2 &&
    body.review.deliveries.news.status==='sent' && !errors.length,'Unexpected write, provider request or receipt loss')
  return 'Partial delivery status, cancellation, stale removal, narrow-screen archive and one reviewed patch passed.'
}
