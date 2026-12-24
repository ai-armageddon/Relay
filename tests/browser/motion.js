// Run after npm run build with Playwright CLI run-code --filename tests/browser/motion.js.
// Only the local bundle and synthetic state are served. No real account or sends.
async page => {
  const base = 'https://motion.invalid'
  const posts = ['Alpine sunrise','A quiet afternoon','Evening light'].map((text,i)=>({
    id:String(i+1),url:'https://x.com/studio/status/'+(i+1),handle:'studio',authorName:'Studio',avatarUrl:'',
    text,state:'queued',scheduledAt:Date.UTC(2027,0,1,9,i*5),canManage:true,
    deliveries:[{botId:'a',platform:'discord',group:'Gallery',status:'pending'}],
  }))
  const state = {user:{id:'a',username:'Owner',admin:true},deliveryEnabled:true,buffer:5,
    bots:[{id:'a',platform:'discord',group:'Gallery',name:'Studio',target:'123'}],posts:posts.slice(1)}
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  page.setDefaultTimeout(5000)
  await page.route('**/*',route=>{
    const url = new URL(route.request().url()), path = url.pathname
    if (url.origin!==base || route.request().method()!=='GET') return route.abort()
    if (path==='/api/state') return route.fulfill({json:state})
    if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    return route.abort()
  })

  // Observe both CSS and Web Animations without depending on names or durations.
  await page.addInitScript(()=>{
    const seen = new WeakSet()
    window.motion = []
    function sample() {
      for (const animation of document.getAnimations()) {
        const target = animation.effect?.target
        if (seen.has(animation) || !target?.closest('main,header')) continue
        seen.add(animation)
        const card = target.closest('article')?.querySelector('.post-text')?.textContent
        const frames = animation.effect.getKeyframes()
        const moved = frames.some(frame=>frame.transform || frame.translate)
        if (moved || frames.some(frame=>'opacity' in frame)) window.motion.push({card,moved})
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  async function observe() {
    await page.waitForFunction(texts=>JSON.stringify([...document.querySelectorAll('main article .post-text')].map(el=>el.textContent))===JSON.stringify(texts),
      state.posts.map(post=>post.text))
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    await page.waitForFunction(()=>!document.getAnimations().some(a=>a.effect.getTiming().iterations!==Infinity && a.playState==='running'))
    return page.evaluate(()=>window.motion.splice(0))
  }
  async function refresh(next) {
    state.posts = next
    const response = page.waitForResponse(base+'/api/state')
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await (await response).finished()
    return observe()
  }

  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.goto(base+'/#pipeline')
  check((await observe()).length,'The portal appeared without an entrance')
  const focus = page.getByRole('button',{name:posts[1].text,exact:true})
  await focus.focus()
  const added = await refresh(posts)
  check(added.some(a=>a.card===posts[0].text),'New post appeared without easing in')
  check(added.some(a=>a.card===posts[1].text && a.moved),'Existing post jumped on insertion')
  check(!(await refresh(posts)).some(a=>a.card),'Unchanged poll replayed post animations')
  const removed = await refresh(posts.slice(1))
  check(removed.some(a=>a.card===posts[1].text && a.moved),'Existing post jumped on removal')
  check(await focus.evaluate(el=>el===document.activeElement),'Queue refresh lost keyboard focus')

  await page.emulateMedia({reducedMotion:'reduce'})
  await page.reload()
  check(!(await observe()).length,'Reduced motion replayed the entrance')
  check(!(await refresh(posts)).length,'Reduced motion animated a pipeline update')
  return 'Entrance, insertion, removal, stable polls, keyboard focus and reduced motion passed.'
}
