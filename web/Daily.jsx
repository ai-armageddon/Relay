import React, { useState } from 'react'
import { ChevronLeft, ChevronRight, Eye, Sun, Timer } from 'lucide-react'
import { Dialog, Footer, Picture, usePortal } from './shared'
import './daily.css'

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const zones = Intl.supportedValuesOf?.('timeZone') ?? []
const formatClock = value => {
  const [hour,minute] = typeof value === 'number' ? [Math.floor(value/60),value%60] : value.split(':').map(Number)
  return (hour % 12 || 12) + ':' + String(minute).padStart(2,'0') + (hour < 12 ? ' AM' : ' PM')
}
const minutes = value => Number(value.slice(0,2))*60 + Number(value.slice(3))

export function windowLabel({start,end,timeZone}) {
  return formatClock(start)+' – '+formatClock(end)+' · '+timeZone.replaceAll('_',' ')
}

export function ScheduleSettings({spread}) {
  const {data,submit} = usePortal()
  const [daily,setDaily] = useState(spread ?? !!data.daily)
  const [start,setStart] = useState(data.daily?.start ?? '09:00')
  const [end,setEnd] = useState(data.daily?.end ?? '22:00')
  const [zone,setZone] = useState(data.daily?.timeZone ?? localZone)
  const [choices] = useState(()=>[...new Set([localZone,zone,'UTC',...zones])])
  const [gap,setGap] = useState(data.buffer)
  const invalid = daily && start && end && start >= end
  function save(event) {
    event.preventDefault()
    if (invalid) return
    const settings = daily ? {daily:{start,end,timeZone:zone}} : {daily:null,buffer:Number(gap)}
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
        <small>Each minute has one slot. Paired posts share a slot and go out back-to-back. When the window closes or fills up, the rest start the next day. Posts on hold and custom times stay as they are.</small>
      </> : <>
        <label>Minutes between posts<input type="number" required name="buffer" min="1" max="10080" value={gap} onChange={e=>setGap(e.target.value)}/></label>
        <p>Automatic times will update. Paired posts go out back-to-back with no buffer between them. Posts with a custom time will keep their schedule.</p>
      </>}
      <Footer label={daily ? 'Save schedule' : 'Save buffer'} disabled={!!invalid}/>
    </form>
  </Dialog>
}

function DayTrack({posts, daily}) {
  const {show} = usePortal()
  const [selected,setSelected] = useState(null)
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
      <div className="row day-arrows">
        <button className="icon" aria-label="Previous post" disabled={!index} onClick={()=>select(index-1)}><ChevronLeft size={16}/></button>
        <small>{index+1} / {posts.length}</small>
        <button className="icon" aria-label="Next post" disabled={index===last} onClick={()=>select(index+1)}><ChevronRight size={16}/></button>
      </div>
    </div>
  </>
}

export function DailyTimeline({scheduled}) {
  const {data:{daily,user},show} = usePortal()
  const [selectedDate,setDate] = useState(null)
  const format = new Intl.DateTimeFormat('en-US',{timeZone:daily.timeZone,weekday:'short',month:'short',day:'numeric',year:'numeric'})
  const byDate = new Map()
  for (const post of scheduled) {
    if (post.manual || post.state !== 'queued') continue
    const day = format.format(post.scheduledAt)
    if (!byDate.has(day)) byDate.set(day,[])
    byDate.get(day).push(post)
  }
  const dates = [...byDate.keys()]
  const index = Math.max(0,dates.indexOf(selectedDate))
  const date = dates[index]
  const posts = byDate.get(date)
  return <section className="daily-timeline" aria-label="Daily schedule">
    <div className="row between day-header">
      <div className="row day-heading">
        <h2><Sun size={19}/>Spread over day</h2>
        <small>{windowLabel(daily)}</small>
      </div>
      {user.admin && <button className="small-link" onClick={()=>show('buffer')}>Edit schedule</button>}
    </div>
    {posts ? <>
      <div className="row day-date">
        {dates.length>1 && <button className="icon" aria-label="Previous day" disabled={index===0} onClick={()=>setDate(dates[index-1])}><ChevronLeft size={15}/></button>}
        <b>{date===format.format(Date.now()) ? 'Today' : date}</b>
        {dates.length>1 && <button className="icon" aria-label="Next day" disabled={index===dates.length-1} onClick={()=>setDate(dates[index+1])}><ChevronRight size={15}/></button>}
        <small>{posts.length} automatic {posts.length===1 ? 'post' : 'posts'}</small>
      </div>
      <DayTrack key={date} posts={posts} daily={daily}/>
    </> : <p>Your next automatic post will appear here.</p>}
  </section>
}
