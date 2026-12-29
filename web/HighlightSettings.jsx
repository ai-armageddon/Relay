import React, { useState } from 'react'
import { ChevronRight, Star } from 'lucide-react'
import { BrandIcon, Dialog, Footer, brand, destinationLabel, usePortal } from './shared'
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

export function MainDestinationDialog() {
  const {data,busy,submit,clearError} = usePortal()
  const {bots,mainBotId=null} = data
  const [initial] = useState(()=>bots.find(bot=>bot.id===mainBotId) ?? null)
  const [choice,setChoice] = useState(initial)
  const selectedId = choice?.id ?? null
  const changed = selectedId !== mainBotId
  const stale = (initial?.id ?? null) !== mainBotId || [initial,choice].some(saved=>saved &&
    !bots.some(bot=>bot.id===saved.id && bot.revision===saved.revision))
  const affected = choice && changed ? data.posts.filter(p=>!p.highlighted &&
    p.deliveries.some(d=>d.botId===choice.id && ['pending','failed'].includes(d.status))).length : 0
  function save(event) {
    event.preventDefault()
    if (busy || stale || !changed) return
    submit('/settings/highlights','PATCH',{
      mainBotId:selectedId,previousMainBotId:mainBotId,revision:choice?.revision ?? null
    },choice ? 'Main destination saved' : 'Main destination cleared')
  }
  return <Dialog title="Main destination">
    <form onSubmit={save} onChange={clearError} className="main-choice">
      <p>Only highlighted posts can go to the main destination. Marking a post as a highlight selects it automatically. Other destinations stay as selected.</p>
      <fieldset disabled={busy || stale}>
        <legend>Choose a destination</legend>
        <div className="access-options">
          <label className="access-option main-none">
            <input type="radio" name="main" checked={!choice} onChange={()=>setChoice(null)}/>
            No main destination
          </label>
          {bots.map(bot=><label className={'access-option '+bot.platform} key={bot.id}>
            <input type="radio" name="main" checked={selectedId===bot.id} onChange={()=>setChoice(bot)}/>
            <BrandIcon platform={bot.platform} size={18}/>
            <span>{brand(bot.platform)} · {bot.group}<small>{bot.name} · {bot.target}</small></span>
          </label>)}
        </div>
      </fieldset>
      {stale ? <p className="error" role="alert">The main destination or a connection changed. Reopen this window to review the latest settings.</p>
        : changed && <div role="status" className="main-impact">
          {choice && <p className="access-warning">
            {affected ? <b>{affected} {affected===1 ? 'post is' : 'posts are'} affected. </b> : null}
            Relay removes pending and failed deliveries here for posts without a highlight. Posts left without any destinations go on hold. Sent messages stay in place.
          </p>}
          {initial && <p><b>{describe(initial,bots)}</b> will accept ordinary posts again. It will be selected for accounts using all regular channels.</p>}
          <small>Relay won’t add destinations to existing posts.</small>
        </div>}
      <Footer label="Save main destination" disabled={stale || !changed}/>
    </form>
  </Dialog>
}

export function HighlightChoice({checked,onChange}) {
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
  </div>
}
