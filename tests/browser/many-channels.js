// Run after building the portal, in a fresh Playwright CLI session.
// All traffic is intercepted. Only a synthetic default setting may be saved.
async page=>{
 const origin='https://directory.invalid',errors=[],writes=[]
 const all=Array.from({length:120},(_,i)=>{
   const discord=i<75
   const group=i===0?'General':i===1?'Town hall':i===74?'highlights-'+('very-long-with-no-natural-breaks').repeat(4):i===55||i===57?'Weekly notes':(discord?'Updates ':'Forum · Topic ')+(i+200)
   return {id:String(i+1).padStart(36,'0'),name:discord?'Community':'News bot',
     accountId:discord?'discord':'telegram',revision:i%5,accountRevision:0,platform:discord?'discord':'telegram',
     target:discord?String(BigInt('852673483753604417')+BigInt(i)):'-100502',group,
     threadId:discord?null:i+200,dailyLimit:i===0?3:null,sentToday:i===0?2:0}
 })
 const state={user:{id:'owner',username:'Owner',admin:true},deliveryEnabled:false,paused:false,
   mainBotId:all[0].id,canHighlight:true,channelPlan:{today:'2026-12-30',timeZone:'UTC',entries:[]},
   captureDefaults:null,users:[{id:'owner',username:'Owner',admin:true},{id:'m',username:'Editor',admin:false,botIds:[all[2].id]}],
   bots:all,defaultRevisions:Object.fromEntries(all.slice(1).map(b=>[b.id,b.revision])),posts:[],buffer:5,limitTimeZone:'UTC'}
 const check=(ok,label)=>{if(!ok)throw Error(label)}
 page.on('pageerror',err=>errors.push(err.message))
 page.setDefaultTimeout(6000)
 await page.route('**/*',route=>{
   const req=route.request(),{origin:from,pathname}=new URL(req.url())
   if(from===origin && req.method()==='GET'){
     if(pathname==='/'||pathname.startsWith('/assets/')||pathname==='/relay.svg')return route.fulfill({path:'dist'+(pathname==='/'?'/index.html':pathname)})
     if(pathname==='/api/state')return route.fulfill({json:state})
   }
   if(from===origin && req.method()==='PATCH' && pathname==='/api/settings/default-destinations'){
      const body=req.postDataJSON()
      writes.push(body)
      state.captureDefaults=body.targets
      return route.fulfill({json:{}})
   }
   errors.push(req.method()+' '+pathname);return route.abort()
 })
 const box=page.getByRole('dialog')
 const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true}).first()
 const search=(name,scope=box)=>scope.getByRole('searchbox',{name,exact:true})
 const formFits=()=>box.evaluate(el=>[el,...el.querySelectorAll('.access-options,.limit-list,.destination-search')].every(x=>x.scrollWidth<=x.clientWidth+1))
 const close=()=>button('Cancel',box).click()
 await page.setViewportSize({width:360,height:780})
 await page.goto(origin+'/#settings')
 const saved=search('Search saved destinations',page)
 await saved.fill('Weekly notes')
 const first='Weekly notes · …000056', second='Weekly notes · …000058'
 await button('Upcoming deliveries for '+first).waitFor()
 await button('Upcoming deliveries for '+second).waitFor()
 await saved.fill('000058')
 check(!await button('Upcoming deliveries for '+first).count() && await button('Upcoming deliveries for '+second).count()===1,
   'Same-name channels with an identical Relay ID prefix are ambiguous')
 await button('Upcoming deliveries for '+second).click()
 await box.getByText('Discord · '+second,{exact:true}).waitFor()
 await button('Set daily limit',box).click()
 await box.getByRole('heading',{name:'Channel limits'}).waitFor()
 check(await page.evaluate(value=>document.activeElement.getAttribute('aria-label')?.includes(value),second),
   'Selected same-name channel did not receive focus')
 await close()
 await saved.fill('Topic 312')
 await button('Find topics for Forum · Topic 312').waitFor()
 check(await page.getByRole('button',{name:/Upcoming deliveries for/}).count()===1,'Wrong topic matches')
 await saved.fill(all[74].target)
 check(await page.getByRole('button',{name:/Upcoming deliveries for/}).count()===1,'Wrong channel ID matches')
 check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Long saved names overflow')
 await button('Upcoming deliveries for '+all[74].group).click()
 check(await formFits(),'Channel detail overflow')
 await button('Set daily limit',box).click()
 await box.getByRole('heading',{name:'Channel limits'}).waitFor()
 check(await formFits(),'Channel limits overflow')
 check(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')?.includes('highlights-')),'Limit focus lost')
 await search('Search connected destinations').fill('General')
 const main=box.getByRole('spinbutton',{name:/General/})
 await main.fill('1')
 await box.getByText('No more sends today with this limit.').waitFor()
 await search('Search connected destinations').fill('312')
 check(await box.getByRole('spinbutton').count()===2,'Edited limit lost')
 await close()
 await button('Main destination').click()
 await search('Search main destinations').fill('312')
 check(await box.getByRole('radio').count()===3 && await formFits(),'Main search lost current selection or overflowed')
 await close()
 await button('Default destinations').click()
 await box.getByRole('radio',{name:/^Only channels I choose/}).check()
 await button('Clear all',box).click()
 await search('Search default destinations').fill('Town hall')
 await button('Select shown',box).click()
 await search('Search default destinations').fill('Topic 312')
 await button('Select shown',box).click()
 await box.getByText('117 channels will start unselected.',{exact:true}).click()
 check(await formFits(),'Default summary overflow')
 await button('Save my defaults',box).click()
 await box.waitFor({state:'hidden'})
 check(writes.length===1 && writes[0].targets.join()===[all[1].id,all[112].id].join() &&
   Object.keys(writes[0].revisions).length===119,'Incorrect default selection for large list')
 state.user={id:'m',username:'Editor',admin:false}
 state.bots=[...all.slice(1,9),all[55],all[57]].map(({id,platform,group})=>({id,platform,group}))
 state.captureDefaults=[all[2].id]
 state.defaultRevisions=Object.fromEntries([...all.slice(1,9),all[55],all[57]].map(b=>[b.id,b.revision]))
 state.mainBotId=null
 state.canHighlight=false
 state.users=[]
 await page.reload()
 await saved.fill(all[2].target)
 check(!await page.getByText('Discord · '+all[2].group,{exact:true}).count(),'Matched a hidden channel ID')
 await saved.fill('Weekly notes')
 await page.getByText('Discord · '+first,{exact:true}).waitFor()
 await page.getByText('Discord · '+second,{exact:true}).waitFor()
 await saved.fill('#UPDATES 202')
 await page.getByText('Discord · Updates 202',{exact:true}).waitFor()
 check(!await button('Channel limits').count() && !await button('Main destination').count(),'Member sees owner controls')
 await button('Default destinations').click()
 await search('Search default destinations').fill('Updates 203')
 check(await box.getByRole('checkbox').count()===1 && await formFits(),'Member list failed')
 check(!errors.length,'unexpected requests or client errors '+errors.join())
 return '120 destinations, duplicate names and prefixes, 360px layout, long names, grant isolation, and one reviewed two-channel preference passed.'
}
