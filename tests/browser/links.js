// Run against the local build. Intercept all requests, including adds and History.
async page => {
  const base = 'https://links.invalid'
  const state = {
    user:{id:'a',username:'Owner',admin:true},buffer:5,deliveryEnabled:true,posts:[],
    bots:[{id:'one',platform:'discord',group:'Demo',target:'1'}],historyVersion:'1',
  }
  const captures = []
  const button = (scope,name)=>scope.getByRole('button',{name,exact:true})
  const dialog = page.getByRole('dialog')
  const field = dialog.getByLabel('Links',{exact:true})
  const pair = dialog.getByLabel('Pair with previous post',{exact:true})
  const refresh = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const check = (ok,message)=>{if (!ok) throw new Error(message)}
  page.setDefaultTimeout(5000)
  await page.route('**/*',route=>{
    const req = route.request()
    const {origin,pathname:path} = new URL(req.url())
    if (origin!==base) return route.abort()
    if (path==='/' || path==='/relay.svg' || path.startsWith('/assets/')) {
      return route.fulfill({path:'dist'+(path==='/'?'/index.html':path)})
    }
    if (path==='/api/state') return route.fulfill({json:state})
    if (path==='/api/posts' && req.method()==='POST') {
      const body = req.postDataJSON()
      captures.push(body)
      const {hostname} = new URL(body.url)
      const webLink = hostname!=='x.com'
      state.posts.push({
        ...body,id:String(captures.length),webLink,authorName:webLink ? hostname : 'Maker',avatarUrl:'',
        state:body.hold ? 'held' : 'queued',scheduledAt:body.hold ? null : Date.now()+3600000,
        createdAt:Date.now()-30000,canManage:true,deliveries:[{botId:'one',platform:'discord',group:'Demo',status:'pending'}],
      })
      return route.fulfill({json:{}})
    }
    if (path==='/api/history') return route.fulfill({json:{
      posts:[{...state.posts[0],state:'sent',completedAt:Date.now()}],next:null,
    }})
    return route.abort()
  })
  await page.goto(base+'/#pipeline')
  await page.setViewportSize({width:360,height:780})
  await button(page,'Add post').first().click()
  check(!await pair.count(),'Offered pairing without a candidate')
  await field.fill('https://example.org/demo\njavascript:alert(1)')
  await button(dialog,'Add post').click()
  check(await field.evaluate(input=>!input.validity.valid) && !captures.length,'Accepted a non-web URL')
  const urls = ['https://example.org/demo','https://github.com/example/demo','https://example.org/'+ 'a'.repeat(180)+'#install']
  await field.fill('  '+urls[0]+'  \n\n'+urls[1])
  await field.evaluate((input,url)=>{
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/uri-list','# Website\r\n'+url+'\r\n')
    dataTransfer.setData('text/plain','Dropped link title')
    input.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}))
  },urls[2])
  await dialog.getByLabel('Preview note (optional)').fill('Private preview')
  await button(dialog,'Add post').click()
  await dialog.waitFor({state:'hidden'})
  const body = captures[0]
  check(!('pairWith' in body),'Sent a pairing request without consent')
  check(body.url===urls[0] && body.links.join('\n')===urls.slice(1).join('\n'),'Lost link order, paste or drop')
  check(body.text==='Private preview' && !body.hold && body.targets.join()==='one','Post choices changed')
  const card = page.getByRole('article').first()
  async function review(scope) {
    const links = scope.getByRole('list',{name:'Links in this post'}).getByRole('link')
    await links.first().waitFor()
    const destinations = await links.evaluateAll(nodes=>nodes.map(node=>node.href))
    check(destinations.join('\n')===urls.join('\n'),'Missing or reordered URLs')
    check(await scope.evaluate(el=>el.scrollWidth<=el.clientWidth),'Long URL overflows on mobile')
  }
  await card.getByText('example.org',{exact:true}).waitFor()
  await card.getByTitle('Open link').waitFor()
  await review(card)
  await card.getByTitle('View preview').click()
  await review(dialog)
  await button(dialog,'Close').click()
  await button(card,'Send now').click()
  await dialog.getByText(/these links in one message/).waitFor()
  await review(dialog)
  await button(dialog,'Cancel').click()

  await button(page,'Add post').first().click()
  const x = 'https://x.com/Maker/status/123'
  await field.fill(x+'\nhttps://example.org/docs')
  await dialog.getByLabel('Keep on hold').check()
  await button(dialog,'Add post').click()
  await dialog.waitFor({state:'hidden'})
  const held = page.getByRole('article').last()
  await held.getByTitle('Open on X').waitFor()
  check(captures[1].url===x && captures[1].hold && captures[1].links[0]==='https://example.org/docs','X post with supplemental link did not stay on hold')

  // Simulate a fresh capture from X arriving while the form is open.
  await button(page,'Add post').first().click()
  await field.fill('https://github.com/example/project')
  state.posts.push({...state.posts[0],id:'demo',url:x,links:undefined,webLink:false,handle:'maker',authorName:'Maker'})
  state.pairCandidate='demo'
  await refresh()
  await pair.waitFor()
  check(!await pair.isChecked() && await dialog.getByRole('link',{name:'@maker'}).getAttribute('href')===x,'Wrong pairing default or prior post link')
  await pair.check()
  await dialog.getByLabel('Keep on hold').check()
  check(!await pair.count(),'Offered pairing while held')
  await dialog.getByLabel('Keep on hold').uncheck()
  check(!await pair.isChecked(),'Pair selection survived a hold')
  await pair.check()
  await button(dialog,'Discord · Demo').click()
  check(!await pair.count(),'Offered pairing with mismatched routes')
  await button(dialog,'Discord · Demo').click()
  check(!await pair.isChecked(),'Pair selection survived destination changes')
  await pair.check()
  state.pairCandidate='1'
  await refresh()
  await dialog.getByRole('link',{name:'example.org'}).waitFor()
  check(!await pair.isChecked(),'Paired a different post without permission')
  state.pairCandidate='demo'
  await refresh()
  await dialog.getByRole('link',{name:'@maker'}).waitFor()
  await pair.check()
  await button(dialog,'Add post').click()
  await dialog.waitFor({state:'hidden'})
  check(captures[2].pairWith==='demo' && captures[2].url==='https://github.com/example/project','Missing opt-in to pair a standalone URL with an X post')
  await page.getByRole('link',{name:'History'}).click()
  await page.getByRole('heading',{name:'History'}).waitFor()
  await review(card)
  return 'Manual post links, rejection, paste, drop, preview, pairing, Send now, holds, History and mobile layout passed.'
}
