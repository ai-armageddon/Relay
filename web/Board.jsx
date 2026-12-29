import React, { useEffect, useState } from 'react'
import { MotionLayout } from './MotionLayout'
import { canPair } from './PairPosts'
import { HighlightPlan, RolloverNotice } from './HighlightPlan'
import { DailyTimeline, DayCounts, dayKey, useDayMove } from './Daily'
import { ClearFilters, PairContext, PipelineFilters, usePipelineFilters } from './PipelineFilters'
import { BulkBar, PostSelector, SelectPostsButton, canHighlight, highlightSnapshot, useBulkHighlights } from './BulkHighlights'
import { Sun, Star, ArrowLeft, ArrowUpRight, CalendarClock, ChevronDown, CircleAlert, CircleHelp, Clock3, ChevronsLeft, ChevronsRight, Ellipsis, GripVertical, Inbox, Link2, Unlink2, Pause, Play, Plus, Timer, Trash2, Eye, RotateCw, Pin, Send } from 'lucide-react'
import { Author, BrandIcon, CardBody, Dialog, Menu, PostLinks, Targets, TimeButton, flip, scheduleSnapshot, selected, usePortal, isSample, openLabel, when, interval, brand, destinationLabel } from './shared'

function deliveryBlock(data) {
  if (data.deliveryEnabled !== true) return 'Delivery is disabled on the server.'
  if (data.paused) return 'The pipeline is paused.'
  return ''
}

function SendNowButton({post}) {
  const {data,show,busy} = usePortal()
  const targets = selected(post)
  if (post.state !== 'queued' || post.canManage !== true || (data.manualOnly && !data.user.admin) || !targets.length ||
    targets.some(id => !data.bots.some(bot => bot.id === id))) return null
  const blocked = deliveryBlock(data)
  function confirm() {
    if (blocked || busy) return
    // Keep the exact choice made on this card even as the board refreshes.
    const revisions = Object.fromEntries(post.deliveries.map(d=>[d.botId,d.revision ?? 0]))
    show('sendNow',{post, receipt:{targets, scheduledAt:post.scheduledAt, pairPosition:post.pairPosition, revisions}})
  }
  return <button type="button" className="send-now" disabled={busy || !!blocked}
    aria-haspopup="dialog" aria-describedby={blocked ? 'delivery-block' : undefined}
    title={blocked || 'Review this post before sending'} onClick={confirm}>
    <Send size={14} aria-hidden="true"/>Send now
  </button>
}

export function SendNowDialog({post,receipt}) {
  const {data,submit,close,busy} = usePortal()
  const [now,setNow] = useState(Date.now)
  const [undoUntil] = useState(() => Math.min(Date.now(), post.createdAt || 0) + 10000)
  const remaining = Math.max(0,undoUntil-now)
  useEffect(() => {
    if (!remaining) return
    const timer = setTimeout(()=>setNow(Date.now()),Math.min(1000,remaining))
    return () => clearTimeout(timer)
  },[remaining])

  const active = selected(post)
  const destinations = data.bots.filter(bot=>receipt.targets.includes(bot.id))
  const full = destinations.find(bot=>bot.dailyLimit!=null && bot.sentToday>=bot.dailyLimit)
  const changed = post.state !== 'queued' || post.canManage !== true || !destinations.length ||
    post.scheduledAt !== receipt.scheduledAt || post.pairPosition !== receipt.pairPosition || active.length !== receipt.targets.length ||
    destinations.length !== receipt.targets.length || !active.every(id=>receipt.targets.includes(id)) ||
    post.deliveries.some(d=>(d.revision ?? 0)!==receipt.revisions[d.botId])
  const blocked = deliveryBlock(data) || (data.manualOnly && !data.user.admin ? 'Only the owner can send a post in manual mode.' :
    changed ? 'This post changed. Close the dialog and review it again.' :
    full ? destinationLabel(full,data.bots)+' has reached its daily limit. Leave this post scheduled or change its destinations.' : '')
  function send() {
    if (busy || blocked || remaining) return
    submit('/posts/'+post.id+'/send-now','POST',receipt,data.demo ? 'Simulated delivery complete' : 'Post sent')
  }
  return <Dialog title="Send this post now?">
    {blocked ? <p role="alert" className="error">{blocked}</p> : <>
      <div className="send-summary">
        <Author post={post}/>
        {post.text && <p>{post.text}</p>}
        {!isSample(post) && <>
          <small>{post.links?.length ? 'Relay will send these links in one message.' : 'Relay will send only this link.'}</small>
          <PostLinks post={post}/>
        </>}
        <small>Scheduled for {when(receipt.scheduledAt)}</small>
      </div>
      <div>
        <b>Send only to</b>
        <ul className="send-destinations">{destinations.map(bot =>
          <li key={bot.id} className={bot.platform}><BrandIcon platform={bot.platform}/>{brand(bot.platform)} · {destinationLabel(bot,data.bots)}</li>
        )}</ul>
      </div>
      {post.pairPosition && <p><b>Send now unpairs these posts.</b> Only this post will go out now. The other stays scheduled.</p>}
      {data.demo ? <p>This demo simulates delivery. No messages will be sent.</p>
        : !post.pairPosition && <p>This sends the post immediately. It won’t be sent again at the scheduled time.</p>}
      {remaining > 0 && <small role="status">Waiting for the undo window to close ({Math.ceil(remaining / 1000)}s).</small>}
    </>}
    <footer className="form-footer">
      <button type="button" className="button" onClick={close} disabled={busy}>Cancel</button>
      <button type="button" className="button primary" onClick={send} disabled={busy || !!blocked || remaining > 0}>
        <Send size={15} aria-hidden="true"/>{busy ? 'Sending…' : 'Send now'}
      </button>
    </footer>
  </Dialog>
}

function holdMessage(post) {
  return post.pairPosition ? 'Posts unpaired. This post moved to On hold.' : 'Post moved to On hold'
}

function HighlightButton({post}) {
  const {data,busy,edit,show} = usePortal()
  const marked = !!post.highlighted
  const editable = canHighlight(data,post)
  if (!editable && !marked) return null
  const main = data.bots.find(b=>b.id===data.mainBotId)
  const name = main && brand(main.platform)+' · '+destinationLabel(main,data.bots)
  const removing = marked && post.deliveries.some(d=>d.botId===main?.id)
  const hold = removing && post.state==='queued' && post.deliveries.length===1
  const description = !editable ? 'Highlighted' : removing ? 'Remove highlight and remove '+name+(hold ? '. This post will go on hold.' : '')
    : marked ? 'Remove highlight' : main ? 'Highlight and select '+name : 'Highlight this post in Relay'
  const label = <><Star size={15} fill={marked ? 'currentColor' : 'none'} aria-hidden="true"/><span>{marked ? 'Highlighted' : 'Highlight'}</span></>
  if (!editable) return <span className="post-highlight marked" title={description}>{label}</span>
  function toggle() {
    if (hold) return show('confirmLastHighlight',{post,payload:{
      highlighted:false,mainBotId:main.id,mainRevision:main.revision,posts:[highlightSnapshot(post,data.posts)]
    }})
    const message = removing ? 'Highlight removed. Deselected '+name
      : marked ? 'Highlight removed' : main ? 'Highlighted. Selected '+name : 'Post highlighted'
    edit(post,{highlighted:!marked,mainBotId:main?.id ?? null,mainRevision:main?.revision ?? null,
      review:scheduleSnapshot(post,data)},message)
  }
  return <button type="button" className={'post-highlight'+(marked ? ' marked' : '')} title={description}
    aria-label={marked ? 'Remove highlight' : 'Highlight post'} aria-pressed={marked} disabled={busy} onClick={toggle}>{label}</button>
}

function PostCard({ post, drag, setDrag, partner, bulk }) {
  const { show, edit, data } = usePortal()
  const active = selected(post)
  const held = post.state === 'held'
  const failed = post.state === 'failed'
  const sending = post.state === 'sending'
  const move = useDayMove()
  // Day moves keep a post automatic, so they apply only to the daily schedule.
  const daily = data.daily && post.state === 'queued' && !post.manual && post.scheduledAt != null
  const later = daily && dayKey(data.daily.timeZone,post.scheduledAt) > dayKey(data.daily.timeZone,Date.now())
  const managed = post.canManage === true
  const movable = !bulk.active && managed && !sending && !failed && data.bots.length > 0
  const preview = () => show('preview', {post})
  const schedule = () => show('schedule', {post})
  const hold = () => edit(post, {mode:'hold',review:scheduleSnapshot(post,data)}, holdMessage(post))
  function unpair() {
    // The board keeps a visible pair together in send order.
    const partner = data.posts[data.posts.indexOf(post) + (post.pairPosition === 1 ? 1 : -1)]
    edit(post, {unpair:true,partnerId:partner.id}, 'Posts unpaired')
  }
  function toggle(id) {
    const targets = flip(active,id)
    if (!targets.length && managed && post.deliveries.some(d=>d.status==='sent')) {
      return show('reviewRemoval',{post,review:scheduleSnapshot(post,data),lastCopy:true})
    }
    edit(post, {targets,review:scheduleSnapshot(post,data,targets)}, !targets.length && !managed ? 'Destination removed.' :
      !targets.length && !held ? (post.pairPosition ? holdMessage(post) : 'No destinations selected. Moved to On hold.') : '')
  }
  function start(e) {
    if (e.target.closest('a')) return e.preventDefault()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain',post.id)
    setDrag({...post,review:scheduleSnapshot(post,data,held ? active : [])})
  }

  return <article className={['card',held && 'held',failed && 'failed',post.highlighted && 'highlighted',partner && 'pair-partner',bulk.checked(post) && 'bulk-picked',drag?.id === post.id && 'dragging'].filter(Boolean).join(' ')}
    draggable={movable} onDragStart={start} onDragEnd={() => setDrag(null)}>
    {movable && <span className="grip" title={held ? 'Drag to Scheduled' : 'Drag to On hold'}><GripVertical size={18}/></span>}
    <div className="card-content">
      {partner && <PairContext post={post}/>}
      <div className="card-head">
        <div className="row post-byline">
          <Author post={post} onPreview={preview}/>
          {bulk.active ? <PostSelector post={post} bulk={bulk}/> : <HighlightButton post={post}/>}
        </div>
        {!bulk.active && !sending && <Menu label="Post options" trigger={<Ellipsis size={20}/>}>
          <button onClick={preview}><Eye/>View preview</button>
          {!isSample(post) && <a href={post.url} target="_blank" rel="noreferrer"><ArrowUpRight/>{openLabel(post)}</a>}
          {!data.manualOnly && canPair(post) && <button aria-haspopup="dialog" onClick={()=>show('pairPosts',{post})}><Link2/>Link posts</button>}
          {managed && post.pairPosition && <button onClick={unpair}><Unlink2/>Unpair posts</button>}
          {managed && data.bots.length>0 && <button onClick={schedule}><CalendarClock/>{held || failed ? 'Schedule post':'Change schedule'}</button>}
          {managed && daily && later && <button onClick={() => move(post,'previous')}><ChevronsLeft/>Earlier day</button>}
          {managed && daily && <button onClick={() => move(post,'next')}><ChevronsRight/>Next day</button>}
          {managed && !held && <button onClick={hold}><Inbox/>Move to On hold</button>}
          {managed && <button className="danger" onClick={() => show('reviewRemoval',{post,review:scheduleSnapshot(post,data)})}><Trash2/>Remove</button>}
        </Menu>}
      </div>
      <CardBody post={post} preview={preview}/>
      <RolloverNotice post={post}/>
      {(failed || post.deliveries.some(d=>d.status==='failed')) && <div className="error">{post.deliveries.map(d => d.error && <div key={d.botId}>{d.group} · {d.error}</div>)}</div>}
      <div className="card-footer">
        {sending ? <span className="muted">Sending…</span>
          : bulk.active ? <small>{held ? 'On hold' : failed ? 'Needs attention' : when(post.scheduledAt)}</small>
          : !managed ? <small title="Only your destination choices can be changed on this post.">{held ? 'On hold' : failed ? 'Owner review' : when(post.scheduledAt)} · Shared</small>
          : held && !data.bots.length ? <small>On hold</small>
          : held ? <button className="time schedule-held" onClick={schedule}><ArrowLeft size={15}/>Schedule</button>
          : failed ? <button className="time" onClick={schedule}><RotateCw size={15}/>Retry</button>
          : <div className="row"><TimeButton post={post}/>{post.manual && <Pin className="pin" aria-label="Custom time" size={14}/>}</div>}
        {post.pairPosition && <span className="pair-order" title="Paired posts go out back-to-back in this order.">
          <Link2 size={14} aria-hidden="true"/>Paired · {post.pairPosition} of 2
        </span>}
        <Targets active={active} highlighted={post.highlighted} deliveries={post.deliveries} compact={held} onToggle={bulk.active || sending || failed ? null : toggle}/>
        {!bulk.active && post.state === 'queued' && managed && <SendNowButton post={post}/>}
      </div>
    </div>
  </article>
}

function DropArt() {
  return <svg aria-hidden="true" width="122" height="66" viewBox="0 0 122 66" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 40c13-20 40-7 31 6-8 11-25-2-11-13C36 24 46 38 66 24" stroke="#a7a6a2" strokeWidth="1.5" strokeDasharray="3 4"/>
    <path d="m61 18 37-11-17 31-5-13-15-7Z" fill="#ff754e" stroke="#ec5129" strokeWidth="1.7"/>
    <path d="M76 25 98 7 72 23l1.5 10Z" fill="#ffddd0" stroke="#ec5129" strokeWidth="1.4"/>
    <path d="m73.5 33 5-2.5L76 25Z" fill="#d8421f"/>
    <path d="m107 18 5 2m-10 4 4.5 4M60 9l-2-4m-5 9-5-1" stroke="#ffab90" strokeWidth="2"/>
  </svg>
}

// Keep the full queue on the timeline without mounting every card and image.
function Cards({posts,render,filter}) {
  const [limit,setLimit] = useState(25)
  // Start each new filter at its first page, without remounting shared cards.
  const [applied,setApplied] = useState(filter)
  if (applied !== filter) {
    setApplied(filter)
    setLimit(25)
  }
  // Keep both halves of a pair on the same page.
  const pageEnd = n => posts[n]?.pairPosition === 2 ? n+1 : Math.min(n,posts.length)
  const end = pageEnd(limit)
  const next = pageEnd(end+25)
  return <>
    {posts.slice(0,end).map(render)}
    {posts.length>end && <button className="button" onClick={()=>setLimit(next)}>
      Show {next-end} more · {posts.length-end} remaining
    </button>}
  </>
}

export function Board() {
  const { data, show, change, edit } = usePortal()
  const [drag,setDrag] = useState(null)
  const [over,setOver] = useState('')
  const scheduled = data.posts.filter(p => p.state === 'queued' || p.state === 'sending')
  const held = data.posts.filter(p => p.state === 'held')
  const failed = data.posts.filter(p => p.state === 'failed')
  const filters = usePipelineFilters()
  const bulk = useBulkHighlights(filters)
  const shown = {scheduled:filters.view(scheduled), held:filters.view(held), failed:filters.view(failed)}
  const blocked = deliveryBlock(data)
  const status = !data.deliveryEnabled ? 'Delivery off' : data.paused ? 'Paused' : data.manualOnly ? 'Manual only' : 'Active'
  const card = post => <PostCard key={post.id} {...{post,drag,setDrag,bulk}} partner={filters.partners.has(post.id)}/>
  function zone(area) {
    const allowed = drag && data.posts.some(p => p.id===drag.id && p.canManage && p.state===drag.state) &&
      (drag.state === 'held') !== (area === 'hold')
    return {
      className: 'section '+area+(allowed ? ' available' : '')+(allowed && over === area ? ' over':''),
      onDragOver(e) {
        if (allowed) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          setOver(area)
        }
      },
      onDragLeave(e) { if (!e.currentTarget.contains(e.relatedTarget)) setOver('') },
      onDrop(e) {
        e.preventDefault()
        if (!allowed) return
        if (area === 'hold') edit(drag, {mode:'hold',review:drag.review},holdMessage(drag))
        else if (selected(drag).length) edit(drag, {mode:'auto',targets:selected(drag),review:drag.review}, 'Post scheduled')
        else show('schedule', {post:drag})
        setOver('')
        setDrag(null)
      },
    }
  }
  return <MotionLayout className="pipeline" watch={data}
    items=".card, .section-head, .issues h2, .stack > .button, .empty, .dropbox, .highlight-plan, .daily-timeline, .pipeline-filters, .notice">
    <div className="title-row">
      <div className="row title"><h1>Pipeline</h1><span className={'status'+(blocked || data.manualOnly ? ' paused':'')}><i/>{status}</span></div>
      <div className="row actions">
        {data.user.admin && data.deliveryEnabled && <button className="button" onClick={() => change('/settings','PATCH',{paused:!data.paused},data.paused ? 'Pipeline resumed':'Pipeline paused')}>
          {data.paused ? <Play size={15}/> : <Pause size={15}/>}{data.paused ? 'Resume' : 'Pause'}<span className="wide"> pipeline</span>
        </button>}
        <button className="button primary" onClick={() => show('add')}><Plus size={18}/>Add post</button>
      </div>
    </div>
    {blocked ? <div className="notice" id="delivery-block"><CircleAlert size={17}/>
      {data.offline ? 'These channels and posts are samples. Changes last until restart. No messages can go out.'
        : blocked+' Scheduled delivery and Send now are unavailable.'+(!data.demo && !data.deliveryEnabled ? ' Changes to your queue are saved.' : '')}
    </div>
      : data.manualOnly && <div className="notice"><CircleAlert size={17}/>Automatic delivery is off. Only the owner can send a queued post now.</div>}
    {!data.bots.length && <div className="notice"><CircleAlert size={17}/>{data.user.admin ? 'No bots connected. New posts will be saved on hold.' : 'No destinations assigned. Your posts stay on hold until you can schedule them.'} <a href="#settings">Settings</a></div>}
    <HighlightPlan onFilter={id=>{
      filters.set({destination:id,highlight:'main',query:''})
      filters.input.current?.focus()
    }}/>
    {data.daily && <DailyTimeline scheduled={scheduled}/>}
    <PipelineFilters filters={filters}><SelectPostsButton bulk={bulk}/></PipelineFilters>
    <BulkBar bulk={bulk}/>
    <div className="board">
      <section {...zone('schedule')}>
        {failed.length > 0 && <div className="stack issues"><h2 id="needs-attention" tabIndex={-1}><CircleAlert size={18}/>Needs attention <span className="count" key={shown.failed.count}>{shown.failed.count}</span></h2>
          {/* Failure notifications link to this heading, so it stays even when no card matches. */}
          <Cards posts={shown.failed.posts} render={card} filter={filters.key}/>
          {!shown.failed.posts.length && <p className="filter-none">No posts here match your filters.</p>}
        </div>}
        <div className="section-head">
          <h2><Clock3 size={19}/>Scheduled <span className="count" key={shown.scheduled.count}>{shown.scheduled.count}</span></h2>
          {!data.daily && <DayCounts posts={scheduled}/>}
          {!data.daily && (data.user.admin ? <div className="row schedule-actions">
            <button className="buffer" onClick={() => show('buffer')}><Timer size={15}/>{interval(data.buffer)} buffer<ChevronDown size={14}/></button>
            <button className="buffer spread-action" onClick={() => show('buffer',{spread:true})}><Sun size={15}/>Spread over day</button>
          </div> : <small>{interval(data.buffer)} buffer</small>)}
        </div>
        <div className="stack">
          <Cards posts={shown.scheduled.posts} render={card} filter={filters.key}/>
          {filters.active ? !shown.scheduled.posts.length && <div className="empty"><CalendarClock/>
            <h3>{filters.matches.size ? 'No scheduled posts match' : 'No matching posts'}</h3>
            <p>Try a different author, phrase, link or filter.</p>
            <ClearFilters onClear={filters.clear}/>
          </div> : !scheduled.length && <div className="empty"><CalendarClock/><h3>No posts scheduled</h3><p>Add a link, save a post from X or drag a held post here.</p><button className="button" onClick={() => show('add')}><Plus size={16}/>Add post</button></div>}
        </div>
      </section>
      <section {...zone('hold')}>
        <div className="section-head">
          <h2><Inbox size={20}/>On hold <span className="count" key={shown.held.count}>{shown.held.count}</span></h2>
          <button className="icon help" title="How On hold works" onClick={() => show('help')}><CircleHelp size={17}/></button>
        </div>
        <div className="stack">
          <Cards posts={shown.held.posts} render={card} filter={filters.key}/>
          {held.length > 0 && !shown.held.posts.length && <p className="filter-none">No held posts match your filters.</p>}
          <div className="dropbox"><DropArt/><b>Drag posts here to hold</b><p>They’ll stay here until you schedule them.</p></div>
        </div>
      </section>
    </div>
  </MotionLayout>
}
