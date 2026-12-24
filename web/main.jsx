import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Layers3, History, Settings as Cog, LogOut, ChevronDown, Check, X, CircleAlert } from 'lucide-react'
import { Picture, Portal, Wordmark, Menu, usePortal } from './shared'
import { Board } from './Board'
import { HistoryPage } from './History'
import { Settings, Credentials, Modals } from './Settings'
import './styles.css'
import './history.css'
import './motion.css'

async function request(path, method = 'GET', body, signal) {
  const result = await fetch('/api' + path, {
    method, signal, headers: { 'Content-Type':'application/json' }, body:body && JSON.stringify(body),
    redirect:'error', credentials:'same-origin', cache:'no-store',
  })
  const response = await result.json()
  if (!result.ok) throw Object.assign(new Error(response.error), { status:result.status })
  return response
}

const pages = [
  ['pipeline','Pipeline',Layers3,Board],
  ['history','History',History,HistoryPage],
  ['settings','Settings',Cog,Settings],
]
const demoLogin = import.meta.env.MODE === 'repost' ? null : { username:'Alex', password:'relay-local-demo' }

function Header({ current }) {
  const {data, show, change} = usePortal()
  return <header>
    <div className="container bar">
      <Wordmark/>
      <nav>{pages.map(([id,label,Icon]) => <a key={id} href={'#'+id} aria-current={current===id ? 'page':undefined}><Icon size={17}/>{label}</a>)}</nav>
      <div className="account">
        {data.demo && <button title="About this local demo" className="demo" onClick={() => show('demo')}>Local demo</button>}
        <Menu label="Account" className="user" trigger={<>
          <Picture src={data.demo && data.user.admin ? 'sample:5' : ''} className="avatar" initials={data.user.username[0].toUpperCase()}/>
          <b>{data.user.username}</b><ChevronDown size={15}/>
        </>}>
          <small>{data.user.admin ? 'Administrator' : 'Member'} · {data.user.username}</small>
          <a href="#settings"><Cog/>Settings</a>
          <button onClick={() => { sessionStorage.setItem('signedOut','1'); change('/logout','POST') }}><LogOut/>Log out</button>
        </Menu>
      </div>
    </div>
  </header>
}

function Login() {
  const { data, change, busy, dialogError } = usePortal()
  const login = body => change(data.setup ? '/setup':'/login', 'POST', body)
  return <main className="auth">
    <Wordmark/>
    <section>
      <h1>{data.setup ? 'Create your workspace' : 'Welcome back'}</h1>
      <p>{data.setup ? 'Set up the administrator login for Relay.' : 'Sign in to manage your pipeline.'}</p>
      <form onSubmit={e => { e.preventDefault(); login(Object.fromEntries(new FormData(e.target))) }}>
        {data.needsCode && <label>Setup code<input name="code" type="password" autoComplete="off" required placeholder="From the private setup file"/></label>}
        <Credentials login={!data.setup}/>
        {dialogError && <div role="alert" className="error">{dialogError}</div>}
        <button disabled={busy} className="button primary">{busy ? 'Please wait…' : data.setup ? 'Create administrator' : 'Sign in'}</button>
        {data.demo && <button type="button" className="button" onClick={() => login(demoLogin)}>Sign in to demo</button>}
      </form>
    </section>
  </main>
}

function Join({token,onJoined}) {
  const {data,change,busy,dialogError,clearError} = usePortal()
  async function accept(event) {
    event.preventDefault()
    const credentials = Object.fromEntries(new FormData(event.currentTarget))
    if (await change('/invites/redeem','POST',{token,...credentials})) onJoined()
  }
  return <main className="auth">
    <Wordmark/>
    <section>
      <h1>Join Relay</h1>
      {data.user ? <>
        <p>You are signed in as {data.user.username}. Sign out first, or open the invitation in a private browser window.</p>
        <button className="button" disabled={busy} onClick={()=>{sessionStorage.setItem('signedOut','1');change('/logout','POST')}}>Sign out</button>
      </> : <>
        <p>Choose your own username and password. The workspace owner controls which destinations you can manage.</p>
        <form method="post" onSubmit={accept}>
          <Credentials/>
          {dialogError && <p role="alert" className="error">{dialogError}</p>}
          <button className="button primary" disabled={busy}>{busy ? 'Joining…' : 'Join workspace'}</button>
        </form>
      </>}
      <a className="small-link" href="#pipeline" onClick={clearError}>Back to Relay</a>
    </section>
  </main>
}

function App() {
  const [data,setData] = useState(null)
  const [route,setRoute] = useState(location.hash)
  const [modal,setModal] = useState(null)
  const [dialogError,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [offline,setOffline] = useState(false)
  const [toast,setToast] = useState(null)
  const generation = useRef(0)
  const lastScope = useRef('')
  const timer = useRef(null)
  const [current,title,,Page] = pages.find(([id]) => '#'+id === route) || pages[0]
  const joining = route.startsWith('#invite=')
  function notify(message,error=false) {
    clearTimeout(timer.current)
    setToast({message,error})
    timer.current=setTimeout(()=>setToast(null),4200)
  }
  const show = useCallback((type, args={}) => { setModal({type, ...args}); setError('') }, [])
  function close() { if (!busy) {setModal(null);setError('')} }
  async function refresh(initial=false) {
    const version = ++generation.current
    try {
      const path = location.hash==='#history' ? '/state?view=history' : '/state'
      let state = await request(path)
      if (initial && state.demo && !state.user && !location.hash.startsWith('#invite=') && !sessionStorage.getItem('signedOut')) {
        await request('/login','POST',demoLogin)
        state = await request(path)
      }
      if (version !== generation.current) return
      const scope = state.user ? JSON.stringify([state.user.id, state.user.admin, state.bots.map(b=>b.id)]) : ''
      if (!state.user || scope !== lastScope.current) {
        setModal(null)
        if (lastScope.current) {
          setError('')
          setToast(null)
        }
      } else {
        setModal(current => {
          // Sent posts live outside the board snapshot. A scope change above still closes the preview.
          if (!current?.post || (current.type === 'preview' && current.post.state === 'sent')) return current
          const post = state.posts.find(p => p.id === current.post.id)
          if (!post || (current.type !== 'preview' && (!post.canManage || ['sent','sending'].includes(post.state)))) return null
          return {...current,post}
        })
      }
      lastScope.current = scope
      setData(state)
      setOffline(false)
    } catch {
      setOffline(true)
    }
  }
  async function change(path,method,body={},message) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await request(path,method,body)
      await refresh()
      if (message) notify(message)
      return response
    } catch (e) {
      const msg = e.message === 'Failed to fetch' ? 'Cannot reach the server. Try again.' : e.message
      if (path.endsWith('/send-now')) {
        setModal(null)
        notify(e.status ? msg : 'Delivery was not confirmed. Check History and the destination before retrying.',true)
        await refresh()
        return
      }
      if (modal || !data.user) setError(msg)
      else notify(msg,true)
      if ([401,403,404,409].includes(e.status)) await refresh()
    } finally { setBusy(false) }
  }
  async function submit(...args) {
    if (await change(...args)) close()
  }
  const edit = (post,body,message) => change('/posts/'+post.id,'PATCH',body,message)
  useEffect(() => {
    refresh(true)
    const hash = event => {
      setRoute(location.hash)
      setModal(null)
      window.scrollTo(0,0)
      if (new URL(event.oldURL).hash==='#history' || location.hash==='#history') refresh()
    }
    window.addEventListener('hashchange', hash)
    const id = setInterval(() => { if (!document.hidden) refresh() }, 5000)
    const visible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange',visible)
    return () => { clearInterval(id); window.removeEventListener('hashchange', hash); document.removeEventListener('visibilitychange',visible) }
  },[])
  useEffect(()=> { document.title='Relay · '+(joining ? 'Join workspace' : title) },[title,joining])
  if (!data) return <div className="loading"><Wordmark/>{offline && <p>Reconnecting to the server…</p>}</div>
  return <Portal.Provider value={{data,modal,show,close,change,submit,edit,request,busy,dialogError,clearError:()=>setError('')}}>
    {joining ? <Join token={route.slice('#invite='.length)} onJoined={()=>{
      history.replaceState(null,'',location.pathname+location.search+'#pipeline');setRoute('#pipeline');setError('')
    }}/> : data.user ? <>
      <Header current={current}/>
      <main className="container">
        {data.historyOnly && current!=='history' ? <p className="route-loading" role="status">Loading…</p> : <Page key={lastScope.current}/>}
      </main>
      <Modals/>
    </> : <Login/>}
    {(toast || offline) && <div className="toast" role="status">
      {toast?.error || offline ? <CircleAlert size={17}/> : <Check size={17}/>}
      {offline ? 'Connection lost. Retrying…' : toast.message}
      {!offline && <button title="Dismiss" onClick={() => setToast(null)}><X size={16}/></button>}
    </div>}
  </Portal.Provider>
}

createRoot(document.getElementById('root')).render(<App/>)
