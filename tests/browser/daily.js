// Playwright CLI run-code fixture. Use a fresh browser and the local Vite build.
// All requests are intercepted, including an extension capture during polling.
async page => {
  const base = 'https://schedule.invalid'
  const user = {id:'a',username:'Alex',admin:true}
  const bots = [{id:'a',platform:'discord',group:'Studio',name:'Sample',target:'123'}]
  const state = {user,bots,buffer:5,deliveryEnabled:true,posts:[],daily:null}
  const at = Date.UTC(2027,0,1,9)
  function plan(n) {
    state.posts = Array.from({length:n},(_,i)=>({
      id:String(i),state:'queued',canManage:true,authorName:'Writer '+(i+1),avatarUrl:'',handle:'writer',text:'Entry '+i,
      url:'https://x.com/writer/status/'+(i+1),scheduledAt:at+Math.round(i*720/(n-1))*60000,
      deliveries:[{botId:'a',platform:'discord',group:'Studio',status:'pending'}],
    }))
  }
  plan(3)
  const button = name=>page.getByRole('button',{name,exact:true})
  const dialog = page.getByRole('dialog')
  const track = page.getByRole('slider')
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  page.setDefaultTimeout(5000)
  await page.route('**/*',route=>{
    const request = route.request(), url = new URL(request.url())
    if (url.origin!==base) return route.abort()
    const path = url.pathname
    if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state') return route.fulfill({json:state})
    if (path==='/api/settings' && request.method()==='PATCH') {
      Object.assign(state,request.postDataJSON())
      return route.fulfill({json:{}})
    }
    if (path==='/api/posts/0' && request.method()==='PATCH' && request.postDataJSON().unpair===true) {
      plan(2)
      return route.fulfill({json:{}})
    }
    return route.abort()
  })
  await page.goto(base+'/#pipeline')
  await button('Spread over day').click()
  await dialog.getByLabel('Start',{exact:true}).fill('09:00')
  const end = dialog.getByLabel('End',{exact:true})
  await end.fill('08:00')
  check(await button('Save schedule').isDisabled(),'Accepted a backwards schedule')
  await end.fill('21:00')
  await dialog.getByRole('combobox').selectOption('UTC')
  await button('Save schedule').click()
  await track.waitFor()
  check(state.daily.start==='09:00' && state.daily.end==='21:00' && state.daily.timeZone==='UTC','Window not saved')
  await track.press('ArrowRight')
  check(await track.getAttribute('aria-valuetext')==='3:00 PM · Writer 2','Wrong selected slot')
  plan(4)
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await page.getByText('4 automatic posts').waitFor()
  check(await track.getAttribute('aria-valuetext')==='1:00 PM · Writer 2','Reflow did not update selected post')
  await button('Next post').click()
  await page.getByTitle('View post preview').click()
  await dialog.getByText('Entry 2').waitFor()
  await button('Close').click()
  await page.setViewportSize({width:360,height:780})
  plan(2)
  state.posts.forEach((p,i)=>Object.assign(p,{pairPosition:i+1, scheduledAt:at+6*3600000}))
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await page.getByText('2 automatic posts').waitFor()
  const cards = page.getByRole('article')
  await cards.first().getByText('Paired · 1 of 2').waitFor()
  await cards.last().getByText('Paired · 2 of 2').waitFor()
  check(await track.locator('.day-mark').count()===1,'Pair needs one mark')
  check(await track.locator('.day-cursor').evaluate(cursor=>cursor.style.left)==='50%','Pair-only day has no valid cursor position')
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Paired cards overflow on mobile')
  await track.press('Home')
  check(await track.getAttribute('aria-valuetext')==='3:00 PM · Writer 1 · Paired post 1 of 2','Missing first post')
  await button('Next post').click()
  check(await track.getAttribute('aria-valuetext')==='3:00 PM · Writer 2 · Paired post 2 of 2','Missing second post')
  await cards.first().getByTitle('Change schedule').click()
  await dialog.getByText(/unpairs the posts/).waitFor()
  await button('Cancel').click()
  await cards.last().getByRole('button',{name:'Send now'}).click()
  await dialog.getByText(/Only this post will go out now/).waitFor()
  state.posts.forEach(p=>delete p.pairPosition)
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await dialog.getByText(/This post changed/).waitFor()
  check(await dialog.getByRole('button',{name:'Send now'}).isDisabled(),'Pair changed but confirmation stayed active')
  await button('Cancel').click()
  state.posts.forEach((p,i)=>{p.pairPosition=i+1})
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await cards.first().getByText('Paired · 1 of 2').waitFor()
  await cards.first().getByRole('button',{name:'Post options'}).click()
  await button('Unpair posts').click()
  await cards.first().getByText('Paired · 1 of 2').waitFor({state:'detached'})
  check(state.posts.every(p=>!p.pairPosition),'Unpair did not apply to both posts')
  plan(100)
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await page.getByText('100 automatic posts').waitFor()
  check(await page.getByRole('article').count()===25,'Mounted the whole queue')
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile overflow')
  await track.press('End')
  check(await track.getAttribute('aria-valuetext')==='9:00 PM · Writer 100','Could not reach last post')
  await button('Edit schedule').click()
  await button('Post buffer').click()
  await button('Save buffer').click()
  await button('5 min buffer').waitFor()
  check(!await track.count() && state.daily===null,'Buffer mode did not return')
  return 'Schedule controls, live reflow, paired posts, timeline, preview, long queue and mobile layout passed.'
}
