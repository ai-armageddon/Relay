import React, { useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Eye, Sun, Timer } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, Footer, Picture, usePortal } from './shared'
import './daily.css'

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const zones = Intl.supportedValuesOf?.('timeZone') ?? []
const formatClock = value => {
  const [hour,minute] = typeof value === 'number' ? [Math.floor(value/60),value%60] : value.split(':').map(Number)
  return (hour % 12 || 12) + ':' + String(minute).padStart(2,'0') + (hour < 12 ? ' AM' : ' PM')
}
const minutes = value => Number(value.slice(0,2))*60 + Number(value.slice(3))

export function windowLabel({start,end,timeZone,limit}) {
  return formatClock(start)+' – '+formatClock(end)+' · '+timeZone.replaceAll('_',' ')+(limit ? ' · Up to '+limit+' a day' : '')
}

// YYYY-MM-DD in a time zone, so dates compare and sort as strings.
export const dayKey = (timeZone, time) => new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(time)
const nextKey = key => new Date(Date.parse(key+'T12:00:00Z')+86400000).toISOString().slice(0,10)
export function dayName(key, today) {
  if (key === today) return 'Today'
  if (key === nextKey(today)) return 'Tomorrow'
  return new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric',
    year:key.slice(0,4) !== today.slice(0,4) ? 'numeric' : undefined}).format(Date.parse(key+'T12:00:00Z'))
}
const plural = (count, word) => count+' '+word+(count === 1 ? '' : 's')

// Next day and Earlier day keep the post automatic. The server answers with
// the new time, which says whether an earlier day had room.
export function useDayMove(onMoved) {
  const {data,change} = usePortal()
  return async (post, day) => {
    const zone = data.daily.timeZone
    const today = dayKey(zone,Date.now())
    const before = dayKey(zone,post.scheduledAt)
    const result = await change('/posts/'+post.id,'PATCH',{day})
    if (!result?.scheduledAt) return
    const after = dayKey(zone,result.scheduledAt)
    if (after === before) toast.error(day === 'previous' && data.daily.limit
      ? 'Earlier days are full. The daily limit is '+data.daily.limit+'.' : 'This post is already on its earliest day.')
    else toast.success('Moved to '+(dayName(after,today) === 'Today' ? 'today' : dayName(after,today)))
    onMoved?.(after,post.id)
  }
}

// For the post buffer, which has no timeline: a count per local day.
export function DayCounts({posts}) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const today = dayKey(zone,Date.now())
  const counts = new Map()
  for (const post of posts) {
    if (post.scheduledAt == null) continue
    const key = dayKey(zone,post.scheduledAt)
    counts.set(key,(counts.get(key) ?? 0)+1)
  }
  const keys = [...counts.keys()].sort()
  if (!keys.length) return null
  const shown = keys.slice(0,3)
  const later = keys.slice(3).reduce((sum,key)=>sum+counts.get(key),0)
  return <small className="day-counts">{shown.map(key=>dayName(key,today)+' '+counts.get(key)).join(' · ')}{later ? ' · Later '+later : ''}</small>
}

export function ScheduleSettings({spread}) {
  const {data,submit} = usePortal()
  const [daily,setDaily] = useState(spread ?? !!data.daily)
  const [start,setStart] = useState(data.daily?.start ?? '09:00')
  const [end,setEnd] = useState(data.daily?.end ?? '22:00')
  const [zone,setZone] = useState(data.daily?.timeZone ?? localZone)
  const [choices] = useState(()=>[...new Set([localZone,zone,'UTC',...zones])])
  const [gap,setGap] = useState(data.buffer)
  const [limit,setLimit] = useState(String(data.daily?.limit ?? ''))
  const invalid = daily && start && end && start >= end
  function save(event) {
    event.preventDefault()
    if (invalid) return
    const settings = daily ? {daily:{start,end,timeZone:zone,...(limit.trim() && {limit:Number(limit)})}} : {daily:null,buffer:Number(gap)}
    submit('/settings','PATCH',settings,daily ? 'Daily schedule updated' : 'Post buffer updated')
  }
  return <Dialog title="Automatic schedule">
    <form onSubmit={save}>
      <div className="choice schedule-choice">
        <button type="button" aria-pressed={!daily} onClick={()=>setDaily(false)}><Timer size={15}/>Post buffer</button>
        <button type="button" aria-pressed={daily} onClick={()=>setDaily(true)}><Sun size={16}/>Spread over day</button>
      </div>
      {daily ? <>
        <p>Relay spaces automatic posts evenly across the time left today. Adding or removing a post updates the remaining times.</p>
        <div className="window-fields">
          <label>Start<input type="time" required value={start} onChange={e=>setStart(e.target.value)}/></label>
          <label>End<input type="time" required value={end} onChange={e=>setEnd(e.target.value)}/></label>
        </div>
        {invalid && <p role="alert" className="error">End must be later than start on the same day.</p>}
        <label>Time zone
          <select value={zone} onChange={e=>setZone(e.target.value)}>
            {choices.map(name=>
              <option key={name} value={name}>{name.replaceAll('_',' ')}{name===localZone ? ' (local)' : ''}</option>)}
          </select>
        </label>
        <label>Posts per day <span className="optional">Optional</span>
          <input type="number" min="1" max="1440" step="1" inputMode="numeric" value={limit} placeholder="No limit" onChange={e=>setLimit(e.target.value)}/>
          <small>This covers the whole workspace. Overflow moves to the next day. Sent posts and custom times count. A pair counts as two. For separate limits, use Settings → Channel limits.</small>
        </label>
        <small>Each minute has one slot. Paired posts share a slot and go out back-to-back. When the window closes or fills up, the rest start the next day. Posts on hold and custom times stay as they are. Use <b>Next day</b> on a post to keep it for a later day.</small>
      </> : <>
        <label>Minutes between posts<input type="number" required name="buffer" min="1" max="10080" value={gap} onChange={e=>setGap(e.target.value)}/></label>
        <p>Automatic times will update. Paired posts go out back-to-back with no buffer between them. Posts with a custom time will keep their schedule.</p>
      </>}
      <Footer label={daily ? 'Save schedule' : 'Save buffer'} disabled={!!invalid}/>
    </form>
  </Dialog>
}

function DayTrack({posts, daily, focus, today, onMoved}) {
  const {show,busy} = usePortal()
  const [selected,setSelected] = useState(focus ?? null)
  const move = useDayMove(onMoved)
  const index = Math.max(0,posts.findIndex(p=>p.id===selected))
  const post = posts[index]
  const last = posts.length-1
  const name = post.authorName || post.handle || 'X post'
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:daily.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  // Fit the remaining slots to the track, even late in the day. Keep the
  // configured window above the plot so its limits are always visible.
  const times = posts.map(p=>minutes(clock.format(p.scheduledAt)))
  const start = minutes(daily.start)
  const end = minutes(daily.end)
  const firstAt = posts[0].scheduledAt
  const span = posts[last].scheduledAt-firstAt
  // A pair shares one mark, even on days with no other slots. Keep both
  // entries in the slider so Previous and Next can preview each post.
  const points = posts.map(p=>span ? (p.scheduledAt-firstAt)/span : (times[0]-start)/(end-start))
  const marks = points.flatMap((x,i)=>x===points[i-1] ? [] : [{x,id:posts[i].id}])
  const time = formatClock(times[index])
  const ticks = [0]
  for (let i=1; i<last; i++) {
    if (points[i]-points[ticks.at(-1)]>=0.12 && points[i]<=0.88) ticks.push(i)
  }
  if (span) ticks.push(last)
  const center = ticks.find(i=>points[i]>=0.32 && points[i]<=0.68)
  function select(i) { setSelected(posts[Math.max(0,Math.min(last,i))].id) }
  function seek(event) {
    const {left,width} = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX-left)/width
    let best = 0
    for (let i=1;i<points.length;i++) if (Math.abs(x-points[i]) < Math.abs(x-points[best])) best = i
    select(best)
  }
  function keyDown(event) {
    const move = {ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,Home:0,End:last}
    if (Object.hasOwn(move,event.key)) {
      event.preventDefault()
      select(move[event.key])
    }
  }
  return <>
    <div className="day-track" role="slider" tabIndex={0} aria-label="Automatic post timeline"
      aria-valuemin={1} aria-valuemax={posts.length} aria-valuenow={index+1}
      aria-valuetext={time+' · '+name+(post.pairPosition ? ' · Paired post '+post.pairPosition+' of 2' : '')}
      onKeyDown={keyDown} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);seek(e)}}
      onPointerMove={e=>{if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e)}}>
      <svg aria-hidden="true" viewBox="0 0 1000 32" preserveAspectRatio="none">
        <path d="M0 16H1000" stroke="#e8e7e4" strokeWidth="3"/>
        <g stroke="#fa865e" strokeLinecap="round">
          {marks.length>60
            ? <path className="day-mark" key={last} d={marks.map(({x})=>'M'+(1000*x)+' 9v14').join('')} strokeWidth={2} vectorEffect="non-scaling-stroke"/>
            : marks.map(({x,id})=><path className="day-mark" key={id} d="M0 9v14" strokeWidth={4}
                vectorEffect="non-scaling-stroke" style={{transform:'translateX('+x*1000+'px)'}}/>)}
        </g>
      </svg>
      <span className="day-cursor" style={{left:points[index]*100+'%'}}/>
    </div>
    <div className="day-axis" aria-hidden="true">
      {span ? ticks.map(i=><span key={posts[i].id} style={{left:points[i]*100+'%'}}
        className={i!==0 && i!==last && i!==center ? 'minor' : ''}>
        {formatClock(times[i])}
      </span>) : <><span>{formatClock(start)}</span><span style={{left:'100%'}}>{formatClock(end)}</span></>}
    </div>
    <div className="day-detail row">
      <button className="day-preview" onClick={()=>show('preview',{post})} title="View post preview">
        <time key={post.scheduledAt} dateTime={new Date(post.scheduledAt).toISOString()}>{time}</time>
        {post.pairPosition && <span>Paired · {post.pairPosition} of 2</span>}
        <Picture key={post.id} className="avatar" src={post.avatarUrl} initials={name[0].toUpperCase()}/>
        <b key={'name-'+post.id}>{name}</b><span key={'text-'+post.id}>{post.text || post.url}</span><Eye size={15}/>
      </button>
      {post.canManage && <div className="row day-moves">
        {dayKey(daily.timeZone,post.scheduledAt) > today && <button className="small-link" disabled={busy} title="Let this post go out on an earlier day"
          onClick={()=>move(post,'previous')}><ChevronsLeft size={15}/>Earlier day</button>}
        <button className="small-link" disabled={busy} title="Keep this post for the next day. Relay still picks the time."
          onClick={()=>move(post,'next')}>Next day<ChevronsRight size={15}/></button>
      </div>}
      <div className="row day-arrows">
        <button className="icon" aria-label="Previous post" disabled={!index} onClick={()=>select(index-1)}><ChevronLeft size={16}/></button>
        <small>{index+1} / {posts.length}</small>
        <button className="icon" aria-label="Next post" disabled={index===last} onClick={()=>select(index+1)}><ChevronRight size={16}/></button>
      </div>
    </div>
  </>
}

export function DailyTimeline({scheduled}) {
  const {data:{daily,user,sentToday},show} = usePortal()
  const [selectedDate,setDate] = useState(null)
  const [focus,setFocus] = useState(null)
  const today = dayKey(daily.timeZone,Date.now())
  // Every post going out that day, including custom times. Pairs count as two.
  const counts = new Map()
  const byDate = new Map()
  for (const post of scheduled) {
    if (post.scheduledAt == null) continue
    const day = dayKey(daily.timeZone,post.scheduledAt)
    counts.set(day,(counts.get(day) ?? 0)+1)
    if (post.manual || post.state !== 'queued') continue
    if (!byDate.has(day)) byDate.set(day,[])
    byDate.get(day).push(post)
  }
  if (sentToday && !counts.has(today)) counts.set(today,0)
  const dates = [...counts.keys()].sort()
  const index = Math.max(0,dates.indexOf(selectedDate))
  const date = dates[index]
  const posts = byDate.get(date)
  const custom = (counts.get(date) ?? 0)-(posts?.length ?? 0)
  // The limit covers the whole workspace. Only the owner sees every post.
  const used = day => (counts.get(day) ?? 0)+(day === today && user.admin ? sentToday ?? 0 : 0)
  function moved(day,id) { setDate(day); setFocus(id) }
  return <section className="daily-timeline" aria-label="Daily schedule">
    <div className="row between day-header">
      <div className="row day-heading">
        <h2><Sun size={19}/>Spread over day</h2>
        <small>{windowLabel(daily)}</small>
      </div>
      {user.admin && <button className="small-link" onClick={()=>show('buffer')}>Edit schedule</button>}
    </div>
    {dates.length ? <>
      <div className="day-chips" role="group" aria-label="Posts per day">
        {dates.map(day => {
          const full = user.admin && daily.limit && used(day) >= daily.limit
          return <button key={day} type="button" aria-pressed={day===date} className={full ? 'full' : undefined}
            onClick={()=>{setDate(day);setFocus(null)}}>
            <b>{dayName(day,today)}</b>
            <span>{plural(counts.get(day),'post')}{day===today && user.admin && sentToday ? ' · '+sentToday+' sent' : ''}</span>
            {user.admin && daily.limit && <small>{used(day)} / {daily.limit}</small>}
          </button>
        })}
      </div>
      <div className="row day-date">
        <small>{posts ? plural(posts.length,'automatic post') : 'No automatic posts'}{custom > 0 ? ' · '+custom+' at a custom time' : ''}</small>
      </div>
      {posts ? <DayTrack key={date+(focus ?? '')} posts={posts} daily={daily} focus={focus} today={today} onMoved={moved}/>
        : <p>{date===today && !counts.get(date) ? plural(sentToday,'post')+' sent today. Nothing else is scheduled.' : 'Only custom times this day.'}</p>}
    </> : <p>Your next automatic post will appear here.</p>}
  </section>
}
