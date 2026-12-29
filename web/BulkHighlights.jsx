import React, { useRef, useState } from 'react'
import { CheckSquare, Star } from 'lucide-react'
import { Dialog, Footer, brand, destinationLabel, partnerOf, usePortal, when } from './shared'
import { MainAllowance } from './HighlightSettings'
import './bulk-highlights.css'

export const canHighlight = (data,post) => data.canHighlight!==false && post.canManage &&
  ['queued','held'].includes(post.state) && post.deliveries.every(d=>d.status==='pending')

const nameOf = post => post.authorName || (post.handle ? '@'+post.handle : post.url)
const listCount = n => n+(n===1 ? ' post' : ' posts')
const maxPosts = 50

export function highlightSnapshot(post,posts) {
  return {
    id:post.id,state:post.state,scheduledAt:post.scheduledAt ?? null,manual:!!post.manual,
    highlighted:!!post.highlighted,dayChoice:post.dayChoice ?? null,pairPosition:post.pairPosition ?? null,
    partnerId:partnerOf(post,posts)?.id ?? null,
    revisions:Object.fromEntries(post.deliveries.map(d=>[d.botId,d.revision ?? 0])),
  }
}

export function useBulkHighlights(filters) {
  const {data} = usePortal()
  const [selection,setSelection] = useState(null)
  const button=useRef(null)
  const status=useRef(null)
  const selected = selection?.posts ?? []
  const chosen = data.posts.filter(p=>selected.some(s=>s.id===p.id))
  const main = data.bots.find(bot=>bot.id===data.mainBotId)
  const route = {mainBotId:main?.id ?? null,mainRevision:main?.revision ?? null}
  const active = selection!==null
  const count = selected.length
  const marking = !selected[0]?.highlighted
  const stale = count>0 && (selection.mainBotId!==route.mainBotId || selection.mainRevision!==route.mainRevision ||
    selected.some(saved=>{
      const current = chosen.find(p=>p.id===saved.id)
      return !current || !canHighlight(data,current) ||
        JSON.stringify(saved)!==JSON.stringify(highlightSnapshot(current,data.posts))
    }))
  const hidden = filters.active ? chosen.filter(p=>!filters.matches.has(p.id)).length : 0
  function toggle(post) {
    const posts = selected.some(p=>p.id===post.id)
      ? selected.filter(p=>p.id!==post.id)
      : [...selected,highlightSnapshot(post,data.posts)]
    setSelection({...route,posts})
  }
  function start() {
    setSelection({...route,posts:[]})
    requestAnimationFrame(()=>status.current?.focus({preventScroll:true}))
  }
  function refreshSelection() {
    // Retain the user's choices, but never silently invert the desired action.
    const posts = chosen.filter(p=>canHighlight(data,p) && !!p.highlighted!==marking)
      .map(p=>highlightSnapshot(p,data.posts))
    setSelection({...route,posts,dropped:count-posts.length})
    requestAnimationFrame(()=>status.current?.focus({preventScroll:true}))
  }
  function end() {
    setSelection(null)
    requestAnimationFrame(()=>(button.current ?? filters.input.current)?.focus({preventScroll:true}))
  }
  return {
    active,count,chosen,main,stale,hidden,marking,toggle,button,status,start,end,refreshSelection,
    dropped:selection?.dropped,
    canStart:data.posts.some(p=>canHighlight(data,p) && (!filters.active || filters.matches.has(p.id))),
    payload:{...route,posts:selected,highlighted:marking},
    checked:post=>selected.some(p=>p.id===post.id),
    allowed:post=>canHighlight(data,post) && (!filters.active || filters.matches.has(post.id)) &&
      (!count || (!!post.highlighted!==marking && count<maxPosts)),
  }
}

export function SelectPostsButton({bulk}) {
  if (bulk.active || !bulk.canStart) return null
  return <button type="button" ref={bulk.button} className="button select-posts" onClick={bulk.start}>
    <CheckSquare size={16} aria-hidden="true"/>Select posts
  </button>
}

export function PostSelector({post,bulk}) {
  const checked = bulk.checked(post)
  const allowed = checked || bulk.allowed(post)
  if (!allowed && !post.highlighted) return null
  const label = 'Select '+nameOf(post)
  return <span className="star-selector">
    {post.highlighted && <Star size={15} fill="currentColor" aria-label="Highlighted"/>}
    {allowed && <label>
      <input type="checkbox" checked={checked} disabled={bulk.stale} aria-label={label} onChange={()=>bulk.toggle(post)}/>
      <span>{checked ? 'Selected' : 'Select'}</span>
    </label>}
  </span>
}

export function BulkBar({bulk}) {
  const {busy,show,modal}=usePortal()
  if (!bulk.active) return null
  const {count,stale,hidden,marking}=bulk
  return <>
    <div className="bulk-bar">
      <div role="status" ref={bulk.status} tabIndex={-1}>
        <b>{count ? listCount(count)+' selected'+(hidden ? ' · '+hidden+' outside filters' : '') : 'Select posts to change highlights'}</b>
        <small>{stale ? 'A post or destination changed. Refresh your selection before reviewing.'
          : bulk.dropped ? listCount(bulk.dropped)+' no longer eligible. Check the remaining selection.'
          : count===maxPosts ? 'You can review up to '+maxPosts+' posts at once.'
          : !count ? 'Choose unstarred posts to highlight or starred posts to clear.'
          : marking ? 'Choose more unstarred posts or review your selection.' : 'Choose more highlights to clear or review your selection.'}</small>
      </div>
      <div className="row">
        <button type="button" className="button" disabled={busy} onClick={bulk.end}>Cancel</button>
        {stale ? <button className="button" onClick={bulk.refreshSelection}>Refresh selection</button> :
          <button className="button primary" aria-haspopup="dialog" disabled={busy || !count}
            onClick={()=>show('reviewBulkHighlights')}>Review selection</button>}
      </div>
    </div>
    {modal?.type==='reviewBulkHighlights' && <BulkReview bulk={bulk}/>}
  </>
}

function BulkReview({bulk}) {
  const {data,change,close,busy} = usePortal()
  const {chosen,main,stale,count,marking}=bulk
  const removesMain = post=>!marking && main && post.deliveries.some(d=>d.botId===main.id)
  const becomesHeld = post=>removesMain(post) && post.state==='queued' && post.deliveries.length===1
  const held = chosen.filter(becomesHeld).length
  const removed = chosen.filter(removesMain).length
  const disconnects = chosen.some(p=>p.pairPosition && becomesHeld(p))
  const label = marking ? 'Highlight '+listCount(count) : 'Clear '+count+(count===1?' highlight':' highlights')
  async function save(event) {
    event.preventDefault()
    if (stale || !count || busy) return
    const message = marking ? 'Highlighted '+listCount(count) : 'Cleared highlights from '+listCount(count)+(held ? '. Moved '+held+' to On hold.' : '')
    if (await change('/posts/highlights','POST',bulk.payload,message)) {
      bulk.end()
      close()
    }
  }
  return <Dialog title={marking ? 'Review highlights to add' : 'Review highlights to clear'}>
    <form className="bulk-review" onSubmit={save}>
      {stale ? <p role="alert" className="error">Your selection changed. Close this window and refresh the selection to check its current highlights.</p> : <>
        {main ? <p><b>{brand(main.platform)} · {destinationLabel(main,data.bots)}</b>
          {marking ? ' will be selected for '+listCount(count)+'.' :
            removed ? ' will be removed from '+listCount(removed)+'.' : ' is already unselected.'} Other destinations stay as selected.</p>
          : <p>No main destination is configured. Only the stars will change.</p>}
        {marking && <MainAllowance main={main}/>}
        <ol aria-label="Selected posts">{chosen.map(p=><li key={p.id}>
          <b>{nameOf(p)}</b>
          <span>{p.text || p.url}</span>
          <small>{p.state==='held' ? 'Stays on hold' : becomesHeld(p) ? 'Moves to On hold' : when(p.scheduledAt)}
            {p.pairPosition && ' · Paired '+p.pairPosition+' of 2'}</small>
        </li>)}</ol>
        {!!held && <p className="access-warning">{listCount(held)} will move to On hold with no destinations.{disconnects && ' This also separates the affected pairs.'}</p>}
        <small>Holds stay in place. Automatic times may change when limits apply. {data.deliveryEnabled && !data.paused && !data.manualOnly && 'Due posts may go out immediately.'}</small>
      </>}
      <Footer label={label} disabled={stale || !count}/>
    </form>
  </Dialog>
}

export function ConfirmLastHighlight({post,payload}) {
  const {data,submit}=usePortal()
  const main=data.bots.find(b=>b.id===data.mainBotId)
  const stale=!canHighlight(data,post) || !main || main.id!==payload.mainBotId ||
    main.revision!==payload.mainRevision ||
    JSON.stringify(highlightSnapshot(post,data.posts))!==JSON.stringify(payload.posts[0])
  return <Dialog title="Remove highlight and hold?">
    <form onSubmit={e=>{
      e.preventDefault()
      if (!stale) submit('/posts/highlights','POST',payload,'Highlight removed. Post moved to On hold.')
    }}>
      {stale ? <p role="alert" className="error">The post changed. Close this window to review it again.</p> :
        <p><b>{nameOf(post)}</b> will lose its only destination, <b>{destinationLabel(main,data.bots)}</b>,
          and move to On hold. {post.manual && 'This clears the custom time. '}
          {post.pairPosition && 'This also separates the pair. '}You’ll need to schedule this post again.</p>}
      <Footer label="Remove and hold" disabled={stale}/>
    </form>
  </Dialog>
}
