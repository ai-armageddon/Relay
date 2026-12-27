import React, { useEffect, useState } from 'react'
import { Check, Hash, RefreshCw, Search } from 'lucide-react'
import { BrandIcon, Dialog, flip, usePortal } from './shared'
import './discovery.css'

function optionsFor(result, source, bots) {
  const connected = new Set(bots.filter(b=>b.platform === source.platform).map(b=>b.target))
  return result.channels.map(({id,name,category})=>{
    const status = connected.has(id) ? 'Connected' : ''
    const detail = [category,id].filter(Boolean).join(' · ')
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
  const stale = !current || !source || current.accountId !== source.accountId ||
    current.revision !== source.revision || current.accountRevision !== source.accountRevision
  const kind = 'channel'
  const title = 'Find channels'
  const path = '/bots/'+id
  async function scan() {
    if (busy || stale) return
    setLooking(true)
    setResult(null)
    setSelected([])
    setQuery('')
    const {revision,accountRevision} = source
    const found = await change(path+'/discover','POST',{revision,accountRevision})
    setResult(found)
    setLooking(false)
  }
  useEffect(()=>{ scan() },[])
  if (stale) return <Dialog title="Review destinations">
    <p role="alert">This connection changed. Close this window and scan again from Settings.</p>
  </Dialog>
  const options = result ? optionsFor(result,source,data.bots) : []
  const search = query.trim().toLowerCase()
  const visible = options.filter(o=>(o.name+' '+o.detail).toLowerCase().includes(search))
  const unavailable = options.some(o=>o.status && selected.includes(o.id))
  const count = selected.length
  async function save() {
    if (!count || unavailable || busy || !result) return
    const description = count+' '+kind+(count===1 ? '' : 's')
    if (await change(path+'/add','POST',{scanId:result.scanId,ids:selected},description+' added')) close()
  }
  function manual() {
    show('bot',{accountId:source.accountId})
  }
  return <Dialog title={title}>
    <div className="discovery">
      <div className={'discovery-source row '+source.platform}>
        <BrandIcon platform={source.platform} size={20}/>
        <div><b>{'#'+source.group}</b>
          <small>{added && 'Connected · '}{source.name} · {result ? 'Server '+result.guildId : source.target}</small>
        </div>
      </div>
      <p>Choose text or announcement channels this bot can see in the same server. Check its permission to send in each channel.</p>
      {looking ? <p role="status">Looking for {kind}s…</p> : result ? <>
        <div className="row between discovery-tools">
          <span role="status">{options.length} visible {kind}{options.length!==1 && 's'}</span>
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
                <Hash size={16}/>
                <span><b>{name}</b><small>{detail}</small></span>
                {status && <span className="discovery-status">{status==='Connected' && <Check size={13}/>}{status}</span>}
              </label>)}
            {!visible.length && <p role="status">No matching {kind}s.</p>}
          </div>
        </div>}
        {!options.length && <small>No text or announcement channels found. Check the bot’s channel access or enter a channel or thread link manually.</small>}
        {unavailable && <p className="error" role="alert">A selected destination is already connected. Scan again to refresh the list.</p>}
        {!!count && <div className="discovery-summary">
          <small>New posts include these {kind}s by default. Queued posts and team access stay unchanged.</small>
        </div>}
      </> : null}
      <footer className="form-footer">
        <button className="small-link" disabled={busy} onClick={manual}>Enter manually</button>
        <button className="button" onClick={close} disabled={busy}>{count ? 'Cancel' : 'Done'}</button>
        {!result ? <button className="button primary" disabled={busy} onClick={scan}>
          {looking ? 'Scanning…' : 'Scan '+kind+'s'}
        </button> : !!count && <button className="button primary" onClick={save} disabled={busy || unavailable}>
          {busy ? 'Adding…' : 'Add '+count+' '+kind+(count===1 ? '' : 's')}
        </button>}
      </footer>
    </div>
  </Dialog>
}
