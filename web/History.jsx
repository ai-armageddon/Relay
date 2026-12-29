import React, { memo, useEffect, useRef, useState } from 'react'
import { MotionLayout } from './MotionLayout'
import { Check, ChevronDown, History, Info, RotateCw, Search, Star, Trash2, X } from 'lucide-react'
import { Author, BrandIcon, CardBody, Dialog, PostLinks, brand, destinationLabel, isSample, usePortal, when } from './shared'

function DeleteMessage({post,onDeleted}) {
  const {data,busy,close,change,clearError} = usePortal()
  const available = post.deliveries.filter(d=>d.deletion && !d.deletion.blocked)
  const [selected,setSelected] = useState(available.length === 1 ? available[0].botId : null)
  const copy = available.find(d=>d.botId===selected)
  async function remove() {
    if (!copy || busy) return
    const path = '/history/'+post.id+'/deliveries/'+copy.botId
    const result = await change(path,'DELETE',{confirm:true},data.demo ? 'Simulated deletion complete' : 'Message deleted from '+brand(copy.platform))
    if (result) {
      onDeleted(copy.botId,result.deletedAt)
      close()
    }
  }
  return <Dialog title={available.length ? 'Delete bot message?' : 'Deletion unavailable'}>
    <div className="send-summary">
      <Author post={post}/>
      {isSample(post) ? <p>{post.text}</p> : <PostLinks post={post}/>}
      <small>Sent · {when(copy?.deletion.sentAt ?? post.completedAt)}</small>
    </div>
    <fieldset className="delete-copies" disabled={busy}>
      <legend>{available.length ? 'Delete from one destination' : 'Sent destinations'}</legend>
      {post.deliveries.map(({botId,platform,group,deletion,deletedAt})=>{
        const blocked = deletedAt != null ? 'Deleted '+when(deletedAt) : deletion?.blocked
        return <label key={botId} className={platform}>
          {available.length > 0 && <input type="radio" name="destination" disabled={!!blocked || !deletion}
            checked={copy?.botId===botId} onChange={()=>{clearError();setSelected(botId)}}/>}
          <BrandIcon platform={platform}/>
          <span>{brand(platform)} · {group}
            {deletion?.target && !data.demo && <small>{platform==='discord' ? 'Channel' : 'Chat'} ID {deletion.target}</small>}
            {blocked && <small>{blocked}</small>}
          </span>
        </label>
      })}
    </fieldset>
    {!!available.length && <p>{data.demo ? 'This demo simulates deletion. No real messages will change.' :
      'This permanently deletes the bot’s message from the selected chat. The original post, other copies and Relay’s history stay intact.'}</p>}
    <footer className="form-footer">
      <button className="button" onClick={close} disabled={busy}>{available.length ? 'Cancel' : 'Done'}</button>
      {!!available.length && <button className="button destructive" disabled={!copy || busy} onClick={remove}>
        <Trash2 size={15}/>{busy ? 'Deleting…' : 'Delete message'}
      </button>}
    </footer>
  </Dialog>
}

const HistoryItem = memo(function HistoryItem({post,show}) {
  const preview = () => show('preview',{post})
  const canDelete = post.deliveries.some(d=>d.deletion && !d.deletion.blocked)
  return <article className="card sent">
    <div className="card-content">
      <Author post={post} onPreview={preview}/>
      <CardBody post={post} preview={preview} imageClass="history-image"/>
      <div className="card-footer">
        <time className="sent-mark" dateTime={new Date(post.completedAt).toISOString()}>
          <Check size={16} aria-hidden="true"/>{when(post.completedAt)}
        </time>
        {post.highlighted && <span className="post-highlight marked"><Star size={14} fill="currentColor"/>Highlighted</span>}
        <div className="row badges">{post.deliveries.map(d =>
          <span className={d.platform+(d.deletedAt != null ? ' removed' : '')}
            title={brand(d.platform)+' · '+d.group+(d.sentAt != null ? ' · Sent '+when(d.sentAt) : '')+
              (d.deletedAt != null ? ' · Deleted '+when(d.deletedAt) : '')} key={d.botId}>
            <BrandIcon platform={d.platform}/>{d.group}{d.deletedAt != null && ' · Deleted'}
          </span>
        )}</div>
        {post.deliveries.some(d=>d.deletion) && <button className="delete-copy" aria-haspopup="dialog"
          onClick={()=>show('deleteMessage',{postId:post.id})}>
          {canDelete ? <><Trash2 size={14}/>Delete message</> : <><Info size={14}/>Deletion unavailable</>}
        </button>}
      </div>
    </div>
  </article>
})

function HistoryResults({query,botId,highlightedOnly,clear}) {
  const {data,show,request,modal} = usePortal()
  const version = data.historyVersion
  const [page,setPage] = useState(null)
  const [load,setLoad] = useState({version,debounce:!!query})
  const [error,setError] = useState(null)
  const changed = page && page.version !== version
  const filtered = !!(query || botId || highlightedOnly)

  // The parent remounts this list when the search or the account's access changes.
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    const {signal} = controller
    async function read() {
      const params = new URLSearchParams()
      if (query) params.set('q',query)
      if (botId) params.set('botId',botId)
      if (highlightedOnly) params.set('highlightedOnly','1')
      if (load.before) params.set('before',load.before)
      try {
        const {posts,next} = await request('/history'+(params.size ? '?'+params : ''),'GET',undefined,signal)
        if (signal.aborted) return
        setPage(previous => {
          if (!load.before) return {posts,next,version:load.version}
          // A partially delivered post can change position between requests.
          const known = new Set(previous.posts.map(post => post.id))
          return {...previous,posts:previous.posts.concat(posts.filter(post => !known.has(post.id))),next,expanded:true}
        })
      } catch (err) {
        if (signal.aborted) return
        setError({load,message:err.status ? err.message : 'Couldn’t load history. Check your connection.'})
      } finally {
        if (!signal.aborted) setLoad(null)
      }
    }
    const timer = setTimeout(read,load.debounce ? 300 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  },[load,query,botId,highlightedOnly,request])

  // Polling can update the first page, but should never displace a reader browsing older posts.
  useEffect(() => {
    if (changed && !load && !error && !filtered && !page.expanded && !modal && window.scrollY < 20) {
      setLoad({version})
    }
  },[changed,load,error,filtered,page,modal,version])

  const count = page?.posts.length || 0
  const review = modal?.type==='deleteMessage' && data.user.admin && page?.posts.find(p=>p.id===modal.postId)
  function markDeleted(botId,deletedAt) {
    // Keep the current search, scroll position and any expanded pages.
    setPage(previous=>({...previous,posts:previous.posts.map(p=>p.id!==review.id ? p :
      {...p,deliveries:p.deliveries.map(d=>d.botId!==botId ? d : {...d,deletion:undefined,deletedAt})})}))
  }
  return <>
    {review && <DeleteMessage post={review} onDeleted={markDeleted}/>}
    <div className="row between history-status">
      <span role="status">{load && !load.before ? query ? 'Searching…' : 'Loading history…'
        : count ? count + (count === 1 ? ' post' : ' posts') + ' shown · Newest first' : ''}</span>
      {changed && !load && !error && <button className="small-link" onClick={()=>setLoad({version})}>
        <RotateCw size={14}/>Refresh results
      </button>}
    </div>
    <MotionLayout className="stack" items=".card" watch={page?.expanded ? null : page} aria-busy={!!load}>
      {page?.posts.map(post => <HistoryItem key={post.id} post={post} show={show}/>)}
      {page && !count && <div className="empty"><History/>
        <h3>{filtered ? 'No matching posts' : 'No posts sent yet'}</h3>
        <p>{filtered ? 'Try another destination or clear your filters.' : 'Delivered posts will appear here.'}</p>
        {filtered && <button className="button" onClick={clear}>Show all posts</button>}
      </div>}
    </MotionLayout>
    {error ? <div className="row between error history-error">
      <span role="alert">{error.message}</span>
      <button className="button" onClick={()=>{setLoad({...error.load,debounce:false});setError(null)}}>Try again</button>
    </div> : page?.next && <div className="history-more">
      <button className="button" disabled={!!load} onClick={()=>setLoad({before:page.next})}>
        <ChevronDown size={16}/>{load?.before ? 'Loading…' : 'Load more'}
      </button>
    </div>}
  </>
}

export function HistoryPage() {
  const {data,initialDestination} = usePortal()
  const [query,setQuery] = useState('')
  const [botId,setBotId] = useState(initialDestination ?? '')
  const [highlights,setHighlights] = useState(false)
  const input = useRef(null)
  const bots = data.bots.filter(b=>b.platform && b.group)
  function clearSearch() { setQuery(''); input.current.focus() }
  function clear() { setBotId(''); setHighlights(false); clearSearch() }
  return <div className="narrow history-page">
    <div className="title-row">
      <h1>History</h1>
      <div className="history-search">
        <Search size={17} aria-hidden="true"/>
        <input type="search" ref={input} aria-label="Search sent posts" placeholder="Search by author, text or link"
          maxLength={200} value={query} onChange={e=>setQuery(e.target.value)}/>
        {query && <button className="icon" aria-label="Clear search" onClick={clearSearch}><X size={16}/></button>}
      </div>
    </div>
    <div className="history-filters row" role="group" aria-label="History filters">
      {bots.length>0 && <select aria-label="History destination" value={botId} onChange={e=>setBotId(e.target.value)}>
        <option value="">All destinations</option>
        {bots.map(b=><option key={b.id} value={b.id}>{brand(b.platform)} · {destinationLabel(b,bots)}</option>)}
      </select>}
      <button className="button" aria-pressed={highlights} onClick={()=>setHighlights(!highlights)}>
        <Star size={15} fill={highlights ? 'currentColor' : 'none'}/>Highlights only
      </button>
      {(botId || highlights) && <button className="small-link" onClick={clear}>Clear all</button>}
    </div>
    <HistoryResults key={JSON.stringify([query.trim(),botId,highlights])} query={query.trim()} botId={botId} highlightedOnly={highlights} clear={clear}/>
  </div>
}
