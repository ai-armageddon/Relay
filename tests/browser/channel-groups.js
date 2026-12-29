// Run with a built dist/ in a fresh Playwright CLI session. Intercept every
// request, including server identification, on a synthetic owner workspace.
async page=>{
  const origin='https://channel-groups.invalid'
  const discord=(id,target,group,accountId,guildId,guildName)=>({
    id,target,group,accountId,guildId,guildName,platform:'discord',name:accountId==='bot1'?'Relay':'Publisher',
    revision:1,accountRevision:2,dailyLimit:group==='general'?3:null,sentToday:1
  })
  const telegram={id:'tg',target:'-200',group:'Community',platform:'telegram',name:'Courier',revision:0,sentToday:2,dailyLimit:10}
  const bots=[
    discord('a','101','general','bot1','1001','North Studio'),telegram,
    discord('b','201','updates','bot1','1002','South Studio'),
    discord('c','102','news','bot2','1001','North Studio'),
    discord('d','301','projects','bot2',null,null),
    discord('e','103','events','bot1','1001','North Studio')
  ]
  const state={user:{id:'owner',username:'Owner',admin:true},bots,posts:[],users:[],mainBotId:'a',
    buffer:5,deliveryEnabled:false,limitTimeZone:'UTC'}
  const writes=[],errors=[]
  const dialog=page.getByRole('dialog')
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  const field=id=>dialog.locator('#limit-'+id)
  const search=dialog.getByRole('searchbox',{name:'Search connected destinations'})
  const check=(ok,label)=>{ if (!ok) throw Error(label) }
  const headings=()=>dialog.locator('.limit-group h3').allTextContents()
  const ids=()=>dialog.getByRole('spinbutton').evaluateAll(nodes=>nodes.map(n=>n.id.slice(6)).join())
  const fits=()=>dialog.evaluate(el=>{
    const list=el.querySelector('.limit-list')
    const bounds=list.getBoundingClientRect()
    const save=el.querySelector('button[type=submit]').getBoundingClientRect()
    return bounds.bottom<=list.nextElementSibling.getBoundingClientRect().top && bounds.height>150 &&
      save.top>=bounds.bottom && save.bottom<=el.getBoundingClientRect().bottom &&
      [el,...el.querySelectorAll('.limit-list,.limit-group,.limit-row')].every(n=>n.scrollWidth<=n.clientWidth+1)
  })
  page.setDefaultTimeout(6000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const r=route.request(),{origin:base,pathname:path}=new URL(r.url())
    if (base===origin && r.method()==='GET') {
      if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
      if (path==='/api/state') return route.fulfill({json:state})
    }
    if (base===origin && path==='/api/bots/d/server' && r.method()==='POST') {
      writes.push(r.postDataJSON())
      // A same-name server with a different ID must remain separate.
      const found={guildId:'1003',guildName:'North Studio'}
      Object.assign(bots[4],found)
      return route.fulfill({json:found})
    }
    if (base===origin && path==='/api/settings/channel-limits' && r.method()==='PATCH') {
      writes.push(r.postDataJSON())
      return route.fulfill({json:{}})
    }
    errors.push(r.method()+' '+path)
    return route.abort()
  })
  await page.goto(origin+'/#settings')
  await button('Channel limits').click()
  await dialog.getByRole('heading',{name:'North Studio',exact:true}).waitFor()
  check((await headings()).join()==='North Studio,South Studio,Discord channels,Telegram','Wrong section order')
  check(await ids()==='a,c,e,b,d,tg' && !writes.length,'Incorrect initial order or implicit lookup')
  check(await fits(),'The channel list overlaps the form or hides the save button')
  await field('d').fill('6')
  await button('Look up server on Discord').click()
  await dialog.getByText('Discord server · 1003',{exact:true}).waitFor()
  check(await field('d').inputValue()==='6' && writes.length===1 && writes[0].revision===1 &&
    writes[0].accountRevision===2 && Object.keys(writes[0]).length===2,'Lookup changed a limit or sent private data')
  check((await headings()).join()==='North Studio,South Studio,North Studio,Telegram','Same-name servers were merged')
  await search.fill('1001')
  check(await ids()==='a,c,e,d','Search lost a channel or a pending edit')
  await search.fill('')
  await page.setViewportSize({width:360,height:780})
  check(await fits(),'Mobile group overflow')
  await field('c').fill('20')
  await field('tg').fill('15')
  await button('Save limits').click()
  await dialog.waitFor({state:'hidden'})
  const saved=writes[1]?.limits
  check(writes.length===2 && saved?.length===bots.length && !errors.length,'Unexpected requests')
  const changes={c:20,d:6,tg:15}
  for(const bot of bots) {
    const row=saved.find(r=>r.id===bot.id)
    check(row && row.limit===(changes[bot.id]??bot.dailyLimit) && row.previousLimit===bot.dailyLimit &&
      row.revision===bot.revision,'Wrong limit for '+bot.id)
  }
  return 'Interleaved providers, multiple bots and servers, explicit legacy lookup, draft preservation, filtering, mobile width and saved IDs passed.'
}
