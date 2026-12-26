// Nonpersistent Chromium UI fixture. All requests are intercepted. No server,
// real password, reset link, password vault or message provider is involved.
async page => {
  const base = 'https://passwords.invalid'
  const token = 'R'.repeat(43)
  const owner = {id:'owner',username:'Owner',admin:true}
  const member = {id:'member',username:'Editor',admin:false,botIds:['a']}
  const bot = {id:'a',platform:'discord',name:'Bot',group:'Gallery',target:'1'}
  const failed = (id,handle) => ({id,url:'https://x.com/'+handle+'/status/'+id,handle,authorName:handle,avatarUrl:'',text:'Post '+id,
    state:'failed',canManage:true,deliveries:[{botId:'a',platform:'discord',group:'Gallery',status:'failed',error:'Missing access'}]})
  const queued = {...failed('q','queued'),state:'queued',createdAt:0,scheduledAt:Date.now()+3600000,
    deliveries:[{botId:'a',platform:'discord',group:'Gallery',status:'pending',revision:0}]}
  const state = {user:owner,users:[owner,member],bots:[bot],posts:[failed('0','early')],invites:[],resets:[],activity:{events:[],next:null},deliveryEnabled:true,buffer:5,paused:false}
  const sent = []
  const unexpected = []
  let online = true
  const check = (ok,message) => { if (!ok) throw new Error(message) }
  page.setDefaultTimeout(5000)
  // Keep the board clear of the notifications stacked at the bottom.
  await page.setViewportSize({width:1280,height:1100})
  await page.route('**/*',async route=>{
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
    if (url.origin===base) {
      if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
      if (path==='/api/state') return online ? route.fulfill({json:state}) : route.abort()
      const body = request.postDataJSON()
      sent.push(method+' '+path)
      if (path==='/api/password' && method==='POST') {
        if (body.currentPassword!=='fixture-current') return route.fulfill({status:401,json:{error:'Your current password is incorrect.'}})
        if (body.newPassword!=='fixture-renewed') unexpected.push('incorrect new password')
        return route.fulfill({json:{}})
      }
      if (path==='/api/users/member/reset' && method==='POST') {
        state.resets = [{id:'r1',userId:'member',createdAt:Date.now(),expiresAt:Date.now()+86400000}]
        return route.fulfill({json:{id:'r1',token,expiresAt:state.resets[0].expiresAt}})
      }
      if (path==='/api/users/member/reset' && method==='DELETE') {
        state.resets = []
        return route.fulfill({json:{}})
      }
      if (path==='/api/posts/q/send-now' && method==='POST') {
        state.posts = [failed('1','studio'),{...failed('q','queued'),deliveries:[{...queued.deliveries[0],status:'failed',error:'Missing access'}]}]
        return route.fulfill({status:502,json:{error:'Discord rejected the message.'}})
      }
      if (path==='/api/password-reset/redeem' && method==='POST') {
        if (body.token!==token) return route.fulfill({status:410,json:{error:'This reset link is invalid or has expired.'}})
        if (body.password!=='fixture-renewed') unexpected.push('incorrect reset password')
        Object.assign(state,{user:member,users:undefined,resets:undefined,activity:undefined})
        return route.fulfill({json:{}})
      }
    }
    unexpected.push('unexpected request '+method+' '+url.pathname)
    return route.abort()
  })
  const dialog = page.getByRole('dialog')
  const button = (scope,name) => scope.getByRole('button',{name,exact:true})
  const toasts = page.locator('[data-sonner-toaster]')
  const refresh = async () => {
    const response = page.waitForResponse(base+'/api/state').catch(()=>{})
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await response
  }

  await page.goto(base+'/#settings')
  await page.getByRole('heading',{name:'Your account'}).waitFor()
  check(!await toasts.getByText(/Delivery failed/).count(),'a failure from before this visit was announced')
  await button(page,'Change password').click()
  check(await dialog.locator('input[autocomplete=username]').inputValue()==='Owner','username hint missing')
  await dialog.getByLabel('Current password').fill('fixture-wrong')
  await dialog.getByLabel(/^New password/).fill('fixture-renewed')
  await dialog.getByLabel('Confirm new password').fill('fixture-other')
  await button(dialog,'Change password').click()
  await dialog.getByText('The new passwords don’t match.').waitFor()
  check(!sent.length,'mismatched passwords were sent')
  await dialog.getByLabel('Confirm new password').fill('fixture-renewed')
  await button(dialog,'Change password').click()
  await dialog.getByText('Your current password is incorrect.').waitFor()
  await dialog.getByLabel('Current password').fill('fixture-current')
  await button(dialog,'Change password').click()
  await toasts.getByText('Password changed. Other sessions were signed out.').waitFor()
  check(!await dialog.count(),'password dialog stayed open')

  await button(page,'Reset password for Editor').click()
  await button(dialog,'Create reset link').click()
  const field = dialog.getByRole('textbox',{name:'Password reset link'})
  await field.waitFor()
  check(await field.inputValue()===base+'/#reset='+token,'incorrect reset URL')
  await dialog.getByText(/works once and expires in 24 hours/).waitFor()
  await button(dialog,'Done').click()
  await page.getByText(/Password reset link active until/).waitFor()
  await button(page,'Revoke password reset link for Editor').click()
  await button(dialog,'Revoke').click()
  await toasts.getByText('Changes saved').waitFor()
  check(!await page.getByText(/Password reset link active/).count(),'revoked link still shown')

  state.posts = [failed('1','studio')]
  await refresh()
  const alert = toasts.locator('[data-sonner-toast]',{hasText:'Delivery failed · @studio'})
  await alert.getByText('Gallery · Missing access').waitFor()
  await button(alert,'Review').click()
  await page.waitForURL(base+'/#pipeline')
  await page.waitForFunction(()=>document.activeElement?.id==='needs-attention')
  await refresh()
  check(await toasts.getByText(/Delivery failed/).count()<=1,'an unchanged failure was announced again')
  state.posts = [failed('1','studio'),queued]
  await refresh()
  await button(page.locator('article',{hasText:'Post q'}),'Send now').click()
  await button(dialog,'Send now').click()
  await toasts.getByText('Discord rejected the message.').waitFor()
  await refresh()
  check(!await toasts.getByText('Delivery failed · @queued').count(),'a Send now failure was announced twice')
  state.posts = [failed('1','studio'),failed('2','a'),failed('3','b'),failed('4','c')]
  await refresh()
  await toasts.getByText('3 posts need attention').waitFor()

  online = false
  await refresh()
  await toasts.getByText('Connection lost. Retrying…').waitFor()
  online = true
  await refresh()
  await toasts.getByText('Connection lost. Retrying…').waitFor({state:'detached'})

  Object.assign(state,{user:null,posts:[]})
  await page.goto(base+'/#pipeline')
  await page.getByText('Forgot your password?').click()
  await page.getByText(/Ask the workspace owner for a reset link/).waitFor()

  await page.goto(base+'/#reset='+'X'.repeat(43))
  await page.reload()
  await page.getByRole('heading',{name:'Reset your password'}).waitFor()
  check(await page.title()==='Relay · Reset password','incorrect title')
  await page.getByLabel(/^New password/).fill('fixture-renewed')
  await page.getByLabel('Confirm new password').fill('fixture-renewed')
  await button(page,'Set new password').click()
  await page.getByText('This reset link is invalid or has expired.').waitFor()
  await page.goto(base+'/#reset='+token)
  await page.getByLabel(/^New password/).fill('fixture-renewed')
  await page.getByLabel('Confirm new password').fill('fixture-renewed')
  await button(page,'Set new password').click()
  await page.waitForURL(base+'/#pipeline')
  await toasts.getByText('Password reset. You’re signed in.').waitFor()
  await page.getByRole('heading',{name:'Pipeline'}).waitFor()

  state.demo = true
  await page.goto(base+'/#settings')
  await refresh()
  await page.getByText('The demo account password can’t be changed.').waitFor()
  check(await button(page,'Change password').isDisabled(),'demo password change enabled')
  check(!unexpected.length,'Unexpected fixture requests: '+unexpected.join('; '))
  return 'Password change, reset links, reset redemption, failure alerts, offline notice and demo guard passed.'
}
