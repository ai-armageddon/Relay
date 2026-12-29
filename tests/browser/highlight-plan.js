// Use Playwright CLI run-code --filename tests/browser/highlight-plan.js against
// a local dist/ in Chromium. Intercept every request. No mutation is expected.
async page => {
  const base = 'https://plan.invalid'
  const lobby = {id:'a',platform:'discord',name:'Studio',group:'Lobby',target:'101',revision:1,dailyLimit:1,sentToday:0}
  const news = {id:'b',platform:'discord',name:'Studio',group:'News',target:'102',revision:0,dailyLimit:3,sentToday:1}
  const at = day=>Date.UTC(2031,2,day,20)
  const post = (text,state,highlighted,bots,day)=>({id:text.toLowerCase(),url:'https://x.com/writer/status/1',text,
    authorName:'Writer',state,highlighted,canManage:true,scheduledAt:day ? at(day) : null,
    deliveries:bots.map(({id,platform,group})=>({botId:id,platform,group,revision:0,status:state==='failed' ? 'failed' : 'pending'}))})
  const entry = (postId,botId,day,delayed)=>({postId,botId,day,delayed})
  const state = {user:{id:'owner',admin:true,username:'Owner'},buffer:5,daily:null,users:[],bots:[lobby,news],
    mainBotId:'a',canHighlight:true,deliveryEnabled:false,limitTimeZone:'America/Los_Angeles',
    posts:[
      post('Amber','queued',true,[lobby,news],8),
      post('Birch','queued',true,[lobby],8),
      post('Fern','queued',false,[news],8),
      post('Grove','queued',true,[news],8),
      post('Cedar','queued',true,[lobby],19),
      post('Dune','held',true,[lobby]),
      post('Ember','failed',true,[lobby],8),
    ],
    // Fixed dates prove that the UI uses the plan's day instead of the browser's.
    channelPlan:{today:'2031-03-08',timeZone:'America/Los_Angeles',entries:[
      entry('amber','a','2031-03-08',false),entry('amber','b','2031-03-08',false),
      entry('birch','a','2031-03-11',true),entry('fern','b','2031-03-08',false),
      entry('grove','b','2031-03-08',false),entry('cedar','a','2031-03-19',false),
    ]}}
  const review = page.getByRole('button',{name:'Review highlights'})
  const card = text=>page.getByRole('article').filter({hasText:text})
  // Test posts have no link list, so matching list items belong to the review.
  const row = text=>page.getByRole('listitem').filter({hasText:text})
  // Ignore the footer. It always shows the destination button and schedule.
  const note = text=>card(text).locator('.card-content > :not(.card-footer)').filter({hasText:'Lobby'})
  const check = (value,description)=>{ if (!value) throw Error(description) }
  const refresh = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const actions=[]
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req=route.request()
    const {origin,pathname:path}=new URL(req.url())
    if (origin!==base) return route.abort()
    if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state' && req.method()==='GET') return route.fulfill({json:state})
    actions.push(req.method()+' '+path)
    return route.abort()
  })
  await page.goto(base+'/#pipeline')
  await review.waitFor()
  check(!await row('Amber').first().isVisible(),'Review starts expanded')
  await note('Birch').filter({hasText:/Mar(ch)? 11\b/}).waitFor()
  for (const text of ['Amber','Cedar','Fern','Grove','Dune','Ember']) {
    check(await card(text).count()===1 && !await note(text).count(),text+' shows a main delay')
  }
  await review.click()
  for (const text of ['Amber','Birch','Cedar']) await row(text).first().waitFor()
  for (const text of ['Fern','Grove','Dune','Ember']) check(!await row(text).count(),text+' is in the review')

  // Check dates in the workspace zone and the collapsed/expanded order.
  const plan=await page.locator('#highlight-plan-posts').innerText()
  const [amber,birch,cedar]=['Amber','Birch','Cedar'].map(text=>plan.indexOf(text))
  check(amber<birch && birch<cedar,'Review is out of order')
  check(/today/i.test(plan.slice(0,birch)) && /Mar(ch)? 11\b/.test(plan.slice(amber)) &&
    /Mar(ch)? 19\b/.test(plan.slice(birch)),'Wrong review days: '+plan)

  await page.setViewportSize({width:360,height:780})
  check(await row('Birch').first().isVisible(),'Mobile hides the review')
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile overflow')

  state.channelPlan.entries.find(e=>e.postId==='birch').day='2031-03-12'
  await refresh()
  await note('Birch').filter({hasText:/Mar(ch)? 12\b/}).waitFor()

  Object.assign(state,{user:{id:'member',admin:false,username:'Member'},mainBotId:null})
  delete state.channelPlan
  delete state.limitTimeZone
  for (const bot of state.bots) { delete bot.dailyLimit; delete bot.sentToday }
  await page.reload()
  await card('Birch').waitFor()
  check(!await review.count() && !await row('Birch').count() && !await note('Birch').count(),'Member can see the plan')
  check(!actions.length,'Unexpected requests: '+actions.join())
  return 'Highlight review, days, exclusions, delay notes, refresh, mobile layout and member access passed.'
}
