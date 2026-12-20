// Run in a fresh Chromium session using the same staged files as access.js.
// Every request, including all mutation requests, is intercepted locally.
async page => {
  const files = 'output/playwright/access/dist'
  const base = 'https://management.invalid'
  const assert = (condition,reason) => { if (!condition) throw new Error(reason) }
  const role = (scope,name) => scope.getByRole('button',{name,exact:true})
  const dialog = page.getByRole('dialog')
  const field = label => dialog.getByLabel(label,{exact:true})
  const records = []
  const common = {accountRevision:0,revision:0,threadId:null}
  const first = {...common,id:'one',platform:'discord',accountId:'a',name:'Studio',group:'News',target:'101'}
  const other = {...first,id:'two',accountId:'b',name:'Clips',target:'202'}
  const parent = {...common,id:'three',platform:'telegram',accountId:'c',name:'Team',group:'Club',target:'-201'}
  const topic = {...parent,id:'four',group:'Club · Topic 42',threadId:42,revision:2}
  const post = {id:'ab',handle:'example',authorName:'Example',text:'Mock-only queue entry',state:'queued',canManage:true,
    avatarUrl:'',url:'https://x.com/example/status/1',scheduledAt:Date.now()+3600000,createdAt:Date.now()-60000,
    deliveries:[{botId:'four',revision:2,status:'pending'}]}
  const state = {user:{id:'fixture',username:'Example',admin:true},deliveryEnabled:false,manualOnly:false,paused:false,
    bots:[first,other,parent,topic],users:[],posts:[post],buffer:5}
  page.setDefaultTimeout(4000)
  await page.route('**/*',async route=>{
    const req=route.request()
    if(!req.url().startsWith(base+'/')) return route.abort()
    const path=req.url().slice(base.length)
    if(path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:files+(path==='/'?'/index.html':path)})
    }
    if(path==='/api/state') return route.fulfill({json:state})
    const body = req.postDataJSON()
    if (Object.hasOwn(body,'token')) return route.abort()
    records.push({path,method:req.method(),body})
    if(path==='/api/bots/check') return route.fulfill({json:{target:'-201',threadId:85,group:'Club · Topic 85'}})
    if(path==='/api/posts/ab/send-now') return route.fulfill({json:{state:'sent'}})
    if (path==='/api/bots/four' || path==='/api/bot-accounts/a') return route.fulfill({json:{}})
    return route.abort()
  })
  await page.goto(base+'/#settings')
  await role(page,'Edit account Studio').click()
  assert(await field('Replacement bot token (optional)').inputValue()==='','replacement must be empty')
  await field('Account name').fill('Local label')
  await role(dialog,'Save account').click()
  await dialog.waitFor({state:'hidden'})
  assert(records.length===1 && records[0].path==='/api/bot-accounts/a' && records[0].body.name==='Local label','rename')
  await role(page.getByRole('group',{name:'Discord · Clips'}),'Add channel').click()
  assert(await dialog.locator('.bot-secret').count()===0,'reused account requested a token')
  await role(dialog,'Cancel').click()
  await role(page,'Add chat').click()
  await field('Group or channel').fill('https://t.me/example_group/85/123')
  await role(dialog,'Check destination').click()
  await dialog.getByText('Club · Topic 85',{exact:true}).waitFor()
  assert(records.at(-1).body.accountId==='c','wrong Telegram account')
  await role(dialog,'Cancel').click()
  await role(page,'Edit destination Club · Topic 42').click()
  assert(await field('Topic ID (optional)').inputValue()==='42','previous topic missing')
  await field('Topic ID (optional)').fill('85')
  await role(dialog,'Check destination').click()
  await role(dialog,'Save destination').click()
  await dialog.waitFor({state:'hidden'})
  assert(records.at(-1).body.threadId===85 && records.at(-1).path==='/api/bots/four','topic confirmation')
  await page.getByRole('link',{name:'Pipeline',exact:true}).click()
  const card=page.getByRole('article')
  await card.waitFor()
  for(const name of ['Discord · Studio · News','Discord · Clips · News','Telegram · Club','Telegram · Club · Topic 42']) {
    const pressed=await role(card,name).getAttribute('aria-pressed')
    assert(pressed===String(name.endsWith('42')),'incorrect independent selection')
  }
  const now=role(card,'Send now')
  assert(await now.isDisabled(),'disabled delivery was enabled')
  state.deliveryEnabled=true
  state.manualOnly=true
  await page.reload()
  await now.click()
  await dialog.getByText('Telegram · Club · Topic 42',{exact:true}).waitFor()
  assert(records.length===4,'opening confirmation performed a write')
  await role(dialog,'Cancel').click()
  await page.setViewportSize({width:375,height:820})
  await now.click()
  assert(await dialog.evaluate(e=>e.clientWidth===e.scrollWidth),'mobile overflow')
  await role(dialog,'Send now').click()
  await dialog.waitFor({state:'hidden'})
  const sent=records.filter(r=>r.path.endsWith('/send-now'))
  assert(sent.length===1 && sent[0].body.targets.join(',')==='four' && sent[0].body.revisions.four===2,'wrong or duplicate mock dispatch')
  state.user.admin=false
  await page.reload()
  await card.waitFor()
  assert(await now.count()===0,'manual-only member action visible')
  return 'Mocked UI passed: multi-account reuse, rename, topic edit, route labels, independent selections, disabled/manual mode and one confirmed action'
}
