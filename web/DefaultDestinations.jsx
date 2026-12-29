import React, { useState } from 'react'
import { ChevronRight, ListChecks } from 'lucide-react'
import { BrandIcon, Dialog, Footer, brand, destinationLabel, flip, usePortal } from './shared'
import { DestinationSearch, useDestinationSearch } from './DestinationSearch'
import './default-destinations.css'

const regular = data => data.bots.filter(bot=>bot.id !== data.mainBotId)
const describe = (bot,bots) => brand(bot.platform)+' · '+destinationLabel(bot,bots)

function ChangedDefaults({bots,state}) {
  const {data}=usePortal()
  if (!bots.length) return null
  if (bots.length<=3) return <p>
    <b>{bots.map(bot=>describe(bot,data.bots)).join(', ')}</b> will start {state}.
  </p>
  return <details>
    <summary>{bots.length} channels will start {state}.</summary>
    <ul>{bots.map(bot=><li key={bot.id}>{describe(bot,data.bots)}</li>)}</ul>
  </details>
}

// Channels that start selected on a new post. Null follows every regular channel.
export function defaultIds(data) {
  const saved = data.captureDefaults ?? null
  return regular(data).map(bot=>bot.id).filter(id=>saved === null || saved.includes(id))
}

export function DefaultDestinationsSetting() {
  const {data,show} = usePortal()
  const total = regular(data).length
  const count = defaultIds(data).length
  const summary = !total ? data.user.admin
    ? data.bots.length ? 'The main destination takes highlights only. Connect another channel to choose your defaults.' : 'Connect a channel to choose your defaults.'
    : 'No regular channels assigned to you, so new posts start on hold. Ask the administrator for access.'
    : (data.captureDefaults ?? null) === null ? 'All regular channels start selected on your new posts.'
    : count ? count+' of '+total+(total === 1 ? ' channel starts' : ' channels start')+' selected on your new posts.'
    : 'No channels selected. Your new posts start on hold.'
  return <div className="setting-item defaults-setting">
    <ListChecks size={18} aria-hidden="true"/>
    <div><b>Your default destinations</b><small>{summary}</small></div>
    <button className="button" disabled={!total} aria-haspopup="dialog" onClick={()=>show('defaults')}>Default destinations<ChevronRight size={15} aria-hidden="true"/></button>
  </div>
}

const snapshot = data => ({
  previous:data.captureDefaults ?? null, revisions:data.defaultRevisions ?? {}, bots:regular(data), selected:defaultIds(data),
})
const fingerprint = ({previous,revisions,bots}) => JSON.stringify([
  previous && [...previous].sort(), Object.entries(revisions).sort(([a],[b])=>a < b ? -1 : 1), bots.map(bot=>bot.id).sort(),
])

export function DefaultDestinationsDialog() {
  const {data,busy,submit,clearError} = usePortal()
  // The board refreshes while this is open. Choices apply to what was first shown.
  const [initial] = useState(()=>snapshot(data))
  const [custom,setCustom] = useState(initial.previous !== null)
  const [ids,setIds] = useState(initial.selected)
  const [acknowledged,setAcknowledged] = useState(false)
  const {previous,revisions,bots} = initial
  const search = useDestinationSearch(bots)
  const stale = fingerprint(snapshot(data)) !== fingerprint(initial)
  const targets = custom ? bots.map(bot=>bot.id).filter(id=>ids.includes(id)) : null
  const selectedInView = ids.filter(id=>search.ids.has(id)).length
  const elsewhere = ids.length-selectedInView
  const changed = custom !== (previous !== null) ||
    (custom && (targets.length !== previous.length || targets.some(id=>!previous.includes(id))))
  const added = bots.filter(bot=>(!custom || ids.includes(bot.id)) && !initial.selected.includes(bot.id))
  const removed = bots.filter(bot=>custom && !ids.includes(bot.id) && initial.selected.includes(bot.id))
  const empty = custom && !targets.length
  const blocked = stale || !changed || !bots.length || (empty && !acknowledged)
  // An acknowledgement covers only the choice it was given for.
  function choose(update) { setAcknowledged(false); update() }
  function setShown(on) {
    clearError()
    choose(()=>setIds(current=>on ? [...new Set([...current,...search.ids])] : current.filter(id=>!search.ids.has(id))))
  }
  function save(event) {
    event.preventDefault()
    if (busy || blocked) return
    submit('/settings/default-destinations','PATCH',{targets,previous,revisions},'Your default destinations are saved')
  }
  return <Dialog title="Your default destinations">
    <form onSubmit={save} onChange={clearError} className="defaults-form">
      <p>Choose which channels start selected when you add a post from {data.telegramInbox ? 'X, Relay or your Telegram inbox' : 'X or Relay'}. You can still change the channels on each post.</p>
      <p className="defaults-scope"><b>Only your future posts change.</b> Posts already in Relay, other people’s defaults and team access stay as they are.</p>
      <fieldset disabled={busy || stale}>
        <legend>Start new posts with</legend>
        <div className="defaults-modes">
          <label className="access-option">
            <input type="radio" name="defaults" checked={!custom} onChange={()=>choose(()=>setCustom(false))}/>
            <span>All regular channels<small>Includes channels you get access to later.</small></span>
          </label>
          <label className="access-option">
            <input type="radio" name="defaults" checked={custom} onChange={()=>choose(()=>setCustom(true))}/>
            <span>Only channels I choose<small>New channels stay off until you select them here.</small></span>
          </label>
        </div>
      </fieldset>
      {custom && <fieldset disabled={busy || stale} aria-describedby="defaults-help">
        <legend>Channels · {targets.length} of {bots.length} selected</legend>
        <DestinationSearch search={search} label="Search default destinations">
          {elsewhere>0 && elsewhere+' selected outside this search.'}
        </DestinationSearch>
        {bots.length>1 && <div className="row default-actions">
          <button type="button" className="small-link" disabled={selectedInView===search.ids.size}
            onClick={()=>setShown(true)}>{search.query ? 'Select shown' : 'Select all'}</button>
          <button type="button" className="small-link" disabled={!selectedInView}
            onClick={()=>setShown(false)}>{search.query ? 'Clear shown' : 'Clear all'}</button>
        </div>}
        <div className="access-options">
          {search.matches.map(bot=><label className={'access-option '+bot.platform} key={bot.id}>
            <input type="checkbox" checked={ids.includes(bot.id)} onChange={()=>choose(()=>setIds(current=>flip(current,bot.id)))}/>
            <BrandIcon platform={bot.platform} size={18}/>
            <span>{describe(bot,data.bots)}{bot.target && <small>{[bot.name,bot.target].filter(Boolean).join(' · ')}</small>}</span>
          </label>)}
        </div>
        <small id="defaults-help">If you lose access to a channel, or it is disconnected or becomes the main destination, Relay removes it from this list. It won’t come back on its own.</small>
      </fieldset>}
      {data.mainBotId && <small>The main destination isn’t listed. It is added only when you mark a post as a highlight in Relay.</small>}
      {empty && !stale && <label className="check access-warning defaults-empty">
        <input type="checkbox" checked={acknowledged} disabled={busy} onChange={e=>setAcknowledged(e.target.checked)}/>
        <span>Start my new posts on hold. They won’t be scheduled until I choose channels and schedule them.</span>
      </label>}
      {stale ? !busy && <p className="error" role="alert">Your defaults or available channels changed. Nothing was saved from this window. Reopen it to review the latest settings.</p>
        : <div role="status" className="defaults-impact">{changed && <>
          <ChangedDefaults bots={added} state="selected"/>
          <ChangedDefaults bots={removed} state="unselected"/>
          {!added.length && !removed.length && <p>The same channels stay selected. {custom ? 'Channels added later won’t be.' : 'Channels added later will be too.'}</p>}
        </>}</div>}
      <Footer label="Save my defaults" disabled={blocked}/>
    </form>
  </Dialog>
}
