import React, { useState } from 'react'
import { ChevronRight, Star } from 'lucide-react'
import { BrandIcon, Dialog, Footer, brand, destinationLabel, usePortal } from './shared'
import { DestinationSearch, useDestinationSearch } from './DestinationSearch'
import './highlight-settings.css'

const describe = (bot,bots) => brand(bot.platform)+' · '+destinationLabel(bot,bots)

export function HighlightSettings() {
  const {data,show} = usePortal()
  const main = data.bots.find(bot=>bot.id===data.mainBotId)
  return <div className="setting-item main-setting">
    <Star size={18} fill={main ? 'currentColor' : 'none'} aria-hidden="true"/>
    <div>
      <b>{main ? describe(main,data.bots) : 'Highlights'}</b>
      <small>{main ? 'Receives highlighted posts only.' : data.bots.length
        ? 'Reserve one destination for highlighted posts.' : 'Connect a destination to reserve it for highlights.'}</small>
    </div>
    <button className="button" disabled={!data.bots.length} aria-haspopup="dialog" onClick={()=>show('mainDestination')}>
      Main destination<ChevronRight size={15} aria-hidden="true"/>
    </button>
  </div>
}

function AffectedPosts({posts,botId}) {
  const [limit,setLimit]=useState(10)
  if (!posts.length) return null
  return <details className="main-review">
    <summary>Review affected posts ({posts.length})</summary>
    <ol>{posts.slice(0,limit).map(post=>{
      const others=post.deliveries.filter(d=>d.botId!==botId)
      const pending=others.filter(d=>d.status!=='sent').length
      const change=pending ? pending+(pending===1 ? ' other destination remains' : ' other destinations remain')
        : others.length ? 'Moves to History' : post.state==='held' ? 'Stays on hold' : 'Moves to On hold'
      return <li key={post.id}>
        <b>{post.authorName || (post.handle ? '@'+post.handle : post.url)}</b>
        {post.text ? <span>{post.text.slice(0,180)}</span>
          : (post.authorName || post.handle) && <span>{post.url}</span>}
        <small>{change}{!pending && !!post.pairPosition && ' · Separates the pair'}</small>
      </li>
    })}</ol>
    {limit<posts.length && <button className="small-link" type="button" onClick={()=>setLimit(limit+10)}>
      Show more posts ({posts.length-limit} left)
    </button>}
  </details>
}

export function MainDestinationDialog() {
  const {data,busy,submit,clearError} = usePortal()
  const {bots,mainBotId=null} = data
  const search=useDestinationSearch(bots)
  const [initial] = useState(()=>bots.find(bot=>bot.id===mainBotId) ?? null)
  const [choice,setChoice] = useState(initial)
  const selectedId = choice?.id ?? null
  const changed = selectedId !== mainBotId
  const stale = (initial?.id ?? null) !== mainBotId || [initial,choice].some(saved=>saved &&
    !bots.some(bot=>bot.id===saved.id && bot.revision===saved.revision))
  const impactChanged = choice && changed && choice.impact!==(data.mainImpact?.[choice.id] ?? null)
  const affected = choice && changed ? data.posts.filter(p=>!p.highlighted &&
    p.deliveries.some(d=>d.botId===choice.id && ['pending','failed'].includes(d.status))) : []
  function choose(bot) {
    clearError()
    setChoice({...bot,impact:data.mainImpact?.[bot.id] ?? null})
  }
  function save(event) {
    event.preventDefault()
    if (busy || stale || impactChanged || !changed) return
    submit('/settings/highlights','PATCH',{
      mainBotId:selectedId,previousMainBotId:mainBotId,revision:choice?.revision ?? null,
      review:{previousRevision:initial?.revision ?? null,affected:choice?.impact ?? null}
    },choice ? 'Main destination saved' : 'Main destination cleared')
  }
  return <Dialog title="Main destination">
    <form onSubmit={save} onChange={clearError} className="main-choice">
      <p>Only highlighted posts can go to the main destination. Marking a post as a highlight selects it automatically. Other destinations stay as selected.</p>
      <fieldset disabled={busy || stale}>
        <legend>Choose a destination</legend>
        <DestinationSearch search={search} label="Search main destinations">
          {selectedId && !search.ids.has(selectedId) && 'The selected channel stays visible.'}
        </DestinationSearch>
        <div className="access-options">
          <label className="access-option main-none">
            <input type="radio" name="main" checked={!choice} onChange={()=>setChoice(null)}/>
            No main destination
          </label>
          {bots.filter(bot=>search.ids.has(bot.id) || bot.id===selectedId).map(bot=><label className={'access-option '+bot.platform} key={bot.id}>
            <input type="radio" name="main" checked={selectedId===bot.id} onChange={()=>choose(bot)}/>
            <BrandIcon platform={bot.platform} size={18}/>
            <span>{describe(bot,bots)}<small>{bot.name} · {bot.target}</small></span>
          </label>)}
        </div>
      </fieldset>
      {stale ? <p className="error" role="alert">The main destination or a connection changed. Reopen this window to review the latest settings.</p>
        : impactChanged ? <p className="error" role="alert">The affected posts changed since you selected this destination. <button type="button"
          className="small-link" disabled={busy} onClick={()=>choose(choice)}>Review updated posts</button></p>
        : changed && <div className="main-impact">
          {choice && <p className="access-warning" role="status">
            {affected.length ? <b>{affected.length} {affected.length===1 ? 'post is' : 'posts are'} affected. </b> : null}
            Relay removes pending and failed deliveries here for posts without a highlight. Posts left without any destinations go on hold. Sent messages stay in place.
          </p>}
          {choice && <AffectedPosts key={choice.id} posts={affected} botId={choice.id}/>}
          {initial && <p><b>{describe(initial,bots)}</b> will accept ordinary posts again. It will be selected for accounts using all regular channels.</p>}
          <small>Relay won’t add destinations to existing posts.</small>
        </div>}
      <Footer label="Save main destination" disabled={stale || !!impactChanged || !changed}/>
    </form>
  </Dialog>
}

export function MainAllowance({main}) {
  const {data} = usePortal()
  if (!data.user.admin || main?.dailyLimit==null || main.sentToday==null) return null
  const plan=data.channelPlan
  const planned=plan?.entries?.filter(e=>e.botId===main.id && e.day===plan.today).length
  const full=main.sentToday>=main.dailyLimit
  return <small className="main-allowance" role="status">
    <b>{destinationLabel(main,data.bots)}</b> · {main.sentToday} of {main.dailyLimit} sent today
    {planned!=null && ' · '+planned+' already planned today'}. {full
      ? 'Today’s limit is full. New copies wait for another day.'
      : 'Extra copies wait for an open day.'}
  </small>
}

export function HighlightChoice({checked,onChange,mainSelected}) {
  const {data,busy} = usePortal()
  if (data.canHighlight===false) return null
  const main = data.bots.find(b=>b.id===data.mainBotId)
  return <div className="highlight-choice">
    <label className="row check">
      <input type="checkbox" aria-describedby="highlight-help" checked={checked} disabled={busy} onChange={e=>onChange(e.target.checked)}/>
      <Star size={15} fill={checked ? 'currentColor' : 'none'} aria-hidden="true"/>Highlight
    </label>
    <small id="highlight-help">{main ? 'Checking this selects '+describe(main,data.bots)+'. You can still adjust the destinations below.'
      : 'Mark this post in Relay. No main destination is set.'}</small>
    {checked && mainSelected && <MainAllowance main={main}/>}
  </div>
}
