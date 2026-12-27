import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpDown, ChevronRight, Search } from 'lucide-react'
import { BrandIcon, Dialog, Footer, Picture, brand, destinationLabel, isSample, usePortal, when } from './shared'
import './pairs.css'

export const canPair = post => post?.canManage === true && !post.pairPosition &&
  ['held','queued'].includes(post.state) && post.deliveries.length > 0 && post.deliveries.every(d=>d.status==='pending')

function snapshot(post) {
  return {id:post.id, state:post.state, manual:!!post.manual, scheduledAt:post.scheduledAt ?? null,
    dayChoice:post.dayChoice ?? null, revisions:Object.fromEntries(post.deliveries.map(d=>[d.botId,d.revision ?? 0]))}
}

function Summary({post,review=false}) {
  const name = post.authorName || (post.handle ? '@'+post.handle : 'X post')
  return <span className="pair-summary">
    <Picture className="avatar" src={post.avatarUrl} initials={name[0].toUpperCase()}/>
    <span className="pair-copy">
      <strong>{name}</strong>
      <small>{post.state==='held' ? 'On hold' : (post.manual ? 'Custom · ' : review ? 'Currently · ' : '')+when(post.scheduledAt)}</small>
      {(post.text || !review) && <span>{post.text || post.url}</span>}
      {review && !isSample(post) && [post.url,...(post.links ?? [])].map(url=>
        <a className="pair-url" key={url} href={url} rel="noreferrer" target="_blank">{url}</a>)}
    </span>
  </span>
}

function Picker({post,choose}) {
  const {data} = usePortal()
  const [query,setQuery] = useState('')
  const [limit,setLimit] = useState(25)
  const candidates = data.posts.filter(p=>p.id!==post.id && canPair(p))
  const q = query.trim().toLowerCase()
  const matches = candidates.filter(p=>!q || [p.authorName,p.handle && '@'+p.handle,p.text,p.url,...(p.links ?? [])]
    .some(value=>value?.toLowerCase().includes(q)))
  return <div className="pair-picker">
    <div className="pair-source"><Summary post={post}/></div>
    {candidates.length ? <>
      <p>Choose another post to send back-to-back. You can swap the order before linking.</p>
      <div className="pair-search">
        <Search size={16} aria-hidden="true"/>
        <input type="search" aria-label="Search pipeline posts" placeholder="Search by author, text or link"
          value={query} onChange={e=>{setQuery(e.target.value);setLimit(25)}}/>
      </div>
      <div key={q} className="pair-results">
        {matches.slice(0,limit).map(p=><button type="button" key={p.id} onClick={()=>choose(p)}>
          <Summary post={p}/><ChevronRight size={16} aria-hidden="true"/>
        </button>)}
        {!matches.length && <p role="status">No matching posts. Try a different author, phrase or link.</p>}
        {matches.length>limit && <button type="button" className="small-link" onClick={()=>setLimit(limit+25)}>Show more posts</button>}
      </div>
    </> : <p>No other posts are ready to link. Choose an unpaired post you can manage in Scheduled or On hold. Each post needs at least one destination and no previous sends.</p>}
  </div>
}

function Review({pair,back}) {
  const {data,busy,submit} = usePortal()
  const [swapped,setSwapped] = useState(false)
  const heading = useRef(null)
  useEffect(()=>{heading.current.focus()},[])
  const order = swapped ? [pair[1],pair[0]] : pair
  const posts = order.map(saved=>data.posts.find(p=>p.id===saved.id))
  // Never silently accept new destinations or a change to On hold while reviewing.
  const changed = posts.some((p,i)=>!canPair(p) || JSON.stringify(snapshot(p))!==JSON.stringify(order[i]))
  function save(event) {
    event.preventDefault()
    if (!changed && !busy) submit('/posts/pair','POST',{first:order[0],second:order[1]},'Posts paired')
  }
  return <form className="pair-review" onSubmit={save}>
    <div className="row between">
      <h3 ref={heading} tabIndex={-1}>Send order</h3>
      {!changed && <button type="button" className="small-link" disabled={busy} onClick={()=>setSwapped(!swapped)}>
        <ArrowUpDown size={15}/>Swap order
      </button>}
    </div>
    {changed ? <p role="alert" className="error">The pipeline changed. Choose the posts again to review their schedules and destinations.</p> : <>
      <ol aria-live="polite">
        {posts.map(p=><li key={p.id}>
          <Summary post={p} review/>
          <div className="pair-routes">
            {p.deliveries.map(d=>{
              const bot = data.bots.find(b=>b.id===d.botId)
              return <span className={d.platform} key={d.botId}>
                <BrandIcon platform={d.platform} size={14}/>{brand(d.platform)} · {bot ? destinationLabel(bot,data.bots) : d.group}
              </span>
            })}
          </div>
        </li>)}
      </ol>
      <p>Both posts will share one automatic slot and keep their own destinations.
        {data.daily && posts.some(p=>p.dayChoice) && ' Relay respects the latest day you chose.'}
        {posts.some(p=>p.state==='held') && <b> Held posts will move to Scheduled.</b>}
        {posts.some(p=>p.manual) && <b> This replaces custom times.</b>}
        {data.deliveryEnabled && !data.paused && posts.some(p=>p.manual || p.state==='held') && ' Delivery could start right away.'}
      </p>
    </>}
    <button type="button" className="small-link" disabled={busy} onClick={back}><ArrowLeft size={15}/>Choose another post</button>
    <Footer label="Link posts" disabled={changed}/>
  </form>
}

export function PairPostsDialog({post}) {
  const {data,clearError} = usePortal()
  const [pair,setPair] = useState(null)
  return <Dialog title="Link posts">
    {data.manualOnly || !canPair(post) ? <p role="alert" className="error">This post is no longer available to link. Review it in the pipeline.</p>
      : pair ? <Review pair={pair} back={()=>{clearError();setPair(null)}}/>
      : <Picker post={post} choose={other=>setPair([snapshot(post),snapshot(other)])}/>}
  </Dialog>
}
