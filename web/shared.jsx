import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, X, ChevronDown, ArrowUpRight, Eye, Link2, Star } from 'lucide-react'

export const Portal = createContext(null)
export const usePortal = () => useContext(Portal)
export const brand = platform => platform === 'discord' ? 'Discord' : 'Telegram'
export const selected = post => post.deliveries.filter(d => d.status !== 'sent').map(d => d.botId)
export const flip = (array, item) => array.includes(item) ? array.filter(i => i !== item) : [...array, item]
export const interval = min => min % 60 === 0 ? min / 60 + ' hr' : min + ' min'
export const isSample = post => post.avatarUrl?.startsWith('sample:')
export const openLabel = post => post.webLink ? 'Open link' : 'Open on X'
export const localInput = timestamp => {
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0,16)
}
export function when(timestamp) {
  const date = new Date(timestamp)
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const day = date.toDateString() === new Date().toDateString() ? 'Today'
    : date.toDateString() === tomorrow.toDateString() ? 'Tomorrow'
    : date.toLocaleDateString('en-US',{ month:'short', day:'numeric', year: date.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined })
  return day + ', ' + date.toLocaleTimeString('en-US',{ hour:'numeric', minute:'2-digit' })
}

export function Wordmark() {
  return <a href="#pipeline" className="wordmark"><img src="/relay.svg" alt="" width="34" height="34"/>Relay</a>
}

export function BrandIcon({ platform, size=16 }) {
  return platform === 'discord'
    ? <svg aria-hidden="true" width={size+1} height={size+1} viewBox="0 0 24 24" fill="currentColor">
      <path fillRule="evenodd" d="M20.3 4.7A19.6 19.6 0 0 0 15.5 3l-.6 1.3a17 17 0 0 0-5.8 0L8.5 3a19.6 19.6 0 0 0-4.8 1.7C.8 9 .1 13.2.5 17.4A19 19 0 0 0 6.4 21l1.2-2a13 13 0 0 1-1.9-1l.5-.4c3.6 1.7 8 1.7 11.6 0l.5.4a13 13 0 0 1-1.9 1l1.2 2a19 19 0 0 0 5.9-3.6c.5-4.9-.8-9-3.2-12.7ZM8.2 15.3a2 2.35 0 1 0-.01 0Zm7.6 0a2 2.35 0 1 0-.01 0Z"/>
    </svg>
    : <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="12" r="12"/>
      <path fill="white" d="M5 11.8 18.1 6.6c.6-.2 1 .2.8 1l-2.1 10c-.1.7-.6.9-1.3.5l-4.4-3.3c-.5-.4-.5-.6-.1-1l4.9-4.5c.3-.3 0-.4-.3-.2l-6.2 4.1c-.5.3-.9.4-1.4.3l-3-.9c-.6-.2-.6-.5 0-.8Z"/>
    </svg>
}

export function destinationLabel(bot, bots) {
  const duplicates = bots.filter(b => b.platform === bot.platform && b.group === bot.group)
  if (duplicates.length < 2) return bot.group
  if (bot.name && duplicates.filter(b => b.name === bot.name).length === 1) return bot.name+' · '+bot.group
  // Use only the visible Relay ID. Two same-name channels can also share a
  // short prefix, so fall back to a unique suffix or the full identifier.
  const other=duplicates.filter(b=>b.id!==bot.id)
  const prefix=bot.id.slice(0,6), suffix=bot.id.slice(-6)
  const label=!other.some(b=>b.id.startsWith(prefix)) ? prefix
    : !other.some(b=>b.id.endsWith(suffix)) ? '…'+suffix : bot.id
  return bot.group+' · '+label
}

// The server keeps visible pairs together in send order on the full board.
export function partnerOf(post,posts) {
  if (!post.pairPosition) return null
  const i = posts.findIndex(p=>p.id===post.id)
  if (i<0) return null
  const other=posts[i+(post.pairPosition===1 ? 1 : -1)]
  return other?.pairPosition===3-post.pairPosition ? other : null
}

export function destinationRevisions(data,targets) {
  return Object.fromEntries(data.bots.filter(b=>!targets || targets.includes(b.id))
    .map(b=>[b.id,b.revision ?? data.defaultRevisions?.[b.id] ?? 0]))
}

// Review the routes that were actually visible when the user acted. A
// background refresh can happen between drag start and drop, or before save.
export function scheduleSnapshot(post,data,targets=[]) {
  return {state:post.state,manual:!!post.manual,manualTime:post.manual ? post.scheduledAt : null,
    partnerId:partnerOf(post,data.posts)?.id ?? null,dayChoice:post.dayChoice ?? null,highlighted:!!post.highlighted,
    deliveries:Object.fromEntries(post.deliveries.map(d=>[d.botId,{status:d.status,revision:d.revision ?? 0}])),
    targetRevisions:destinationRevisions(data,targets)}
}

export function Targets({ active, onToggle, deliveries=[], compact=false, highlighted=false }) {
  const { data, busy } = usePortal()
  if (!data.bots.length) return data.user.admin ? <a href="#settings" className="small-link">Connect a bot</a> : null
  return <div className={'targets'+(compact ? ' compact':'')}>
    {data.bots.map(bot => {
      const done = deliveries.some(d => d.botId === bot.id && d.status === 'sent')
      const on = active.includes(bot.id) || done
      const label = destinationLabel(bot,data.bots)
      const main = bot.id === data.mainBotId
      const locked = main && !highlighted
      const title = brand(bot.platform) + ' · ' + label + (main ? ' · Main destination · Highlights only' : '')
      const usage = bot.dailyLimit != null && bot.sentToday != null ? ' · '+bot.sentToday+' / '+bot.dailyLimit+' sent today' : ''
      const multiple = main || data.bots.filter(b => b.platform === bot.platform).length > 1 || / · Topic \d+$/.test(bot.group)
      return <button key={bot.id} type="button" className={'target '+bot.platform+(multiple ? ' named':'')+(main ? ' main-target':'')} aria-label={title} aria-pressed={on}
        title={title+usage+(done ? ' (sent)' : '')} disabled={!onToggle || locked || done || busy} onClick={() => onToggle(bot.id)}>
        <BrandIcon platform={bot.platform}/><span>{multiple ? label : brand(bot.platform)}</span>
        {main && <Star size={13} fill="currentColor" aria-hidden="true"/>}{done && <Check size={12}/>}
      </button>
    })}
  </div>
}

export function Picture({ src, alt='', className='', initials }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) return <span className={className + ' fallback'}>{initials || '𝕏'}</span>
  if (src.startsWith('sample:')) {
    const index = Number(src.slice(7))
    return <span role="img" aria-label={alt} className={className+' sample'} style={{backgroundImage:'url(/samples.webp)',backgroundPosition: (index % 3 * 50)+'% '+(Math.floor(index / 3) * 50)+'%'}}/>
  }
  return <img src={src} alt={alt} loading="lazy" className={className} onError={() => setFailed(true)}/>
}

export function Author({ post, onPreview }) {
  const name = post.authorName || post.handle || 'X post'
  return <div className="author">
    <Picture src={post.avatarUrl} className="avatar" initials={name[0].toUpperCase()}/>
    <strong>{name}</strong>{post.handle && <span className="handle">@{post.handle}</span>}
    {isSample(post) ? onPreview && <button className="view" title="View sample post" onClick={onPreview}><ArrowUpRight size={16}/></button>
      : <a className="view" target="_blank" href={post.url} title={openLabel(post)} rel="noreferrer"><ArrowUpRight size={16}/></a>}
  </div>
}

export function PostLinks({post}) {
  return <ul className="post-links" aria-label="Links in this post">
    {[post.url,...(post.links ?? [])].map((url,i)=><li key={i}>
      <a href={url} target="_blank" rel="noreferrer"><Link2 size={15} aria-hidden="true"/><span>{url}</span></a>
    </li>)}
  </ul>
}

export function CardBody({post,preview,imageClass='thumbnail'}) {
  if (post.webLink || post.links?.length) return <div className="post-body link-body">
    <div>
      {post.text && <span className="post-text">{post.text}</span>}
      <PostLinks post={post}/>
    </div>
    <button className="icon" title="View preview" onClick={preview}><Eye size={17}/></button>
  </div>
  return <button className="post-body" title="View preview" onClick={preview}>
    <span className="post-text">{post.text || post.url}</span>
    {post.imageUrl && <Picture src={post.imageUrl} className={imageClass} alt="Post attachment"/>}
  </button>
}

export function Menu({ label, trigger, children, className='' }) {
  const [open, setOpen] = useState(false)
  const node = useRef()
  const toggle = useRef()
  function dismiss() {
    toggle.current?.focus({preventScroll:true})
    setOpen(false)
  }
  useEffect(() => {
    if (!open) return
    function close(e) {
      if (e.key === 'Escape') dismiss()
      else if (e.type === 'pointerdown' && !node.current.contains(e.target)) setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [open])
  return <div ref={node} className={'menu '+className}>
    <button ref={toggle} className="trigger" aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div className="menu-list" onClick={dismiss}>{children}</div>}
  </div>
}

export function Dialog({ title, children }) {
  const ref = useRef()
  const { close, dialogError } = usePortal()
  useLayoutEffect(() => {
    const element = ref.current
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={ref} aria-labelledby="dialogtitle" onCancel={e => {e.preventDefault(); close()}}
    onClick={e => { if(e.target === ref.current) close() }}>
    <div className="dialog-inner">
      <div className="row between"><h2 id="dialogtitle">{title}</h2><button className="icon" title="Close" onClick={close}><X size={19}/></button></div>
      {children}
      {dialogError && <p role="alert" className="error">{dialogError}</p>}
    </div>
  </dialog>
}

export function Footer({ label='Save', danger=false, disabled=false }) {
  const { close, busy } = usePortal()
  return <footer className="form-footer"><button type="button" className="button" onClick={close}>Cancel</button>
    <button disabled={busy || disabled} type="submit" className={'button '+(danger ? 'destructive':'primary')}>{busy ? 'Saving…' : label}</button></footer>
}

export function Details({ post }) {
  return <div className="details">
    <Author post={post}/>
    {post.text && <p>{post.text}</p>}
    {post.imageUrl && <Picture src={post.imageUrl} className="full-picture" alt="Post attachment"/>}
    {isSample(post) ? <small>Sample post · Local demo</small> : <PostLinks post={post}/>}
  </div>
}

export function TimeButton({post}) {
  const { show } = usePortal()
  return <button className="time" title={post.manual ? 'Custom schedule' : 'Change schedule'} onClick={() => show('schedule', {post})}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18"/>
    </svg>
    <span className="slot-time" key={post.scheduledAt}>{when(post.scheduledAt)}</span><ChevronDown size={13}/>
  </button>
}
