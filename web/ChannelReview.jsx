import React, { useState } from 'react'
import { Clock3, Eye, Link2, Star } from 'lucide-react'
import { BrandIcon, Dialog, brand, destinationLabel, isSample, usePortal } from './shared'
import { dayKey, dayName } from './Daily'
import './channel-review.css'

const pageSize = 25
const postCount = count => count+(count === 1 ? ' post' : ' posts')

// Uncapped destinations follow the card unless the server projects a
// different day. A limited partner can also move the entire pair.
function channelDays(data,bot) {
  if (bot.dailyLimit!=null || bot.id===data.mainBotId) return data.channelPlan
  const timeZone = data.limitTimeZone ?? data.daily?.timeZone
  if (!timeZone) return null
  const today = data.channelPlan?.today ?? dayKey(timeZone,Date.now())
  const changes = new Map()
  const delayedPairs = new Map()
  for (const entry of data.channelPlan?.entries ?? []) {
    if (entry.botId===bot.id) changes.set(entry.postId,entry)
    if (entry.delayed) delayedPairs.set(entry.postId,entry.day)
  }
  const entries = []
  for (const [i,post] of data.posts.entries()) {
    if (post.state!=='queued' || !Number.isFinite(post.scheduledAt) ||
        !post.deliveries.some(d=>d.status==='pending' && d.botId===bot.id)) continue
    const other = post.pairPosition && data.posts[i+(post.pairPosition===1 ? 1 : -1)]
    const delayedDay = other && (delayedPairs.get(post.id) || delayedPairs.get(other.id))
    entries.push(changes.get(post.id) ??
      {postId:post.id,botId:bot.id,day:delayedDay || dayKey(timeZone,post.scheduledAt),delayed:!!delayedDay})
  }
  return {today,timeZone,entries}
}

function pendingFor(data, bot, plan) {
  const posts = new Map(data.posts.map(post=>[post.id,post]))
  // An overdue copy can still go out today.
  const items = plan.entries.filter(entry=>entry.botId === bot.id && posts.has(entry.postId))
    .map(({postId,day,delayed,earlier})=>({post:posts.get(postId),day:day < plan.today ? plan.today : day,delayed,earlier}))
  const planned = new Set(items.map(({post})=>post.id))
  // The forecast leaves out copies it can't place, such as a pair over the limit.
  const unplanned = data.posts.filter(post=>post.state === 'queued' && !planned.has(post.id) &&
    (bot.id !== data.mainBotId || post.highlighted) &&
    post.deliveries.some(d=>d.botId === bot.id && d.status === 'pending')).length
  return {items,unplanned}
}

function groupByDay(items) {
  const days = new Map()
  for (const item of items) {
    if (!days.has(item.day)) days.set(item.day,[])
    days.get(item.day).push(item)
  }
  return [...days].sort(([a],[b])=>a < b ? -1 : 1)
}

function PendingPost({post,delayed,earlier}) {
  const {show} = usePortal()
  const name = post.authorName || (post.handle ? '@'+post.handle : post.webLink ? 'Web link' : 'X post')
  const more = post.links?.length ?? 0
  return <li>
    <button type="button" className="review-post" title="View post preview" aria-haspopup="dialog" onClick={()=>show('preview',{post})}>
      <span className="review-copy">
        <b>{name}</b>
        {post.text && <span className="review-text">{post.text.slice(0,240)}</span>}
        {(!post.text || !isSample(post)) && <span className="review-url">
          <span>{post.url}</span>{more > 0 && <span>+{more} {more === 1 ? 'link' : 'links'}</span>}
        </span>}
        {(post.highlighted || post.pairPosition || delayed || earlier) && <span className="review-labels">
          {post.highlighted && <span className="highlight"><Star size={12} fill="currentColor" aria-hidden="true"/>Highlight</span>}
          {post.pairPosition && <span><Link2 size={12} aria-hidden="true"/>Paired · {post.pairPosition} of 2</span>}
          {delayed && <span className="deferred"><Clock3 size={12} aria-hidden="true"/>Deferred</span>}
          {earlier && <span className="deferred"><Clock3 size={12} aria-hidden="true"/>May move earlier</span>}
        </span>}
      </span>
      <Eye size={16} aria-hidden="true"/>
    </button>
  </li>
}

function PendingDays({items,today}) {
  const [limit,setLimit] = useState(pageSize)
  let left = limit
  return <div className="review-days">
    {groupByDay(items).map(([day,entries])=>{
      const shown = entries.slice(0,left)
      left -= shown.length
      return shown.length > 0 && <section key={day} aria-labelledby={'review-'+day}>
        <h3 id={'review-'+day}>{dayName(day,today)} <span className="count">{entries.length}</span></h3>
        <ul>{shown.map(item=><PendingPost key={item.post.id} {...item}/>)}</ul>
      </section>
    })}
    {items.length > limit && <button type="button" className="small-link" onClick={()=>setLimit(limit+pageSize)}>
      Show more posts ({items.length-limit} left)
    </button>}
  </div>
}

function Review({botId}) {
  const {data,show,busy,viewDestination} = usePortal()
  const bot = data.bots.find(b=>b.id === botId)
  // The board refreshes while this is open. Don't carry the review over to an edited route.
  const [revision] = useState(bot?.revision)
  if (!bot) return <p role="alert" className="error">This channel is no longer connected. Close this window and review your destinations.</p>
  if (bot.revision !== revision) return <p role="alert" className="error">This channel’s connection changed. Reopen this window to review its upcoming deliveries.</p>

  const plan = channelDays(data,bot)
  const {items,unplanned} = plan ? pendingFor(data,bot,plan) : {items:[],unplanned:0}
  const today = plan ? items.filter(item=>item.day === plan.today).length : 0
  const {dailyLimit,sentToday} = bot
  const full = dailyLimit != null && sentToday >= dailyLimit
  const main = bot.id === data.mainBotId
  const details = [bot.name,bot.target].filter(Boolean).join(' · ')
  const blocked = data.deliveryEnabled !== true ? 'Delivery is disabled on the server.'
    : data.paused ? 'The pipeline is paused.' : data.manualOnly ? 'Automatic delivery is off.' : ''
  return <div className="channel-review">
    <div className={'review-channel '+bot.platform}>
      <BrandIcon platform={bot.platform} size={20}/>
      <div>
        <b>{brand(bot.platform)} · {destinationLabel(bot,data.bots)}</b>
        {details && <small>{details}</small>}
        {main && <small className="review-main"><Star size={12} fill="currentColor" aria-hidden="true"/>Main destination · Highlights only</small>}
        <button type="button" className="small-link" disabled={busy} aria-haspopup="dialog"
          onClick={()=>show('channelLimits',{botId})}>{dailyLimit==null ? 'Set daily limit' : 'Edit daily limit'}</button>
      </div>
    </div>
    <dl>
      <div className={full ? 'full' : undefined}>
        <dt>Sent today</dt>
        <dd>{sentToday ?? '–'}{dailyLimit != null && <span> / {dailyLimit}</span>}</dd>
        <dd className="review-limit">{dailyLimit == null ? 'No daily limit' : full ? 'Daily limit reached' : 'Daily limit'}</dd>
      </div>
      {plan && <>
        <div><dt>Planned today</dt><dd>{today}</dd></div>
        <div><dt>Later</dt><dd>{items.length-today}</dd></div>
        <div><dt>Total planned</dt><dd>{items.length}</dd></div>
      </>}
    </dl>
    <div className="row review-links">
      <button type="button" className="button" disabled={busy} onClick={()=>viewDestination(bot.id,'pipeline')}>Show in Pipeline</button>
      <button type="button" className="button" disabled={busy} onClick={()=>viewDestination(bot.id,'history')}>View History</button>
    </div>
    {blocked && <p className="review-note">{blocked} Scheduled posts won’t go out until this changes.</p>}
    {!plan ? <p className="review-note">The delivery forecast isn’t available right now.</p> : <>
      {unplanned > 0 && <p className="review-note">{postCount(unplanned)} for this channel {unplanned === 1 ? 'has' : 'have'} no estimated day. Check {unplanned === 1 ? 'it' : 'them'} in Pipeline.</p>}
      {items.length > 0 ? <PendingDays items={items} today={plan.today}/>
        : !unplanned && <div className="review-empty">
          <b>Nothing scheduled</b>
          <p>{main ? 'Star a scheduled post and select this destination to add it.' : 'Scheduled posts that include this channel will appear here.'}</p>
        </div>}
      {items.length > 0 && <small>Estimated days{plan.timeZone ? ' in '+plan.timeZone.replaceAll('_',' ') : ''}. They can change with the queue and limits.</small>}
    </>}
  </div>
}

// Owner-only and read-only. It shows the board state the portal already has.
export function ChannelReviewDialog({botId}) {
  const {data} = usePortal()
  if (!data.user.admin || data.historyOnly) return null
  return <Dialog title="Upcoming deliveries"><Review key={botId} botId={botId}/></Dialog>
}
