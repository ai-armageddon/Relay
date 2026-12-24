import React, { memo, useEffect, useRef, useState } from 'react'
import { MotionLayout } from './MotionLayout'
import { Check, ChevronDown, History, RotateCw, Search, X } from 'lucide-react'
import { Author, BrandIcon, Picture, brand, usePortal, when } from './shared'

const HistoryItem = memo(function HistoryItem({post,show}) {
  const preview = () => show('preview',{post})
  return <article className="card sent">
    <div className="card-content">
      <Author post={post} onPreview={preview}/>
      <button className="post-body" title="View preview" onClick={preview}>
        <span className="post-text">{post.text || post.url}</span>
        {post.imageUrl && <Picture src={post.imageUrl} className="history-image" alt="Post attachment"/>}
      </button>
      <div className="card-footer">
        <time className="sent-mark" dateTime={new Date(post.completedAt).toISOString()}>
          <Check size={16} aria-hidden="true"/>{when(post.completedAt)}
        </time>
        <div className="row badges">{post.deliveries.map(d =>
          <span className={d.platform} title={brand(d.platform)+' · '+d.group} key={d.botId}>
            <BrandIcon platform={d.platform}/>{d.group}
          </span>
        )}</div>
      </div>
    </div>
  </article>
})

function HistoryResults({query,clear}) {
  const {data,show,request,modal} = usePortal()
  const version = data.historyVersion
  const [page,setPage] = useState(null)
  const [load,setLoad] = useState({version,debounce:!!query})
  const [error,setError] = useState(null)
  const changed = page && page.version !== version

  // The parent remounts this list when the search or the account's access changes.
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    const {signal} = controller
    async function read() {
      const params = new URLSearchParams()
      if (query) params.set('q',query)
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
  },[load,query,request])

  // Polling can update the first page, but should never displace a reader browsing older posts.
  useEffect(() => {
    if (changed && !load && !error && !query && !page.expanded && !modal && window.scrollY < 20) {
      setLoad({version})
    }
  },[changed,load,error,query,page,modal,version])

  const count = page?.posts.length || 0
  return <>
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
        <h3>{query ? 'No matching posts' : 'No posts sent yet'}</h3>
        <p>{query ? 'Try a different author, phrase or link.' : 'Delivered posts will appear here.'}</p>
        {query && <button className="button" onClick={clear}>Show all posts</button>}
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
  const [query,setQuery] = useState('')
  const input = useRef(null)
  function clear() { setQuery(''); input.current.focus() }
  return <div className="narrow history-page">
    <div className="title-row">
      <h1>History</h1>
      <div className="history-search">
        <Search size={17} aria-hidden="true"/>
        <input type="search" ref={input} aria-label="Search sent posts" placeholder="Search by author, text or link"
          maxLength={200} value={query} onChange={e=>setQuery(e.target.value)}/>
        {query && <button className="icon" aria-label="Clear search" onClick={clear}><X size={16}/></button>}
      </div>
    </div>
    <HistoryResults key={query.trim()} query={query.trim()} clear={clear}/>
  </div>
}
