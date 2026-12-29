// Use run-code --filename tests/browser/offline.js in a fresh browser against
// a disposable offline instance on 3932. This exercises the built UI and API.
async page => {
  const base = 'http://127.0.0.1:3932'
  const allowed = new Set()
  const blocked = []
  const check = (ok,message)=>{ if (!ok) throw Error(message) }
  page.setDefaultTimeout(5000)
  await page.route('**/*',route=>{
    const req = route.request()
    const {origin,pathname} = new URL(req.url())
    const headers = req.headers()
    if (origin!==base || headers.authorization || headers.cookie ||
        (req.method()!=='GET' && !allowed.has(req.method()+' '+pathname))) {
      blocked.push(req.method())
      return route.abort()
    }
    return route.continue()
  })

  // Read the API first, before loading any client that might start a login.
  const initial = await (await page.goto(base+'/api/state')).json()
  check(initial.offline===true && initial.demo===false && initial.deliveryEnabled===false &&
    initial.user?.admin===true,'Expected a fresh, delivery-disabled offline workspace')
  const channel = (state,target)=>state.bots.find(b=>b.platform==='discord' && b.target===target)
  const general = channel(initial,'101')
  const regular = channel(initial,'102')
  const post = initial.posts.find(p=>p.state==='queued' && !p.highlighted && p.canManage && p.text)
  check(general && regular && initial.mainBotId===general.id && post,'Missing offline fixtures')
  check(!channel(initial,'103') && !channel(initial,'104'),'Restart the disposable offline instance for a clean test')
  allowed.add('POST /api/bots/'+general.id+'/discover')
  allowed.add('POST /api/bots/'+general.id+'/add')
  allowed.add('PATCH /api/posts/'+post.id)

  const state = ()=>page.evaluate(async ()=>(await fetch('/api/state',{cache:'no-store',credentials:'omit'})).json())
  const dialog = page.getByRole('dialog')
  const button = (name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const main = scope=>scope.getByRole('button',{name:/general · Main destination/i})
  const pressed = async node=>(await node.getAttribute('aria-pressed'))==='true'
  await page.goto(base+'/#settings')
  await button('Main destination').click()
  check(await dialog.getByRole('radio',{name:/general/i}).isChecked(),'General is not shown as main')
  await button('Cancel',dialog).click()
  await button('Find channels for general').click()
  for (const name of [/announcements/i,/design/i]) await dialog.getByRole('checkbox',{name}).check()
  await button('Add 2 channels',dialog).click()
  await dialog.waitFor({state:'hidden'})
  await page.reload()
  for (const name of ['announcements','design']) await button('Edit destination '+name).waitFor()
  const saved = await state()
  check(['103','104'].every(id=>channel(saved,id)?.accountId===general.accountId),'Channels were not saved to the original bot')

  await page.getByRole('link',{name:'Pipeline',exact:true}).click()
  const card = page.getByRole('article').filter({hasText:post.text})
  check(await main(card).isDisabled() && !await pressed(main(card)),'Ordinary posts can target the main channel')
  for (const marked of [true,false]) {
    await button(marked ? 'Highlight post' : 'Remove highlight',card).click()
    await button(marked ? 'Remove highlight' : 'Highlight post',card).waitFor()
    const updated = (await state()).posts.find(p=>p.id===post.id)
    const expected = post.deliveries.map(d=>d.botId)
    if (marked) expected.push(general.id)
    check(updated.highlighted===marked && await pressed(main(card))===marked &&
      updated.deliveries.map(d=>d.botId).sort().join()===expected.sort().join(),'Highlight routing or existing selection changed unexpectedly')
  }
  await button('Add post').first().click()
  const mark = dialog.getByRole('checkbox',{name:'Highlight',exact:true})
  const other = button('Discord · bot-posts',dialog)
  check(!await mark.isChecked() && await main(dialog).isDisabled() && await pressed(other),'Incorrect new post defaults')
  await mark.check()
  check(await pressed(main(dialog)) && await pressed(other),'Highlight did not preserve regular destinations')
  await mark.uncheck()
  check(!await pressed(main(dialog)) && await main(dialog).isDisabled() && await pressed(other),'Main stayed active after unmarking')
  await button('Cancel',dialog).click()
  check(!blocked.length,'Unexpected request was blocked')
  return 'Offline app passed discovery, multi-add, reload, queued highlight routing and new post controls.'
}
