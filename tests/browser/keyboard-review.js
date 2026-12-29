// Fresh node server/start.js --offline on 3932 only. Every action uses the
// keyboard, nothing is saved and any request other than a local GET is blocked.
async page => {
  const base='http://127.0.0.1:3932'
  const blocked=[], errors=[]
  let step='startup'
  const check=(ok,message)=>{if(!ok)throw Error(message)}
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const link=name=>page.getByRole('link',{name,exact:true})
  const press=key=>page.keyboard.press(key)
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.route('**/*',route=>{
    const r=route.request(), {origin,pathname}=new URL(r.url()), headers=r.headers()
    if (origin!==base || r.method()!=='GET' || headers.cookie || headers.authorization) {
      blocked.push(r.method()+' '+pathname)
      return route.abort()
    }
    return route.continue()
  })

  // Check the workspace before loading any client code.
  const initial=await (await page.goto(base+'/api/state')).json()
  check(initial.offline===true && !initial.demo && initial.deliveryEnabled===false && initial.user?.admin,'Expected an isolated offline server')
  check(initial.posts.length===3 && initial.bots.length===2,'Start from a fresh offline workspace')
  const post=name=>initial.posts.find(p=>p.authorName===name)
  const mia=post('Mia Chen'), forma=post('Forma Studio'), evan=post('Evan Brooks')
  const general=initial.bots.find(b=>b.id===initial.mainBotId)
  check(mia?.state==='queued' && !mia.highlighted && forma?.state==='held' && !forma.highlighted &&
    evan?.state==='queued' && evan.highlighted && general?.group==='general' &&
    initial.bots.some(b=>b.group==='bot-posts'),'Sample workspace changed')
  // Only a post with no other destination asks before removing its highlight.
  const lastHighlight=evan.deliveries.length===1 && evan.deliveries[0].botId===general.id

  // Match :focus with locators. The app's CSP rejects page.waitForFunction.
  const active=node=>node.and(page.locator(':focus'))
  const has=async node=>await active(node).count()===1
  async function focused(node,message) {
    try { await active(node).waitFor() } catch { check(false,message) }
  }
  async function tabTo(node,name) {
    await node.waitFor()
    if (await has(node)) return
    const back=await node.evaluate(el=>!!((document.activeElement ?? document.body).compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING))
    for (let i=0;i<120;i++) {
      await press(back ? 'Shift+Tab' : 'Tab')
      if (!await has(node)) continue
      const shown=await node.evaluate(el=>{
        const {top,bottom}=el.getBoundingClientRect()
        return el.matches(':focus-visible') && getComputedStyle(el).outlineStyle!=='none' && bottom>0 && top<innerHeight
      })
      return check(shown,name+' has no visible keyboard focus')
    }
    check(false,'Could not reach '+name+' with Tab')
  }
  async function activate(node,name,key='Enter') {
    await tabTo(node,name)
    await press(key)
  }

  // A modal may pass focus to the browser at either end, leaving the body active.
  // It must never reach a page control behind the dialog.
  async function trap(dialog,last) {
    const close=button('Close',dialog)
    const inside=async()=>check(await dialog.evaluate(el=>{
      const current=document.activeElement
      return !current || current===document.body || current===document.documentElement || el.contains(current)
    }),'Focus escaped the dialog')
    let reached=false, wrapped=false
    for (let i=0;i<40 && !wrapped;i++) {
      await press('Tab')
      await inside()
      reached ||= await has(last)
      wrapped=await has(close)
    }
    check(reached && wrapped,'Tab did not cycle through the dialog')
    for (let i=0;i<3;i++) {
      await press('Shift+Tab')
      await inside()
      if (await has(last)) return
    }
    check(false,'Shift+Tab did not wrap to the last control')
  }
  async function opened(title,last) {
    const dialog=page.getByRole('dialog',{name:title,exact:true})
    await dialog.waitFor()
    await focused(button('Close',dialog),title+' did not take focus')
    check(await dialog.evaluate(el=>{
      const {left,right}=el.getBoundingClientRect()
      return left>=0 && right<=innerWidth && el.scrollWidth<=el.clientWidth
    }),title+' overflows')
    await trap(dialog,last(dialog))
    return dialog
  }
  async function dismiss(dialog,how,returnTo) {
    if (how==='Escape') await press('Escape')
    else await activate(button(how,dialog),how)
    await dialog.waitFor({state:'hidden'})
    await focused(returnTo,'Focus was not restored after '+how)
  }

  const card=name=>page.getByRole('article').filter({has:page.getByText(name,{exact:true})})
  const select=name=>page.getByRole('checkbox',{name:'Select '+name,exact:true})
  const named=name=>scope=>button(name,scope)
  // Previews and reviews end with a post or a link, depending on the seed.
  const lastControl=scope=>scope.getByRole('button').or(scope.getByRole('link')).last()

  async function cards() {
    const target=card('Mia Chen'), options=button('Post options',target)
    // The card body can have its own View preview button.
    const menu=target.locator('.menu-list')
    check(await button('Send now',target).isDisabled(),'Send now is available with delivery off')

    step='Post options'
    await activate(options,'Post options')
    await menu.waitFor()
    check(await options.getAttribute('aria-expanded')==='true','Open menu is not announced')
    await tabTo(button('Remove',menu),'Remove')
    await press('Escape')
    await menu.waitFor({state:'hidden'})
    await focused(options,'Escape did not return focus to the menu button')
    check(await options.getAttribute('aria-expanded')==='false','Closed menu is not announced')

    for (const [item,title,last,how] of [
      ['View preview','Post preview',lastControl,'Escape'],
      ['Change schedule','Schedule post',named('Schedule'),'Cancel'],
      ['Remove','Remove post?',named('Remove'),'Escape'],
      ['Remove','Remove post?',named('Remove'),'Cancel'],
    ]) {
      step=item+' with '+how
      await activate(options,'Post options','Space')
      await activate(button(item,menu),item)
      await dismiss(await opened(title,last),how,options)
    }

    step='Card preview'
    const preview=target.getByTitle('View preview',{exact:true})
    await activate(preview,'Card preview')
    await dismiss(await opened('Post preview',lastControl),'Escape',preview)

    step='Held post'
    const schedule=button('Schedule',card('Forma Studio'))
    await activate(schedule,'Schedule','Space')
    await dismiss(await opened('Schedule post',named('Schedule')),'Escape',schedule)

    if (lastHighlight) {
      step='Last highlight'
      const remove=button('Remove highlight',card('Evan Brooks'))
      await activate(remove,'Remove highlight')
      await dismiss(await opened('Remove highlight and hold?',named('Remove and hold')),'Cancel',remove)
      check(await remove.getAttribute('aria-pressed')==='true','Cancel removed the highlight')
    }
  }

  async function highlights() {
    step='Select highlights'
    const start=button('Select posts'), reviewButton=button('Review selection')
    await activate(start,'Select posts')
    await focused(page.getByRole('status').filter({hasText:'Select posts to change highlights'}),'Selection mode did not take focus')
    check(await reviewButton.isDisabled(),'An empty selection can be reviewed')
    await activate(select('Mia Chen'),'Mia Chen checkbox','Space')
    await page.getByText('1 post selected',{exact:true}).waitFor()
    await focused(select('Mia Chen'),'Selecting a post moved focus')
    check(!await select('Evan Brooks').count(),'Allowed a mixed selection')
    await activate(select('Forma Studio'),'Forma Studio checkbox','Space')
    await page.getByText('2 posts selected',{exact:true}).waitFor()

    for (const how of ['Escape','Cancel']) {
      step='Highlight review with '+how
      await activate(reviewButton,'Review selection')
      const dialog=await opened('Review highlights to add',named('Highlight 2 posts'))
      await dialog.getByText('Stays on hold',{exact:true}).waitFor()
      await dismiss(dialog,how,reviewButton)
      check(await select('Mia Chen').isChecked() && await select('Forma Studio').isChecked(),'Closing the review lost the selection')
    }

    step='Cancel selection'
    // The review is closed, so this is the selection bar's own Cancel button.
    await activate(button('Cancel'),'Cancel selection')
    await focused(start,'Focus did not return to Select posts')
    check(!await select('Mia Chen').count(),'Selection mode stayed open')
  }

  async function settings() {
    step='Settings navigation'
    await activate(link('Settings'),'Settings link')
    await page.getByRole('heading',{name:'Settings',exact:true}).waitFor()
    await focused(link('Settings'),'Navigation lost focus')

    step='Main destination'
    const main=button('Main destination')
    await activate(main,'Main destination')
    let dialog=await opened('Main destination',named('Cancel'))
    const current=dialog.getByRole('radio',{name:/general/i})
    await tabTo(current,'Current main destination')
    await press('ArrowUp')
    check(!await current.isChecked() && await button('Save main destination',dialog).isEnabled(),'Arrow keys did not change the choice')
    await dismiss(dialog,'Cancel',main)
    await press('Enter')
    dialog=await opened('Main destination',named('Cancel'))
    check(await current.isChecked(),'Cancel kept an unsaved choice')
    await dismiss(dialog,'Escape',main)

    for (const [group,included,excluded] of [['bot-posts','Mia Chen','Forma Studio'],['general','Evan Brooks','Mia Chen']]) {
      step='Upcoming deliveries for '+group
      const opener=button(step)
      await activate(opener,step)
      dialog=await opened('Upcoming deliveries',lastControl)
      check(!await dialog.getByText(excluded,{exact:true}).count(),'Wrong posts in the destination review')
      await dismiss(dialog,'Close',opener)
      await press('Enter')
      dialog=await opened('Upcoming deliveries',lastControl)
      await activate(dialog.getByRole('button',{name:new RegExp(included)}),included)
      // The preview replaces this review. Closing it returns to the destination.
      await dismiss(await opened('Post preview',lastControl),'Escape',opener)
    }
  }

  for (const [name,width,height] of [['Desktop',1280,900],['Mobile',360,780]]) {
    step=name
    await page.setViewportSize({width,height})
    await page.goto(base+'/#pipeline')
    // The second pass only changes the hash. Reload to clear focus and state.
    await page.reload()
    await page.getByRole('heading',{name:'Pipeline',exact:true}).waitFor()
    try {
      await cards()
      await highlights()
      await settings()
    } catch (e) { throw Error(name+' · '+step+' · '+e.message) }
  }

  step='Final state'
  const final=await page.evaluate(async()=>(await fetch('/api/state',{credentials:'omit',cache:'no-store'})).json())
  const choices=state=>JSON.stringify([state.mainBotId,state.posts.map(p=>[p.id,p.state,!!p.highlighted,p.deliveries.map(d=>d.botId).sort()]).sort()])
  check(choices(final)===choices(initial),'Cancelled actions changed the workspace')
  check(!blocked.length && !errors.length,'Unexpected request or UI error '+[...errors,...blocked].join(', '))
  return 'Keyboard card actions, highlight selection, focus trapping and restoration, and Settings destination review passed on desktop and mobile.'+
    (lastHighlight ? '' : ' Last-highlight confirmation skipped: the seed gives that post another destination.')
}
