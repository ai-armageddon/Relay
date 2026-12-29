import React, { useState } from 'react'
import { ChevronDown, Clock3, Eye, Star } from 'lucide-react'
import { brand, destinationLabel, usePortal } from './shared'
import { dayName } from './Daily'
import './highlight-plan.css'

const describe = (bot,bots) => brand(bot.platform)+' · '+destinationLabel(bot,bots)
// The forecast is owner-only. Older servers don't send one.
const planFor = data => data.user.admin && Array.isArray(data.channelPlan?.entries) ? data.channelPlan : null

function PlannedPosts({title,items,today,start=1}) {
  const {show} = usePortal()
  if (!items.length) return null
  return <div className="plan-group">
    <h3>{title} <span className="count">{items.length}</span></h3>
    <ol start={start}>
      {items.map(({post,day,delayed,earlier},i)=><li key={post.id}>
        <button type="button" className="plan-post" title="View post preview" aria-haspopup="dialog" onClick={()=>show('preview',{post})}>
          <span className="plan-rank" aria-hidden="true">{start+i}</span>
          <span className="plan-day">{dayName(day,today)}{delayed && <small>Deferred</small>}{earlier && <small>Earlier slot</small>}</span>
          <span className="plan-text"><b>{post.authorName || post.handle || (post.webLink ? 'Web link' : 'X post')}</b><span>{post.text || post.url}</span></span>
          <Eye size={15} aria-hidden="true"/>
        </button>
      </li>)}
    </ol>
  </div>
}

export function HighlightPlan({onFilter}) {
  const {data,show,busy} = usePortal()
  const [open,setOpen] = useState(false)
  const main = data.user.admin && data.bots.find(bot=>bot.id===data.mainBotId)
  if (!main) return null
  const plan = planFor(data)
  const posts = new Map(data.posts.map(post=>[post.id,post]))
  // An overdue copy can still go out today.
  const items = (plan?.entries ?? []).filter(entry=>entry.botId===main.id && posts.has(entry.postId))
    .map(({postId,day,delayed,earlier})=>({post:posts.get(postId),day:day < plan.today ? plan.today : day,delayed,earlier}))
  const current = items.filter(item=>item.day===plan.today)
  const later = items.filter(item=>item.day>plan.today)
  const {dailyLimit,sentToday} = main
  const full = dailyLimit != null && sentToday >= dailyLimit
  return <section className="highlight-plan" aria-labelledby="highlight-plan-title">
    <div className="plan-strip">
      <div className="plan-name">
        <Star size={18} fill="currentColor" aria-hidden="true"/>
        <div><h2 id="highlight-plan-title">{describe(main,data.bots)}</h2><small>Main destination · Highlights only</small></div>
      </div>
      <dl>
        <div className={full ? 'full' : undefined}>
          <dt>Sent today</dt><dd>{sentToday ?? '–'}<span>{dailyLimit != null ? ' / '+dailyLimit : ' · No limit'}</span></dd>
        </div>
        {plan && <>
          <div><dt>Planned today</dt><dd>{current.length}</dd></div>
          <div><dt>Later</dt><dd>{later.length}</dd></div>
        </>}
      </dl>
      {plan && <button type="button" className="button" aria-expanded={open} aria-controls={open ? 'highlight-plan-posts' : undefined}
        onClick={()=>setOpen(!open)}>Review highlights<ChevronDown size={15} aria-hidden="true"/></button>}
    </div>
    {!plan && <small className="plan-note">The highlight forecast isn’t available right now.</small>}
    {plan && open && <div className="plan-posts" id="highlight-plan-posts">
      {items.length ? <div className="plan-scroll">
        <PlannedPosts title="Today" items={current} today={plan.today}/>
        <PlannedPosts title="Later" items={later} today={plan.today} start={current.length+1}/>
      </div> : <p>No highlights are scheduled here. Star a scheduled post and select the main destination to add it.</p>}
      <div className="plan-foot">
        <small>Estimated days{plan.timeZone ? ' in '+plan.timeZone.replaceAll('_',' ') : ''}. They can change with the queue and limits.</small>
        {!!items.length && <button type="button" className="small-link" disabled={busy}
          onClick={()=>{setOpen(false);onFilter(main.id)}}>Filter pending main copies</button>}
        <button type="button" className="small-link" disabled={busy} aria-haspopup="dialog" onClick={()=>show('channelLimits',{botId:main.id})}>Channel limits</button>
      </div>
    </div>}
  </section>
}

// Explain copies whose projected day differs from the card's current time.
export function RolloverNotice({post}) {
  const {data} = usePortal()
  const plan = planFor(data)
  if (!plan || post.state !== 'queued') return null
  const delays = plan.entries.filter(entry=>entry.postId===post.id && (entry.delayed || entry.earlier))
    .map(({botId,day})=>({bot:data.bots.find(bot=>bot.id===botId),day:dayName(day < plan.today ? plan.today : day,plan.today)}))
    .filter(({bot})=>bot)
  if (!delays.length) return null
  return <ul className="rollover-notice" aria-label="Estimated changes in delivery day">
    {delays.map(({bot,day})=><li key={bot.id}>
      <Clock3 size={14} aria-hidden="true"/>
      <span><b>{describe(bot,data.bots)}</b> may move to {['Today','Tomorrow'].includes(day) ? day.toLowerCase() : day} with the current schedule and limits.</span>
    </li>)}
  </ul>
}
