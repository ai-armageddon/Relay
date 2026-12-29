// Fresh node server/start.js --offline on 3932 only. This test uses the built
// portal and real API without intercepting the response data.
async page => {
  const base='http://127.0.0.1:3932'
  const blocked=[], writes=[], errors=[]
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
  const field = name=>page.getByRole('checkbox',{name:'Select '+name,exact:true})
  const dialog=page.getByRole('dialog')
  const check=(value,message)=>{if(!value)throw Error(message)}
  const state=()=>page.evaluate(async()=>await (await fetch('/api/state',{credentials:'omit',cache:'no-store'})).json())
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  let ready=false
  await page.route('**/*',route=>{
    const r=route.request(), {origin,pathname}=new URL(r.url())
    if (origin!==base || r.headers().cookie || r.headers().authorization ||
        (r.method()!=='GET' && (!ready || r.method()!=='POST' || pathname!=='/api/posts/highlights'))) {
      blocked.push(r.method()+' '+pathname)
      return route.abort()
    }
    if (r.method()!=='GET') writes.push(r.postDataJSON())
    return route.continue()
  })
  const initial=await (await page.goto(base+'/api/state')).json()
  check(initial.offline && !initial.demo && initial.user?.admin && !initial.deliveryEnabled,'Expected an isolated offline server')
  check(initial.posts.length===3 && initial.bots.length===2,'Start from a fresh offline workspace')
  ready=true
  const general=initial.bots.find(b=>b.id===initial.mainBotId)
  const news=initial.bots.find(b=>b.label==='bot-posts' || b.group==='bot-posts')
  const mia=initial.posts.find(p=>p.authorName==='Mia Chen'), forma=initial.posts.find(p=>p.authorName==='Forma Studio')
  check(general && news && mia && forma && !mia.highlighted && !forma.highlighted,'Sample workspace changed')
  await page.goto(base+'/#settings')
  await button('Upcoming deliveries for bot-posts').click()
  await dialog.getByText('Mia Chen',{exact:true}).waitFor()
  check(!await dialog.getByText('Forma Studio',{exact:true}).count(),'Held post shown as scheduled')
  await button('Close',dialog).click()
  await button('Upcoming deliveries for general').click()
  await dialog.getByText('Evan Brooks',{exact:true}).waitFor()
  check(!await dialog.getByText('Mia Chen',{exact:true}).count(),'Ordinary post in main review')
  await button('Close',dialog).click()
  await page.getByRole('link',{name:'Pipeline',exact:true}).click()
  const query=page.getByRole('searchbox',{name:'Search the pipeline'})
  await button('Select posts').click()
  await field('Mia Chen').check()
  check(!await field('Evan Brooks').count(),'Allowed a mixed selection')
  await query.fill('Forma')
  await field('Forma Studio').check()
  await page.getByText('2 posts selected · 1 outside filters').waitFor()
  await button('Review selection').click()
  await dialog.getByText('Mia Chen',{exact:true}).waitFor()
  await dialog.getByText('Stays on hold',{exact:true}).waitFor()
  await button('Cancel',dialog).click()
  check(!writes.length,'Selection or cancellation mutated posts')
  await button('Review selection').click()
  await button('Highlight 2 posts',dialog).click()
  await dialog.waitFor({state:'hidden'})
  const after=await state()
  check(writes.length===1 && writes[0].posts.length===2 && writes[0].mainBotId===general.id,'Wrong batch')
  for (const original of [mia,forma]) {
    const row=after.posts.find(p=>p.id===original.id)
    const selected=row.deliveries.map(d=>d.botId)
    check(row.highlighted && row.state===original.state && selected.includes(general.id) && selected.includes(news.id),'Hold or selection changed')
  }
  await page.reload()
  await button('Review highlights').click()
  const plan=page.locator('#highlight-plan-posts')
  await plan.getByText('Mia Chen',{exact:true}).waitFor()
  check(!await plan.getByText('Forma Studio',{exact:true}).count(),'Released a held post')
  await page.setViewportSize({width:360,height:780})
  await button('Select posts').click()
  await field('Mia Chen').check()
  await field('Forma Studio').check()
  await button('Review selection').click()
  check(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),'Mobile review overflow')
  await button('Clear 2 highlights',dialog).click()
  await dialog.waitFor({state:'hidden'})
  const restored=await state()
  for (const original of [mia,forma]) {
    const row=restored.posts.find(p=>p.id===original.id)
    check(!row.highlighted && row.state===original.state && row.deliveries.length===1 && row.deliveries[0].botId===news.id,'Clearing changed a regular channel')
  }
  check(!blocked.length && !errors.length && writes.length===2,'Unexpected request or UI error '+[...errors,...blocked].join(', '))
  return 'Channel review, filtered multi-selection, cancellation, highlight save, reload, held posts and mobile clear passed.'
}
