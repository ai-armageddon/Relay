// Run in a fresh, nonpersistent Playwright Chromium context. All traffic is
// intercepted; even the portal's files come from the isolated local build.
async page => {
  const root = 'output/playwright/access/dist'
  const base = 'https://access-test.invalid'
  const fixture = {admin:true, username:'Owner',id:'owner'}
  const editor = {admin:false, username:'Editor',id:'member',botIds:['a']}
  const a = {id:'a',platform:'discord',name:'Bot',group:'Announcements',target:'1'}
  const b = {id:'b',platform:'telegram',name:'Bot',group:'Updates',target:'-2'}
  const state = {user:null,users:[],bots:[],posts:[],deliveryEnabled:true,paused:false,buffer:5}
  const button = (scope,name) => scope.getByRole('button',{name,exact:true})
  const dialog = page.getByRole('dialog')
  const expect = (condition,label) => { if(!condition) throw new Error(label) }
  const unexpected = []
  let checks=0, grants=0
  page.setDefaultTimeout(4000)
  await page.route('**/*', async route=>{
    const request=route.request()
    const path=request.url().slice(base.length)
    if(request.url().startsWith(base+'/')){
      if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
        return route.fulfill({path:root+(path==='/'?'/index.html':path)})
      }
      if (path==='/api/state') return route.fulfill({json:state})
      if (path==='/api/bots/check' && request.method()==='POST') {
        const form=request.postDataJSON()
        if (form.token==='typed-placeholder' && form.target==='demo-id') checks++
        else unexpected.push('unexpected form contents')
        return route.fulfill({json:{group:'Sample destination',target:'demo-id'}})
      }
      if (path==='/api/users/member/access' && request.method()==='PATCH'){
        const ids=request.postDataJSON().botIds
        if (ids.length!==1 || ids[0]!=='b') unexpected.push('incorrect grant')
        editor.botIds=ids
        grants++
        return route.fulfill({json:{}})
      }
    }
    unexpected.push('unexpected network request')
    return route.abort()
  })
  // Simulate a manager looking for the standard login pair with inert labels.
  // No saved password store, browser sign-in or actual login is used.
  async function mockManager() {
    return page.evaluate(()=>{
      const forms = [...document.querySelectorAll('form')].filter(form=>form.querySelector('input[type=password]'))
      for (const form of forms) {
        const user = form.querySelector('input[autocomplete=username],input[type=text],input:not([type])')
        if (user) user.value='fixture-name'
        form.querySelector('input[type=password]').value='fixture-password'
      }
      return forms.length
    })
  }
  await page.goto(base+'/#settings')
  const signIn=page.locator('input[autocomplete=current-password]')
  await signIn.waitFor()
  expect(await mockManager()===1, 'login autofill pair missing')
  expect(await signIn.evaluate(e=>e.value.length>0),'login password autofill missing')
  expect(await page.locator('input[autocomplete=username]').evaluate(e=>e.value.length>0),'login username autofill missing')
  Object.assign(state,{user:fixture,users:[fixture,editor],bots:[a,b]})
  await page.reload()
  await button(page,'Connect bot').click()
  for (const platform of ['Discord','Telegram']) {
    await button(dialog,platform).click()
    const token=dialog.getByLabel('Bot token',{exact:true})
    const dest=dialog.getByLabel(platform==='Discord'?'Channel ID or link':'Group or channel',{exact:true})
    const check=button(dialog,'Check destination')
    expect(await mockManager()===0,'bot dialog looks like login')
    expect(await dialog.locator('form, input[type=password], [type=submit]').count()===0,'unexpected sign-in controls')
    expect(await token.evaluate(e=>getComputedStyle(e).webkitTextSecurity==='disc'),'token is not masked')
    for (const field of [token,dest]) {
      expect(await field.evaluate(e=>!e.value && !e.name && e.autocomplete==='off'),'unsafe initial field')
      await field.focus()
      await field.evaluate(e=>{
        e.value='mock-autofill'
        e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertReplacementText'}))
      })
      expect(await field.evaluate(e=>!e.value),'unexpected replacement accepted')
    }
    expect(await check.isDisabled(),'automatic fill enabled verification')
    await token.fill('typed-placeholder')
    await dest.fill('demo-id')
    expect(await check.isEnabled(),'manual entry failed')
    await token.evaluate(e=>{e.value='silent-overwrite'})
    await check.click()
    expect(await check.isDisabled() && await token.evaluate(e=>!e.value),'silent replacement accepted')
    await token.fill('typed-placeholder')
    await check.click()
    await dialog.getByText('Sample destination',{exact:true}).waitFor()
    await dest.evaluate(e=>{e.value='silent-overwrite'})
    await button(dialog,'Connect bot').click()
    await check.waitFor()
    expect(await check.isDisabled(),'stale confirmation accepted')
  }
  await button(dialog,'Cancel').click()
  expect(checks===2 && !unexpected.length,'provider checks should require deliberate manual entry')
  await button(page,'Edit access for Editor').click()
  const first=dialog.getByRole('checkbox',{name:/Announcements/})
  const second=dialog.getByRole('checkbox',{name:/Updates/})
  expect(await first.isChecked() && !await second.isChecked(),'wrong member access')
  await first.uncheck()
  await second.check()
  await dialog.getByRole('status').waitFor()
  await button(dialog,'Save access').click()
  await dialog.waitFor({state:'hidden'})
  expect(grants===1,'grant change missing')
  await button(page,'Add login').click()
  expect(await dialog.locator('input[type=checkbox]:checked').count()===0,'new login should have no grants')
  await button(dialog,'Cancel').click()

  Object.assign(state,{user:editor,users:[],bots:[{id:'a',platform:'discord',group:'Announcements'}]})
  await page.reload()
  await page.getByText('Destinations',{exact:true}).waitFor()
  expect(await page.getByRole('button',{name:/Connect bot|Add login|Edit access/}).count()===0,'admin controls shown to member')
  expect(await page.getByText(/Telegram|Updates/).count()===0,'unassigned destination displayed')
  const shared={id:'p',url:'https://x.com/example/status/1',text:'Mixed post',authorName:'Example',handle:'example',avatarUrl:'',state:'queued',scheduledAt:Date.now()+900000,canManage:false,deliveries:[{botId:'a',status:'pending'}]}
  state.posts=[shared,{...shared,id:'s',text:'Editable post',canManage:true}]
  await page.goto(base+'/')
  await page.reload()
  const mixed=page.getByRole('article').filter({hasText:'Mixed post'})
  await mixed.waitFor()
  expect(await button(mixed,'Discord · Announcements').isEnabled(),'allowed destination blocked')
  expect(await mixed.getAttribute('draggable')==='false','mixed post is draggable')
  await button(mixed,'Post options').click()
  expect(await mixed.getByText(/Remove|Change schedule|Move to On hold/).count()===0,'mixed post controls exposed')
  await page.keyboard.press('Escape')
  expect(await page.getByRole('button',{name:/pipeline|buffer/i}).count()===0,'global settings available')
  await page.getByRole('article').filter({hasText:'Editable post'}).getByTitle('Change schedule').click()
  await dialog.waitFor()
  state.bots=[]
  state.posts=[]
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await dialog.waitFor({state:'hidden'})
  await page.getByText(/No destinations assigned/).waitFor()
  expect(!unexpected.length,'unexpected requests during role tests')
  return 'Chromium fixture passed: login pair, both provider dialogs, autofill guard, explicit check, permissions editor, scoped board and stale-modal cleanup.'
}
