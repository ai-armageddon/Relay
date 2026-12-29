// Use Playwright CLI run-code --filename tests/browser/highlights.js against
// a local dist/. Intercept every request, including all simulated mutations.
async page => {
  const base = 'https://highlights.invalid'
  const general = {id:'a',platform:'discord',name:'Studio',group:'General',target:'101',revision:3}
  const news = {id:'b',platform:'discord',name:'Studio',group:'News',target:'102',revision:0}
  const pending = bot=>({...bot,botId:bot.id,status:'pending'})
  const post = {id:'abc',url:'https://example.org/test',text:'Sample post',state:'queued',canManage:true,
    scheduledAt:Date.now()+3600_000,highlighted:false,deliveries:[pending(general),pending(news)]}
  const state = {user:{id:'owner',admin:true,username:'Owner'},buffer:5,users:[],posts:[post],
    bots:[general,news],mainBotId:null,canHighlight:true,deliveryEnabled:false}
  const dialog = page.getByRole('dialog')
  const card = page.getByRole('article')
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
  const main = scope=>scope.getByRole('button',{name:/General · Main destination/})
  const check = (value,description)=>{ if (!value) throw Error(description) }
  const changes=[]
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const req=route.request()
    const {origin,pathname:path}=new URL(req.url())
    if (origin!==base) return route.abort()
    if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state') return route.fulfill({json:state})
    const body=req.postDataJSON()
    changes.push({method:req.method(),path,body})
    if (path==='/api/settings/highlights') {
      state.mainBotId=body.mainBotId
      post.deliveries=[pending(news)]
    } else if (path==='/api/posts/abc') {
      post.highlighted=body.highlighted
      post.deliveries=body.highlighted ? [pending(news),pending(general)] : [pending(news)]
    } else if (path!=='/api/posts') return route.abort()
    return route.fulfill({json:{}})
  })

  await page.goto(base+'/#settings')
  await button('Main destination').click()
  await dialog.getByRole('radio',{name:/General/}).check()
  await dialog.getByText('1 post is affected.').waitFor()
  check(!changes.length,'Saved a destination before confirmation')
  await button('Save main destination').click()
  await dialog.waitFor({state:'hidden'})
  const choice=changes[0]
  check(choice.method==='PATCH' && choice.body.mainBotId==='a' && choice.body.previousMainBotId===null &&
    choice.body.revision===3,'Wrong destination snapshot')
  await page.getByRole('link',{name:'Pipeline',exact:true}).click()
  check(await main(card).isDisabled(),'Ordinary post exposed main delivery')
  await button('Highlight post',card).click()
  await button('Remove highlight',card).waitFor()
  check(changes[1].body.mainRevision===3 && changes[1].body.highlighted===true &&
    await main(card).getAttribute('aria-pressed')==='true','Highlight did not select the main channel')
  await button('Remove highlight',card).click()
  await button('Highlight post',card).waitFor()
  check(await main(card).isDisabled() && await button('Discord · News',card).getAttribute('aria-pressed')==='true',
    'Removing the highlight changed other choices')

  await page.setViewportSize({width:360,height:780})
  await button('Add post').click()
  const mark=dialog.getByRole('checkbox',{name:'Highlight',exact:true})
  check(!await mark.isChecked() && await main(dialog).isDisabled(),'Add started with main selected')
  await dialog.getByLabel('Links',{exact:true}).fill('https://example.org/highlight')
  await mark.check()
  check(await main(dialog).getAttribute('aria-pressed')==='true','Highlight omitted the main route')
  check(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth),'Mobile dialog overflow')
  general.revision++
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await button('Clear highlight and review').waitFor()
  check(await button('Add post',dialog).isDisabled(),'Stale highlight could be submitted')
  await button('Clear highlight and review').click()
  await mark.check()
  await button('Add post',dialog).click()
  await dialog.waitFor({state:'hidden'})
  const {body}=changes.at(-1)
  check(body.highlighted && body.mainRevision===4 && body.targets.sort().join()==='a,b','Wrong selection on save')

  state.user.admin=false
  state.canHighlight=false
  state.mainBotId=null
  state.bots=[news]
  await page.reload()
  await card.waitFor()
  check(!await button('Highlight post',card).count(),'Member without access can mark a highlight')
  await page.getByRole('link',{name:'Settings',exact:true}).click()
  await page.getByRole('heading',{name:'Destinations'}).waitFor()
  check(!await button('Main destination').count(),'Member can choose a main destination')
  return 'Highlight settings, toggles, mobile add, stale selection and member access passed.'
}
