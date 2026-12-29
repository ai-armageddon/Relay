import React, { useEffect, useState } from 'react'
import { Check, Hash, MessageSquare, RefreshCw, Search } from 'lucide-react'
import { BrandIcon, Dialog, flip, usePortal } from './shared'
import './discovery.css'

function optionsFor(result, source, bots) {
  const discord = source.platform === 'discord'
  const connected = new Set(bots.filter(b=>b.platform === source.platform && (discord || b.target === source.target))
    .map(b=>discord ? b.target : String(b.threadId)))
  return (discord ? result.channels : result.topics).map(item=>{
    const id = discord ? item.id : String(item.threadId)
    const status = connected.has(id) ? 'Connected' : item.closed ? 'Closed' : ''
    const name = item.name || 'Topic '+id
    const detail = discord ? [item.category,id].filter(Boolean).join(' · ') : item.name ? 'Topic '+id : 'Name unavailable'
    return {id,status,name,detail}
  })
}

export function DiscoverDestinations({id,added}) {
  const {data,busy,show,close,change,clearError} = usePortal()
  const current = data.bots.find(b=>b.id===id)
  const [source] = useState(current)
  const [result,setResult] = useState(null)
  const [looking,setLooking] = useState(false)
  const [query,setQuery] = useState('')
  const [selected,setSelected] = useState([])
  const [dedicated,setDedicated] = useState(false)
  const stale = !current || !source || current.accountId !== source.accountId ||
    current.revision !== source.revision || current.accountRevision !== source.accountRevision
  const discord = source?.platform === 'discord'
  const kind = discord ? 'channel' : 'topic'
  const title = discord ? 'Find channels' : 'Find topics'
  const path = '/bots/'+id
  async function scan() {
    if (busy || stale || (!discord && !dedicated)) return
    setLooking(true)
    setResult(null)
    setSelected([])
    setQuery('')
    const {revision,accountRevision} = source
    const found = await change(path+'/discover','POST',{revision,accountRevision,...(!discord && {dedicated})})
    setResult(found)
    setLooking(false)
  }
  // Discord only reads the server directory. Telegram needs separate consent
  // for a getUpdates request, even after a successful connection.
  useEffect(()=>{ if (discord) scan() },[])
  if (stale) return <Dialog title="Review destinations">
    <p role="alert">This connection changed. Close this window and scan again from Settings.</p>
  </Dialog>
  const options = result ? optionsFor(result,source,data.bots) : []
  const search = query.trim().toLowerCase()
  const visible = options.filter(o=>(o.name+' '+o.detail).toLowerCase().includes(search))
  const unavailable = options.some(o=>o.status && selected.includes(o.id))
  const parent = !discord && data.bots.find(b=>b.platform==='telegram' && b.target===source.target && b.threadId==null)
  const count = selected.length
  async function save() {
    if (!count || unavailable || busy || !result) return
    const description = count+' '+kind+(count===1 ? '' : 's')
    if (await change(path+'/add','POST',{scanId:result.scanId,ids:selected},description+' added')) close()
  }
  function manual() {
    show('bot',{accountId:source.accountId,initialTarget:discord ? '' : source.target})
  }
  return <Dialog title={title}>
    <div className="discovery">
      <div className={'discovery-source row '+source.platform}>
        <BrandIcon platform={source.platform} size={20}/>
        <div><b>{discord ? '#'+source.group : result?.title || source.group}</b>
          <small>{added && 'Connected · '}{source.name} · {discord && result ? 'Server '+result.guildId : source.target}</small>
        </div>
      </div>
      {discord ? <p>Choose text or announcement channels this bot can see in the same server. Check its permission to send in each channel.</p> :
        !result && <div className="topic-consent">
          <p>Telegram only shows topics with recent bot activity. Send <code>/relay@YourBot</code> with your bot’s username in each missing topic, then scan.</p>
          <p>Relay reads up to 100 pending updates once per scan. This can interrupt other apps. If the bot is shared, enter the topic manually.</p>
          <label className="check"><input type="checkbox" checked={dedicated} disabled={busy}
            onChange={e=>{setDedicated(e.target.checked);clearError()}}/>No other app reads this bot’s updates.</label>
        </div>}
      {looking ? <p role="status">Looking for {kind}s…</p> : result ? <>
        <div className="row between discovery-tools">
          <span role="status">{options.length} {discord ? 'visible' : 'recent'} {kind}{options.length!==1 && 's'}</span>
          <button className="small-link" disabled={busy} onClick={scan}><RefreshCw size={13}/>Scan again</button>
        </div>
        {!!options.length && <div className="discovery-picker">
          <div className="discovery-search">
            <Search size={16} aria-hidden="true"/>
            <input type="search" aria-label={'Search '+kind+'s'} autoComplete="off" placeholder={'Search '+kind+'s by name or ID'}
              value={query} onChange={e=>setQuery(e.target.value)}/>
          </div>
          <div className="discovery-list" role="group" aria-label={'Available '+kind+'s'}>
            {visible.map(({id,name,detail,status})=>
              <label key={id} className="discovery-option">
                <input type="checkbox" checked={selected.includes(id)} disabled={busy || !!status}
                  onChange={()=>{clearError();setSelected(previous=>flip(previous,id))}}/>
                {discord ? <Hash size={16}/> : <MessageSquare size={15}/>}
                <span><b>{name}</b><small>{detail}</small></span>
                {status && <span className="discovery-status">{status==='Connected' && <Check size={13}/>}{status}</span>}
              </label>)}
            {!visible.length && <p role="status">No matching {kind}s.</p>}
          </div>
        </div>}
        {!discord && <small>{result.limited ? 'Only the first 100 pending updates were checked. ' : ''}
          Missing a topic? Send <code>/relay@YourBot</code> in it and scan again, or enter its link manually.</small>}
        {!options.length && discord && <small>No text or announcement channels found. Check the bot’s channel access or enter a channel or thread link manually.</small>}
        {unavailable && <p className="error" role="alert">A selected destination is already connected. Scan again to refresh the list.</p>}
        {!!count && <div className="discovery-summary">
          <small>{data.captureDefaults == null ? 'New posts include these '+kind+'s by default.' :
            'These '+kind+'s will stay off until you select them in Default destinations or on a post.'} Queued posts and team access stay unchanged.</small>
          {parent && <small>{parent.id===data.mainBotId ? 'The main chat is reserved for highlights. Check its selection on highlighted posts.' :
            'The main chat is also connected. Select just the topics on a post to avoid sending an extra copy.'}</small>}
        </div>}
      </> : null}
      <footer className="form-footer">
        <button className="small-link" disabled={busy} onClick={manual}>Enter manually</button>
        <button className="button" onClick={close} disabled={busy}>{count ? 'Cancel' : 'Done'}</button>
        {!result ? <button className="button primary" disabled={busy || (!discord && !dedicated)} onClick={scan}>
          {looking ? 'Scanning…' : 'Scan '+kind+'s'}
        </button> : !!count && <button className="button primary" onClick={save} disabled={busy || unavailable}>
          {busy ? 'Adding…' : 'Add '+count+' '+kind+(count===1 ? '' : 's')}
        </button>}
      </footer>
    </div>
  </Dialog>
}
