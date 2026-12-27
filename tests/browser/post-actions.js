// After npm run build, use Playwright CLI run-code --filename tests/browser/post-actions.js
// in a fresh session. All reads and writes are intercepted locally.
async page => {
  const base = 'https://post-actions.invalid'
  const bots = [{id:'a',platform:'discord',group:'News'},{id:'b',platform:'telegram',group:'Updates'}]
  const now = Date.now()
  const posts = Array.from({length:27},(_,i)=>{
    const bot = bots[+(i===26)]
    return {id:String(i+1).padStart(36,'0'),state:'queued',canManage:true,manual:false,scheduledAt:now+(i+1)*300000,
      authorName:'Studio '+i,url:'https://x.com/studio/status/'+(i+1),text:i===26 ? 'Distant launch' : 'Note '+i,
      deliveries:[{...bot,botId:bot.id,status:'pending',revision:i}]}
  })
  const state = {user:{id:'owner',username:'Owner',admin:true},buffer:5,deliveryEnabled:true,posts,bots,historyVersion:'v1'}
  const sent = {id:'71',state:'sent',authorName:'Studio',url:'https://example.org/news',text:'Bulletin',completedAt:now,
    deliveries:bots.map((bot,i)=>({...bot,botId:bot.id,status:'sent',deletion:{blocked:'',target:i ? '-123' : '456',sentAt:now}}))}
  const legacy = {...sent,id:'72',text:'Legacy',deliveries:[{...sent.deliveries[0],deletion:{blocked:'No saved message ID.'}}]}
  const writes = []
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  const dialog = page.getByRole('dialog')
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const cards = page.getByRole('article')
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req = route.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin!==base) return route.abort()
    if (req.method()==='GET') {
      if (path==='/' || path.startsWith('/assets/') || path==='/relay.svg') {
        return route.fulfill({path:'dist'+(path==='/' ? '/index.html' : path)})
      }
      if (path==='/api/state') return route.fulfill({json:state})
      if (path==='/api/history') return route.fulfill({json:{posts:url.searchParams.get('q')==='Bulletin' ? [sent] : [sent,legacy],next:null}})
      return route.abort()
    }
    writes.push({method:req.method(),path,body:req.postDataJSON()})
    if (path==='/api/posts/pair') {
      state.posts = [{...posts[26],pairPosition:1},{...posts[0],pairPosition:2,scheduledAt:posts[26].scheduledAt},...posts.slice(1,26)]
    } else if (path==='/api/posts/'+posts[0].id) state.posts=posts
    else if (path==='/api/history/71/deliveries/b') {
      state.historyVersion='v2'
      return route.fulfill({json:{deletedAt:now}})
    } else return route.abort()
    return route.fulfill({json:{}})
  })

  await page.goto(base+'/#pipeline')
  await button('Post options',cards.first()).click()
  await button('Link posts').click()
  await button('Show more posts',dialog).waitFor()
  check(!await dialog.getByText('Distant launch').count(),'Expected a candidate beyond the first page')
  await dialog.getByRole('searchbox').fill('launch')
  await dialog.getByRole('button',{name:/Distant launch/}).click()
  await button('Swap order',dialog).click()
  await dialog.getByRole('listitem').first().getByText('Distant launch').waitFor()
  check(!writes.length,'Selection sent a mutation before confirmation')
  await button('Link posts',dialog).click()
  await cards.first().getByText('Paired · 1 of 2').waitFor()
  const {first,second} = writes[0].body
  check(writes[0].method==='POST' && first.id===posts[26].id && first.revisions.b===26 && first.scheduledAt===posts[26].scheduledAt &&
    second.id===posts[0].id && second.revisions.a===0 && second.scheduledAt===posts[0].scheduledAt,'Wrong pairing order or snapshot')
  await button('Post options',cards.nth(1)).click()
  await button('Unpair posts').click()
  await page.getByText('Paired · 1 of 2').waitFor({state:'hidden'})
  check(writes[1].method==='PATCH' && writes[1].body.unpair===true && writes[1].body.partnerId===first.id,'Wrong unpair request')

  await page.setViewportSize({width:360,height:780})
  // A destination edit in another tab cannot change a pending confirmation.
  await button('Post options',cards.first()).click()
  await button('Link posts').click()
  await dialog.getByRole('button',{name:/Studio 1 /}).click()
  posts[1].deliveries[0].revision++
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await dialog.getByRole('alert').waitFor()
  check(await button('Link posts',dialog).isDisabled(),'A stale review is still active')
  await button('Cancel',dialog).click()
  await page.getByRole('link',{name:'History'}).click()
  await button('Deletion unavailable').click()
  await dialog.getByText('No saved message ID.').waitFor()
  check(!await button('Delete message',dialog).count(),'Legacy delivery exposes confirmation')
  await button('Done',dialog).click()
  const search = page.getByRole('searchbox',{name:'Search sent posts'})
  await search.fill('Bulletin')
  await page.getByText('1 post shown · Newest first').waitFor()
  const open = button('Delete message',cards.first())
  await open.click()
  const remove = button('Delete message',dialog)
  check(await remove.isDisabled(),'Destination preselected for multiple copies')
  await dialog.getByRole('radio',{name:/Discord/}).check()
  await button('Cancel',dialog).click()
  check(writes.length===2,'Cancellation deleted a message')
  await open.click()
  await dialog.getByRole('radio',{name:/Telegram/}).check()
  await remove.click()
  await cards.getByText('Updates · Deleted',{exact:true}).waitFor()
  check(writes.length===3 && writes[2].method==='DELETE' && writes[2].path==='/api/history/71/deliveries/b' &&
    JSON.stringify(writes[2].body)==='{"confirm":true}','Expected one confirmed deletion for Telegram only')
  check(await search.inputValue()==='Bulletin' && await cards.count()===1 && await cards.getByText('News',{exact:true}).isVisible(),
    'Filtered result or unselected delivery was lost')
  return 'Pipeline search, pair order, unpair, deletion confirmation, filtered results and legacy deliveries passed.'
}
