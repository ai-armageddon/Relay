// Nonpersistent Chromium UI fixture. All requests are intercepted. No server,
// real invitations, password vault, or message provider is involved.
async page => {
  const root = 'output/playwright/invites/dist'
  const base = 'https://invite-ui.invalid'
  const token = 'I'.repeat(43)
  const owner = {id:'owner',username:'Owner',admin:true}
  const member = {id:'member',username:'NewMember',admin:false,botIds:['discord-id']}
  const discord = {id:'discord-id',platform:'discord',name:'Mock',group:'Announcements',target:'101'}
  const telegram = {id:'telegram-id',platform:'telegram',name:'Mock',group:'Private updates',target:'-303'}
  const invite = {id:'mock-invitation',createdAt:Date.now(),expiresAt:Date.now()+604800000,botIds:[discord.id]}
  const state = {user:owner,users:[owner],bots:[discord,telegram],posts:[],invites:[],activity:{events:[],next:null},deliveryEnabled:false,buffer:5,paused:false}
  let creates=0, accepts=0
  const unexpected=[]
  page.setDefaultTimeout(5000)
  await page.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url()), path=url.pathname
    if (url.origin===base) {
      if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) return route.fulfill({path:root+(path==='/'?'/index.html':path)})
      if (path==='/api/state') return route.fulfill({json:state})
      if (path==='/api/invites' && request.method()==='POST') {
        const body=request.postDataJSON()
        if (JSON.stringify(body)!==JSON.stringify({botIds:[discord.id]})) unexpected.push('incorrect invite grants')
        creates++
        state.invites=[invite]
        return route.fulfill({json:{id:invite.id,token,expiresAt:invite.expiresAt}})
      }
      if (path==='/api/invites/redeem' && request.method()==='POST') {
        const body=request.postDataJSON()
        if (body.token!==token || body.username!==member.username || body.password!=='fixture-password') unexpected.push('incorrect signup')
        accepts++
        Object.assign(state,{user:member,users:[],bots:[discord],invites:undefined,activity:undefined})
        return route.fulfill({json:{}})
      }
    }
    unexpected.push('unexpected request '+path)
    return route.abort()
  })
  const dialog=page.getByRole('dialog')
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
  await page.goto(base+'/#settings')
  await button(page,'Invite member').click()
  await dialog.getByRole('checkbox',{name:/Announcements/}).check()
  if (await dialog.getByRole('checkbox',{name:/Private updates/}).isChecked()) throw new Error('Telegram unexpectedly granted')
  await button(dialog,'Create invitation').click()
  const field=dialog.getByRole('textbox',{name:'Invitation link'})
  await field.waitFor()
  if (await field.inputValue()!==base+'/#invite='+token) throw new Error('Incorrect invite URL')
  await button(dialog,'Done').click()
  await page.getByText('Pending invitations',{exact:true}).waitFor()
  await page.getByRole('heading',{name:'Team activity'}).waitFor()
  Object.assign(state,{user:null,users:[],bots:[],invites:undefined,activity:undefined})
  await page.goto(base+'/#invite='+token)
  await page.reload()
  await page.getByRole('heading',{name:'Join Relay'}).waitFor()
  await page.getByLabel('Username',{exact:true}).fill(member.username)
  await page.getByLabel('Password',{exact:true}).fill('fixture-password')
  await button(page,'Join workspace').click()
  await page.waitForURL(base+'/#pipeline')
  await page.goto(base+'/#settings')
  await page.getByText('Discord · Announcements',{exact:true}).waitFor()
  if (await page.getByText('Private updates',{exact:false}).count()) throw new Error('Unassigned Telegram visible')
  if (await page.getByRole('heading',{name:'Team activity'}).count() || await button(page,'Invite member').count()) throw new Error('Admin UI visible to member')
  if (creates!==1 || accepts!==1 || unexpected.length) throw new Error('Unexpected fixture requests: '+unexpected.join('; '))
  return 'Invite creation, link, signup, and scoped member interface passed.'
}
