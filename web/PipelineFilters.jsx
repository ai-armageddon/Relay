import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Search, X } from 'lucide-react'
import { brand, destinationLabel, usePortal } from './shared'
import './pipeline-filters.css'

const empty = {query:'',destination:'',highlight:''}
const noDestination = 'none'

// Relay stores one canonical form of an X link. A pasted copy can use another
// host or carry tracking parameters, so compare its post ID as well.
const xPost = /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter|fxtwitter)\.com\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})(?=$|[/?#])/i
const statusId = url => url?.match(xPost)?.[1]

function matcher({query,destination,highlight,mainBotId}) {
  const id = statusId(query)
  return post => {
    const links = [post.url,...(post.links ?? [])]
    if (id && !links.some(url=>statusId(url)===id)) return false
    if (query && !id &&
      ![post.authorName,post.handle && '@'+post.handle,post.text,...links].some(value=>value?.toLowerCase().includes(query))) return false
    // Someone with partial access can't tell whether a post has other destinations.
    if (destination === noDestination && (post.deliveries.length || !post.canManage)) return false
    if (destination && destination !== noDestination && !post.deliveries.some(d=>d.botId===destination)) return false
    if (highlight === 'yes') return !!post.highlighted
    if (highlight === 'no') return !post.highlighted
    if (highlight === 'main') return post.deliveries.some(d=>d.botId===mainBotId && d.status==='pending')
    return true
  }
}

// Filters only choose which cards to show. Posts keep their identity and board
// order, so every card action still works against the complete board.
export function usePipelineFilters() {
  const {data,initialDestination} = usePortal()
  const {posts,bots,mainBotId} = data
  const [values,setValues] = useState(()=>initialDestination ? {...empty,destination:initialDestination} : empty)
  const input = useRef(null)
  const query = values.query.trim().toLowerCase()
  const {destination} = values
  const main = bots.find(bot=>bot.id===mainBotId)
  useEffect(()=>{
    const review = ()=>setValues(empty)
    window.addEventListener('relay-review-failures',review)
    return ()=>window.removeEventListener('relay-review-failures',review)
  },[])
  useEffect(()=>{
    if (!mainBotId) setValues(old=>old.highlight==='main'?{...old,highlight:''}:old)
  },[mainBotId])
  // The main destination can be turned off while its filter is selected.
  const highlight = values.highlight === 'main' && !main ? '' : values.highlight
  const active = !!(query || destination || highlight)
  const {matches,partners} = useMemo(() => {
    const matches = new Set(), partners = new Set()
    if (!active) return {matches,partners}
    const test = matcher({query,destination,highlight,mainBotId})
    for (const post of posts) if (test(post)) matches.add(post.id)
    // The board keeps a visible pair together. Show both halves, and let the
    // card say which one didn't match.
    posts.forEach((post,i) => {
      if (!post.pairPosition || !matches.has(post.id)) return
      const partner = posts[i+(post.pairPosition === 1 ? 1 : -1)]
      if (partner?.pairPosition && !matches.has(partner.id)) partners.add(partner.id)
    })
    return {matches,partners}
  },[active,posts,query,destination,highlight,mainBotId])

  return {
    values:{...values,highlight}, input, main, active, matches, partners,
    key:active ? JSON.stringify([query,destination,highlight]) : '',
    set:change => setValues(previous=>({...previous,...change})),
    clear() { setValues(empty); input.current?.focus() },
    view(list) {
      if (!active) return {posts:list,count:list.length}
      return {
        posts:list.filter(post=>matches.has(post.id) || partners.has(post.id)),
        count:list.filter(post=>matches.has(post.id)).length+' of '+list.length,
      }
    },
  }
}

export function ClearFilters({onClear}) {
  return <button type="button" className="button" onClick={onClear}><X size={15} aria-hidden="true"/>Clear filters</button>
}

export function PairContext({post}) {
  return <p className="pair-context"><Link2 size={14} aria-hidden="true"/>
    <span><b>Doesn’t match your filters.</b> Shown because it’s paired with the post {post.pairPosition === 1 ? 'after' : 'before'} it.</span>
  </p>
}

export function PipelineFilters({filters,children}) {
  const {data} = usePortal()
  const {values,input,main,active,matches,partners,set,clear} = filters
  const total = data.posts.length
  if (!total && !active) return null
  const result = !active ? '' : matches.size+' of '+total+(total === 1 ? ' post matches' : ' posts match')+
    (partners.size ? ' · '+partners.size+' more for pair context' : '')
  return <div className="pipeline-filters" role="search" aria-label="Filter pipeline posts">
    <div className="filter-controls">
      <div className="filter-search">
        <Search size={16} aria-hidden="true"/>
        <input type="search" ref={input} aria-label="Search the pipeline" placeholder="Search by author, text or link"
          maxLength={2048} value={values.query} onChange={e=>set({query:e.target.value})}/>
      </div>
      {data.bots.length > 0 && <select aria-label="Filter by destination" value={values.destination} onChange={e=>set({destination:e.target.value})}>
        <option value="">All destinations</option>
        {data.bots.map(bot=><option key={bot.id} value={bot.id}>{brand(bot.platform)} · {destinationLabel(bot,data.bots)}</option>)}
        <option value={noDestination}>No destination</option>
      </select>}
      <select aria-label="Filter by highlight" value={values.highlight} onChange={e=>set({highlight:e.target.value})}>
        <option value="">All highlight states</option>
        <option value="yes">Highlighted</option>
        <option value="no">Not highlighted</option>
        {main && <option value="main">Pending for main destination</option>}
      </select>
      {children}
    </div>
    <div className={'filter-summary'+(active ? ' active' : '')}>
      <div>
        {/* Stays mounted so screen readers announce the first result too. */}
        <span role="status">{result}</span>
        {active && <small>Only the cards below are filtered. Day totals, the highlight plan and send order don’t change.</small>}
      </div>
      {active && <ClearFilters onClear={clear}/>}
    </div>
  </div>
}
