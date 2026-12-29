import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Layers3, History, Settings as Cog, LogOut, ChevronDown, Check, X, CircleAlert } from 'lucide-react'
import { Toaster, toast } from 'sonner'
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
// Invitation and reset links are for someone who isn't signed in yet.
const linkRoute = hash => hash.startsWith('#invite=') || hash.startsWith('#reset=')
const notify = (message,error=false) => error ? toast.error(message) : toast.success(message)
const signOut = change => { sessionStorage.setItem('signedOut','1'); change('/logout','POST') }

function Header({ current }) {
  const {data, show, change} = usePortal()
  return <header>
    <div className="container bar">
      <Wordmark/>
      <nav>{pages.map(([id,label,Icon]) => <a key={id} href={'#'+id} aria-current={current===id ? 'page':undefined}><Icon size={17}/>{label}</a>)}</nav>
      <div className="account">
        {data.demo && <button title="About this local demo" className="demo" onClick={() => show('demo')}>Local demo</button>}
        {data.offline ? <span className="status paused"><i/>Local offline</span> : <Menu label="Account" className="user" trigger={<>
          <Picture src={data.demo && data.user.admin ? 'sample:5' : ''} className="avatar" initials={data.user.username[0].toUpperCase()}/>
          <b>{data.user.username}</b><ChevronDown size={15}/>
        </>}>
          <small>{data.user.admin ? 'Administrator' : 'Member'} · {data.user.username}</small>
          <a href="#settings"><Cog/>Settings</a>
          <button onClick={() => signOut(change)}><LogOut/>Log out</button>
        </Menu>}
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
      {!data.setup && <details className="forgot">
        <summary>Forgot your password?</summary>
        <p>Ask the workspace owner for a reset link. Owners can reset their own login from the server; see the access guide.</p>
      </details>}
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
        <button className="button" disabled={busy} onClick={()=>signOut(change)}>Sign out</button>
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

function Reset({token,onReset}) {
  const {data,change,busy,dialogError,clearError} = usePortal()
  const [mismatch,setMismatch] = useState('')
  async function save(event) {
    event.preventDefault()
    const {password,confirm} = Object.fromEntries(new FormData(event.currentTarget))
    if (password !== confirm) return setMismatch('The passwords don’t match.')
    if (await change('/password-reset/redeem','POST',{token,password},'Password reset. You’re signed in.')) onReset()
  }
  const edited = () => { setMismatch(''); clearError() }
  return <main className="auth">
    <Wordmark/>
    <section>
      <h1>Reset your password</h1>
      {data.user ? <>
        <p>You are signed in as {data.user.username}. Sign out first, or open the reset link in a private browser window.</p>
        <button className="button" disabled={busy} onClick={()=>signOut(change)}>Sign out</button>
      </> : <>
        <p>Choose a new password for your Relay login. This link works once. Using it signs you out everywhere else.</p>
        <form method="post" onSubmit={save} onInput={edited}>
          <label>New password<input name="password" type="password" required minLength="10" maxLength="256" autoComplete="new-password" placeholder="At least 10 characters"/>
            <small>10 to 256 characters</small></label>
          <label>Confirm new password<input name="confirm" type="password" required minLength="10" maxLength="256" autoComplete="new-password"/></label>
          {(mismatch || dialogError) && <p role="alert" className="error">{mismatch || dialogError}</p>}
          <button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
        </form>
      </>}
      <a className="small-link" href="#pipeline" onClick={clearError}>Back to Relay</a>
    </section>
  </main>
}

// Bring the Needs attention column into view once the board has rendered.
function review() {
  window.dispatchEvent(new Event('relay-review-failures'))
  // Wait for the route change, which scrolls to the top, before scrolling down.
  const away = !['','#pipeline'].includes(location.hash)
  if (away) location.hash = '#pipeline'
  let tries = 0
  function find() {
    const heading = document.getElementById('needs-attention')
    if (!heading) return tries++ < 60 && setTimeout(find,50)
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
    heading.scrollIntoView({block:'start',behavior:smooth ? 'smooth' : 'auto'})
    heading.focus({preventScroll:true})
  }
  away ? setTimeout(find,50) : find()
}

function announceFailures(posts) {
  // Failures stay up longer than routine confirmations.
  const options = {action:{label:'Review',onClick:review},duration:10000}
  if (posts.length >= 3) return toast.error(posts.length+' posts need attention',{...options,id:'failed:batch'})
  for (const post of posts) {
    const failure = post.deliveries?.find(d => d.error)
    toast.error('Delivery failed · '+(post.handle ? '@'+post.handle : post.authorName || post.url),{
      ...options, id:'failed:'+post.id, description:failure && (failure.group ? failure.group+' · '+failure.error : failure.error),
    })
  }
}

function App() {
  const [data,setData] = useState(null)
  const [route,setRoute] = useState(location.hash)
  const [modal,setModal] = useState(null)
  const [destinationView,setDestinationView] = useState(null)
  const [dialogError,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [offline,setOffline] = useState(false)
  const generation = useRef(0)
  const lastScope = useRef('')
  // IDs of failed posts on the last board, or null before a baseline exists.
  const failures = useRef(null)
  // A Send now request reports its own failure, so its post stays quiet here.
  const quiet = useRef('')
  const [current,title,,Page] = pages.find(([id]) => '#'+id === route) || pages[0]
  const joining = !data?.offline && route.startsWith('#invite=')
  const resetting = !data?.offline && route.startsWith('#reset=')
  const show = useCallback((type, args={}) => { setModal({type, ...args}); setError('') }, [])
  // A review shortcut preselects one filter for this visit only. Keep the
  // destination out of the URL and discard it if the account or scope changes.
  function viewDestination(botId,section) {
    if (busy || !data.user?.admin || !data.bots.some(b=>b.id===botId)) return
    const hash='#'+section
    setDestinationView({botId,hash,scope:lastScope.current})
    location.hash=hash
  }
  const initialDestination=destinationView?.hash===route && destinationView.scope===lastScope.current
    ? destinationView.botId : ''
  useEffect(()=>{
    if (destinationView?.hash!==route) return
    setDestinationView(null)
    document.querySelector('main')?.focus({preventScroll:true})
  },[destinationView,route])
  function close() { if (!busy) {setModal(null);setError('')} }
  async function refresh(initial=false) {
    const version = ++generation.current
    try {
      const path = location.hash==='#history' ? '/state?view=history' : '/state'
      let state = await request(path)
      if (initial && state.demo && !state.user && !linkRoute(location.hash) && !sessionStorage.getItem('signedOut')) {
        await request('/login','POST',demoLogin)
        state = await request(path)
      }
      if (version !== generation.current) return
      const scope = state.user ? JSON.stringify([state.user.id, state.user.admin, state.offline, state.bots.map(b=>b.id)]) : ''
      if (!state.user || scope !== lastScope.current) failures.current = null
      // The history view carries no board, so keep the last baseline until the next full refresh.
      if (state.user && !state.historyOnly) {
        const failed = state.posts.filter(post => post.state === 'failed')
        if (failures.current) announceFailures(failed.filter(post => !failures.current.has(post.id) && post.id !== quiet.current))
        failures.current = new Set(failed.map(post => post.id))
      }
      if (!state.user || scope !== lastScope.current) {
        setModal(null)
        if (lastScope.current) {
          setError('')
          toast.dismiss()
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
    quiet.current = path.match(/^\/posts\/([^/]+)\/send-now$/)?.[1] ?? ''
    try {
      const response = await request(path,method,body)
      await refresh()
      if (message) notify(message)
      return response
    } catch (e) {
      if (!e.status && path==='/posts/highlights') {
        setError('The update wasn’t confirmed. Check the current highlights before trying again.')
        await refresh()
        return
      }
      const msg = !e.status && method === 'DELETE' && path.startsWith('/history/')
        ? 'Deletion was not confirmed. Check the original chat before retrying.'
        : e.message === 'Failed to fetch' ? 'Cannot reach the server. Try again.' : e.message
      if (path.endsWith('/send-now')) {
        setModal(null)
        notify(e.status ? msg : 'Delivery was not confirmed. Check History and the destination before retrying.',true)
        await refresh()
        return
      }
      if (modal || !data.user) setError(msg)
      else notify(msg,true)
      if ([401,403,404,409].includes(e.status)) await refresh()
    } finally { setBusy(false); quiet.current = '' }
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
  useEffect(()=> { document.title='Relay · '+(joining ? 'Join workspace' : resetting ? 'Reset password' : title) },[title,joining,resetting])
  const connected = !offline || !data
  useEffect(() => {
    if (connected) toast.dismiss('offline')
    else toast.error('Connection lost. Retrying…',{id:'offline',duration:Infinity,dismissible:false,closeButton:false})
  },[connected])
  if (!data) return <div className="loading"><Wordmark/>{offline && <p>Reconnecting to the server…</p>}</div>
  if (data.offline && !data.user) return <div className="loading" role="alert">Restart the local offline workspace to reload the sample data.</div>
  function enter() {
    history.replaceState(null,'',location.pathname+location.search+'#pipeline');setRoute('#pipeline');setError('')
  }
  return <Portal.Provider value={{data,modal,show,close,change,submit,edit,request,busy,dialogError,
    initialDestination,viewDestination,clearError:()=>setError('')}}>
    {joining ? <Join token={route.slice('#invite='.length)} onJoined={enter}/>
      : resetting ? <Reset token={route.slice('#reset='.length)} onReset={enter}/> : data.user ? <>
      <Header current={current}/>
      <main className="container" tabIndex={-1}>
        {data.historyOnly && current!=='history' ? <p className="route-loading" role="status">Loading…</p> : <Page key={lastScope.current}/>}
      </main>
      <Modals/>
    </> : <Login/>}
  </Portal.Provider>
}

createRoot(document.getElementById('root')).render(<>
  <App/>
  <Toaster position="bottom-center" theme="light" duration={4200} gap={10} closeButton
    icons={{success:<Check size={17}/>,error:<CircleAlert size={17}/>,close:<X size={15}/>}}
    toastOptions={{className:'toast'}} style={{'--width':'min(392px, calc(100vw - 32px))'}}/>
</>)
