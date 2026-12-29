import React, {useEffect, useRef, useState} from 'react'
import { ArrowUpRight, Check, ChevronRight, Copy, History, Inbox, KeyRound, Link2, Pencil, Plus, Puzzle, Radio, Search, Timer, Trash2, UserRound, Users } from 'lucide-react'
import { BrandIcon, brand, Details, Dialog, Footer, Targets, destinationLabel, destinationRevisions, flip, interval, localInput, scheduleSnapshot, selected, usePortal } from './shared'
import { MotionLayout } from './MotionLayout'
import { ScheduleSettings, windowLabel } from './Daily'
import { SendNowDialog } from './Board'
import { PairPostsDialog } from './PairPosts'
import { DiscoverDestinations } from './DiscoverDestinations'
import { DestinationSearch, useDestinationSearch } from './DestinationSearch'
import { HighlightChoice, HighlightSettings, MainDestinationDialog } from './HighlightSettings'
import { ChannelLimitsDialog, ChannelLimitsSetting, LimitUsage } from './ChannelLimits'
import { ChannelReviewDialog } from './ChannelReview'
import { DefaultDestinationsSetting, DefaultDestinationsDialog, defaultIds } from './DefaultDestinations'
import { ConfirmLastHighlight } from './BulkHighlights'

const addLabel = platform => platform === 'discord' ? 'Add channel' : 'Add chat'

function BotAccounts({shown}) {
  const {data,show} = usePortal()
  const accounts = new Map()
  for (const bot of data.bots) {
    // Only an account ID identifies a stored connection. Display names can coincide.
    const id = bot.accountId ?? bot.id
    if (!accounts.has(id)) accounts.set(id,[])
    accounts.get(id).push(bot)
  }
  return Array.from(accounts, ([id,destinations]) => {
    // Keep the full account when deciding whether Disconnect removes the
    // last destination. Search only affects which rows are rendered.
    const matches=destinations.filter(bot=>shown.has(bot.id))
    if (!matches.length) return null
    const {accountId,platform,name} = destinations[0]
    const heading = brand(platform)+' · '+name
    const find = platform === 'discord' ? 'Find channels' : 'Find topics'
    function disconnect(bot) {
      const effect = destinations.length === 1
        ? 'This is the last destination for '+heading+'. Relay will also disconnect this bot account.'
        : 'This removes only this destination from '+heading+'. Other destinations will stay connected.'
      show('confirm',{title:'Disconnect '+destinationLabel(bot,data.bots)+'?',
        message:effect+(bot.id===data.mainBotId ? ' This clears the main destination for highlights.' : '')+
          ' Pending deliveries here will be canceled. Posts with no remaining destinations move to On hold.',
        path:'/bots/'+bot.id,label:'Disconnect'})
    }
    return <div className="bot-account" key={id} role="group" aria-label={heading}>
      <div className="setting-item account-heading">
        <div className={'logo '+platform}><BrandIcon platform={platform} size={21}/></div>
        <b>{heading}</b>
        {accountId && <div className="row account-controls">
          {!data.offline && <button className="icon" aria-label={'Edit account '+name} title="Edit bot account" onClick={()=>show('editAccount',{account:destinations[0]})}><Pencil size={16}/></button>}
          <button className="button" onClick={()=>show('bot',{accountId})}>
            <Plus size={15}/>{addLabel(platform)}
          </button>
        </div>}
      </div>
      <ul className="account-destinations">
        {matches.map((bot,index) => {
          const label=destinationLabel(bot,data.bots)
          return <li className="row between" key={bot.id}>
            <div className="destination-info">
              <button type="button" className="review-destination" aria-haspopup="dialog" aria-label={'Upcoming deliveries for '+label}
                onClick={()=>show('channelReview',{botId:bot.id})}>
                <b>{label}</b><ChevronRight size={14} aria-hidden="true"/>
              </button>
              <small>{bot.target}</small><LimitUsage bot={bot}/>
            </div>
            {!data.demo && accountId && (platform === 'discord' || index === matches.findIndex(d=>d.target===bot.target)) &&
              <button className="find-destinations" aria-haspopup="dialog" aria-label={find+' for '+label}
                onClick={()=>show('discover',{id:bot.id})}><Search size={14}/>{find}</button>}
            <div className="row account-controls">
              {accountId && <button className="icon" aria-label={'Edit destination '+label} title="Edit destination" onClick={()=>show('editDestination',{destination:bot})}><Pencil size={16}/></button>}
              <button className="icon" title={'Disconnect '+label+' from '+name} onClick={()=>disconnect(bot)}><Trash2 size={17}/></button>
            </div>
          </li>
        })}
      </ul>
    </div>
  })
}

export function Settings() {
  const { data, show } = usePortal()
  const admin = data.user.admin
  const search=useDestinationSearch(data.bots)
  return <MotionLayout className="narrow settings" watch={data} items="section">
    <div className="title-row"><h1>Settings</h1></div>
    {data.offline && <div className="notice" role="status">Sample channels and posts stay in memory until restart. No credentials are needed. Relay cannot contact providers or send messages.</div>}
    {!data.offline && !data.demo && data.deliveryEnabled===false && <div className="notice" role="status">
      Delivery is off. Changes to this workspace are saved.{admin && ' Connecting bots, checking destinations and scanning channels still contact the provider.'}
    </div>}
    <section>
      <div className="between row schedule-heading"><h2><Timer size={20}/>Automatic schedule</h2>
        {admin ? <button onClick={() => show('buffer')} className="button">{data.daily ? 'Spread over day' : interval(data.buffer)+' buffer'}<ChevronRight size={15}/></button>
          : <b>{data.daily ? 'Spread over day' : interval(data.buffer)+' buffer'}</b>}
      </div>
      <p>{data.daily ? windowLabel(data.daily) : 'Set a fixed buffer or spread posts over the day.'} Custom times stay fixed.</p>
    </section>
    <section>
      <div className="between row"><h2><Radio size={20}/>Destinations</h2>
        {admin && !data.offline && <button className="button" onClick={() => show('bot')}><Plus size={16}/>Connect bot</button>}
      </div>
      {data.demo && <p>Delivery is simulated in this demo.</p>}
      <p>{data.offline && admin ? 'Choose Find channels to add sample Discord channels. Use Main destination to reserve one for highlights.'
        : admin ? 'Connect a bot or add channels, chats and forum topics to a saved bot. Assign member access under Team.'
        : data.bots.length ? 'You can use the destinations below. Adjust your defaults or choose channels on each post.'
        : 'No destinations assigned. You can save posts on hold and ask the administrator for access.'}</p>
      {admin && <HighlightSettings/>}
      <DefaultDestinationsSetting/>
      {admin && <ChannelLimitsSetting/>}
      <DestinationSearch search={search} label="Search saved destinations"/>
      {admin ? <BotAccounts shown={search.ids}/> : search.matches.map(bot => <div className="setting-item" key={bot.id}>
        <div className={'logo '+bot.platform}><BrandIcon platform={bot.platform} size={21}/></div>
        <div><b>{brand(bot.platform)} · {destinationLabel(bot,data.bots)}</b>{bot.id===data.mainBotId && <small>Main destination · Highlights only</small>}</div>
      </div>)}
    </section>
    {!data.offline && admin && data.telegramInbox && <TelegramInbox inbox={data.telegramInbox}/>}
    {!data.offline && <section>
      <h2><Puzzle size={19}/>Chrome extension</h2>
      <p><a className="small-link" href="/relay-extension.zip" download>Download the extension</a> and unzip it. In Chrome’s extensions page, enable Developer mode and choose Load unpacked. Select the unzipped folder.</p>
      <p>In Relay’s extension options, enter this portal URL and your personal key, then choose Test &amp; save.</p>
      <p>When you add two posts on X within five minutes and both are still queued, choose <b>Pair posts</b> to send them back-to-back.</p>
      <div className="setting-item"><KeyRound size={19}/><div><b>{location.origin}</b><small>{data.hasKey ? 'Your extension key is active' : 'No key created'}</small></div>
        <div className="row actions">{data.hasKey && <button className="icon" title="Revoke key" onClick={() => show('confirm',{title:'Revoke extension key?', message:'Your extension will need a new key to send posts.', path:'/key', label:'Revoke'})}><Trash2 size={17}/></button>}
          <button className="button" onClick={() => show('key')}>{data.hasKey ? 'Replace key' : 'Create key'}</button>
        </div>
      </div>
    </section>}
    {!data.offline && <section>
      <h2><UserRound size={20}/>Your account</h2>
      <div className="setting-item">
        <span className="avatar fallback">{data.user.username[0].toUpperCase()}</span>
        <div><b>{data.user.username}</b><small>{admin ? 'Administrator' : 'Member'}</small></div>
        <div className="row actions"><button className="button" disabled={data.demo} aria-describedby={data.demo ? 'password-demo' : undefined} onClick={() => show('password')}><KeyRound size={15}/>Change password</button></div>
      </div>
      {data.demo && <p id="password-demo">The demo account password can’t be changed.</p>}
    </section>}
    {admin && <section>
      <div className="row between team-heading"><h2><Users size={20}/>Team</h2>
        {!data.offline && <div className="row team-buttons"><button onClick={() => show('user')} className="button"><Plus size={16}/>Add login</button><button onClick={() => show('invite')} className="button primary"><Link2 size={16}/>Invite member</button></div>}
      </div>
      <p>Choose which destinations each member can see and use in Relay{!data.offline && ' and the Chrome extension'}. New destinations need a separate grant.</p>
      {data.users.map(user => {
        const groups = data.bots.filter(bot => user.botIds?.includes(bot.id)).map(bot => [brand(bot.platform),bot.name,bot.group].join(' · '))
        const reset = !data.offline && !user.admin && data.resets?.find(reset => reset.userId === user.id)
        return <div key={user.id} className="setting-item team-row">
          <span className="avatar fallback">{user.username[0].toUpperCase()}</span>
          <div className="team-info"><b>{user.username}</b>
            <small>{user.admin ? 'Administrator · All current and future destinations' : 'Member · '+(groups.join(', ') || 'No destinations')}</small>
            {reset && <small className="reset-note"><KeyRound size={13}/>Password reset link active until {new Date(reset.expiresAt).toLocaleString()}
              <button className="small-link" aria-label={'Revoke password reset link for '+user.username} onClick={() => show('confirm',{title:'Revoke reset link?',message:'The link for '+user.username+' will stop working. Their current password stays the same.',path:'/users/'+user.id+'/reset',label:'Revoke'})}>Revoke</button>
            </small>}
          </div>
          {!user.admin && <div className="row actions">
            <button className="button" aria-label={'Edit access for '+user.username} onClick={() => show('user',{member:user})}>Edit access</button>
            {!data.offline && <>
              <button className="button" aria-label={'Reset password for '+user.username} onClick={() => show('reset',{member:user})}>Reset password</button>
              <button className="icon" title={'Remove '+user.username} onClick={() => show('confirm',{title:'Remove '+user.username+'?', message:'Their sessions and extension key will expire immediately. Relay cancels their pending deliveries. Messages already sent or in progress cannot be recalled.',path:'/users/'+user.id,label:'Remove'})}><Trash2 size={17}/></button>
            </>}
          </div>}
        </div>
      })}
      {!data.offline && !!data.invites?.length && <div className="pending-invites">
        <h3>Pending invitations</h3>
        {data.invites.map(invite => <div key={invite.id} className="setting-item team-row">
          <Link2 size={20}/>
          <div className="team-info"><b>Single-use invitation</b><small>{data.bots.filter(bot=>invite.botIds.includes(bot.id)).map(bot=>brand(bot.platform)+' · '+bot.group).join(', ') || 'No destinations'}</small>
            <small>Expires {new Date(invite.expiresAt).toLocaleString()} · Created {new Date(invite.createdAt).toLocaleDateString()}</small></div>
          <button className="button" onClick={()=>show('confirm',{title:'Revoke invitation?',message:'This link will no longer be usable. Existing members are unaffected.',path:'/invites/'+invite.id,label:'Revoke'})}>Revoke</button>
        </div>)}
      </div>}
    </section>}
    {admin && <Activity/>}
  </MotionLayout>
}

const actionLabels = {
  'invite.created':'Created an invitation','invite.accepted':'Joined by invitation','invite.revoked':'Revoked an invitation',
  'account.login':'Signed in','account.logout':'Signed out','key.issued':'Created or replaced an extension key','key.revoked':'Revoked an extension key',
  'post.added':'Added a post','post.updated':'Updated a post','post.removed':'Removed a post','post.undone':'Undid a capture',
  'post.paired':'Paired two posts','post.unpaired':'Unpaired two posts',
  'highlights.updated':'Changed the main destination','post.highlighted':'Marked a post as a highlight','post.unhighlighted':'Removed a highlight',
  'capture.defaults-updated':'Changed personal posting defaults',
  'post.sent':'Sent a post now','post.send-unconfirmed':'Requested immediate delivery (not fully confirmed)',
  'message.deleted':'Deleted a bot message','message.delete-unconfirmed':'Message deletion was not confirmed',
  'member.added':'Added a login','member.access-updated':'Changed destination access','member.removed':'Removed a member',
  'account.password-changed':'Changed their password','account.password-reset':'Reset their password',
  'member.reset-created':'Created a password reset link','member.reset-revoked':'Revoked a password reset link',
  'settings.updated':'Updated pipeline settings','channel-limits.updated':'Changed channel limits','bot.account-updated':'Updated a bot account',
  'destination.updated':'Updated a destination','destination.connected':'Connected a destination','destination.disconnected':'Disconnected a destination',
  'telegram-inbox.connected':'Connected the Telegram inbox','telegram-inbox.link-created':'Created a Telegram inbox link',
  'telegram-inbox.linked':'Linked a Telegram account to the inbox','telegram-inbox.updated':'Changed Telegram inbox settings',
  'telegram-inbox.disconnected':'Disconnected the Telegram inbox',
}

function RoutingActivity({event}) {
  const detail=event.detail
  const label=bot=>bot ? brand(bot.platform)+' · '+bot.group : 'No main destination'
  if (event.action==='highlights.updated' && 'main' in detail) {
    return <small>{label(detail.previousMain)} → {label(detail.main)}</small>
  }
  if (event.action!=='channel-limits.updated' || !Array.isArray(detail.changes)) return null
  const limit=n=>n==null ? 'No limit' : n+' per day'
  const rows=detail.changes.map(bot=><small key={bot.id}>
    {label(bot)} · {limit(bot.previousLimit)} → {limit(bot.limit)}
  </small>)
  return <>
    {detail.previousTimeZone!==detail.timeZone && <small>Time zone · {detail.previousTimeZone} → {detail.timeZone}</small>}
    {rows.length<=3 ? rows : <details><summary>{rows.length} changed limits</summary>{rows}</details>}
  </>
}

function Activity() {
  const {data,request} = usePortal()
  const [older,setOlder] = useState(null)
  const [loading,setLoading] = useState(false)
  const [error,setError] = useState('')
  const page = older ?? data.activity ?? {events:[],next:null}
  async function next() {
    setLoading(true);setError('')
    try {setOlder(await request('/activity?before='+page.next))}
    catch (e) {setError(e.message)}
    finally {setLoading(false)}
  }
  return <section>
    <div className="row between"><h2><History size={20}/>Team activity</h2>{older && <button className="button" disabled={loading} onClick={()=>{setOlder(null);setError('')}}>Latest</button>}</div>
    <p>Account and board changes, including extension captures. Only you can see this log.</p>
    {page.events.length ? <ul className="activity-list">{page.events.map(event=>{
      const detail = event.detail
      const names = detail.destinations?.map(bot=>brand(bot.platform)+' · '+bot.group) ?? detail.botIds?.map(id=>{
        const bot = data.bots.find(bot=>bot.id===id)
        return bot ? brand(bot.platform)+' · '+bot.group : id
      })
      const bot = data.bots.find(bot=>bot.id===detail.botId)
      return <li key={event.id}>
        <div className="row between activity-head"><b>{event.username}</b><time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleString()}</time></div>
        <div>{actionLabels[event.action] ?? event.action}{detail.member && ' · '+detail.member}{detail.mode && ' · '+detail.mode}{event.source==='extension' && ' · Chrome extension'}{event.source==='server' && ' · Server recovery'}{event.source==='telegram' && ' · Telegram inbox'}{detail.bot && ' · @'+detail.bot}{detail.telegram && ' · '+detail.telegram}</div>
        {detail.url && <small>{detail.url}</small>}
        {names?.length>0 && <small>{names.join(', ')}</small>}
        <RoutingActivity event={event}/>
        {detail.botId && !('main' in detail) && <small>{bot ? brand(bot.platform)+' · '+bot.group : detail.botId}</small>}
        {detail.inviteId && <small>Invitation {detail.inviteId.slice(0,8)}</small>}
      </li>
    })}</ul> : <p>No activity recorded yet.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {page.next && <button className="button" disabled={loading} onClick={next}>{loading ? 'Loading…':'Older activity'}</button>}
  </section>
}

function MemberAccess({member,invite=false}) {
  const {data,submit,change,busy} = usePortal()
  const search=useDestinationSearch(data.bots)
  const initialIds = member?.botIds ?? []
  const [selectedIds,setSelectedIds] = useState(initialIds)
  const [original] = useState(()=>destinationRevisions(data))
  const [created,setCreated] = useState(null)
  const botIds = data.bots.filter(bot => selectedIds.includes(bot.id)).map(bot => bot.id)
  const targetRevisions = destinationRevisions(data,botIds)
  const outside = botIds.filter(id=>!search.ids.has(id)).length
  const revoking = initialIds.some(id => !botIds.includes(id))
  const current = member && data.users.find(user => user.id === member.id)
  const currentIds = current?.botIds ?? []
  const stale = member && (!current || current.admin || currentIds.length !== initialIds.length ||
    currentIds.some(id => !initialIds.includes(id)) || selectedIds.some(id=>targetRevisions[id]!==original[id]))

  async function save(event) {
    event.preventDefault()
    if (stale || busy) return
    if (member) return submit('/users/'+member.id+'/access','PATCH',{botIds,previousBotIds:initialIds,targetRevisions},'Destination access updated')
    if (invite) {
      const result = await change('/invites','POST',{botIds})
      if (result) setCreated(result)
      return
    }
    const credentials = Object.fromEntries(new FormData(event.currentTarget))
    submit('/users','POST',{...credentials,botIds},'Login added')
  }

  if (created) return <LinkReady title="Invitation ready" label="Invitation link" link={location.origin+'/#invite='+created.token}
    note="This is the only time Relay displays the link. Revoke it in Team if you no longer intend to use it.">
    <p>Copy and share this link privately. It can be used once and expires {new Date(created.expiresAt).toLocaleString()}. The recipient will choose their username and password.</p>
  </LinkReady>
  return <Dialog title={invite ? 'Invite a member' : member ? 'Edit access for '+member.username : 'Add login'}>
    <form method="post" onSubmit={save}>
      {invite ? <p>The recipient chooses their own login. Select only destinations they should be able to see and manage.</p> : !member && <Credentials/>}
      <fieldset disabled={busy || stale}>
        <legend>Destination access</legend>
        <DestinationSearch search={search} label="Search access destinations">
          {outside>0 && outside+' selected outside this search.'}
        </DestinationSearch>
        {data.bots.length ? <div className="access-options">
          {search.matches.map(bot => <label key={bot.id} className={'access-option '+bot.platform}>
            <input type="checkbox" checked={selectedIds.includes(bot.id)} onChange={() => setSelectedIds(ids=>flip(ids,bot.id))}/>
            <BrandIcon platform={bot.platform} size={18}/>
            <span>{brand(bot.platform)} · {destinationLabel(bot,data.bots)}<small>{bot.name} · {bot.target}{bot.id===data.mainBotId && ' · Highlights only'}</small></span>
          </label>)}
        </div> : <small>Connect a bot under Destinations to grant access later.</small>}
        <small>{!botIds.length ? 'With no destinations, this member can only save posts on hold.'
          : botIds.includes(data.mainBotId) ? 'Chrome captures skip the main destination. Members can mark eligible posts as highlights in Relay.'
          : 'This member can see and use the selected destinations and set personal posting defaults.'}</small>
      </fieldset>
      {stale ? <p role="alert" className="error">This login or its access changed. Close this dialog and review the current settings.</p>
        : revoking && <p role="status" className="access-warning">Removing access cancels this member’s pending deliveries to the unchecked destinations. Messages already sent or in progress cannot be recalled.</p>}
      <Footer label={invite ? 'Create invitation' : member ? 'Save access':'Add login'} disabled={stale}/>
    </form>
  </Dialog>
}

// A one-time link shown right after it's created, with a copy button.
function LinkReady({title,label,link,note,children}) {
  const {close} = usePortal()
  const [copied,setCopied] = useState('')
  return <Dialog title={title}>
    {children}
    <input aria-label={label} autoComplete="off" readOnly value={link} onFocus={e=>e.target.select()}/>
    <small>{note}</small>
    <div className="row between"><button className="button" onClick={async()=>{
      try {await navigator.clipboard.writeText(link);setCopied('Copied')}
      catch {setCopied('Select and copy the link above.')}
    }}><Copy size={16}/>{copied || 'Copy link'}</button><button className="button primary" onClick={close}>Done</button></div>
  </Dialog>
}

function ResetPassword({member}) {
  const {data,change} = usePortal()
  const [created,setCreated] = useState(null)
  const active = data.resets?.some(reset => reset.userId === member.id)
  const current = data.users.find(user => user.id === member.id)
  if (created) return <LinkReady title="Reset link ready" label="Password reset link" link={location.origin+'/#reset='+created.token}
    note={'Expires '+new Date(created.expiresAt).toLocaleString()+'. This is the only time Relay displays the link. Revoke it in Team if you no longer need it.'}>
    <p>Share this link privately. It works once and expires in 24 hours. Using it signs them out everywhere. Their queue, posts and destination access stay as they are.</p>
  </LinkReady>
  async function create(event) {
    event.preventDefault()
    const result = await change('/users/'+member.id+'/reset','POST')
    if (result) setCreated(result)
  }
  return <Dialog title={'Reset password for '+member.username+'?'}>
    <form method="post" onSubmit={create}>
      <p>Relay creates a single-use link for {member.username} to choose a new password. Their current password keeps working until they use it.{active && ' This replaces the reset link you created earlier.'}</p>
      {(!current || current.admin) && <p role="alert" className="error">This login changed. Close this dialog and review the current settings.</p>}
      <Footer label="Create reset link" disabled={!current || current.admin}/>
    </form>
  </Dialog>
}

function ChangePassword() {
  const {data,submit,clearError} = usePortal()
  const [mismatch,setMismatch] = useState('')
  function save(event) {
    event.preventDefault()
    const {currentPassword,newPassword,confirm} = Object.fromEntries(new FormData(event.currentTarget))
    if (newPassword !== confirm) return setMismatch('The new passwords don’t match.')
    submit('/password','POST',{currentPassword,newPassword},'Password changed. Other sessions were signed out.')
  }
  return <Dialog title="Change password">
    <form method="post" onSubmit={save} onInput={() => {setMismatch('');clearError()}}>
      <input name="username" autoComplete="username" value={data.user.username} readOnly hidden/>
      <label>Current password<input name="currentPassword" type="password" required maxLength="256" autoComplete="current-password"/></label>
      <label>New password<input name="newPassword" type="password" required minLength="10" maxLength="256" autoComplete="new-password" placeholder="At least 10 characters"/>
        <small>10 to 256 characters. Other sessions and devices will be signed out. This one stays signed in.</small></label>
      <label>Confirm new password<input name="confirm" type="password" required minLength="10" maxLength="256" autoComplete="new-password"/></label>
      {mismatch && <p role="alert" className="error">{mismatch}</p>}
      <Footer label="Change password"/>
    </form>
  </Dialog>
}

function NoDestinations() {
  const {data} = usePortal()
  return data.user.admin ? <a href="#settings" className="small-link">Connect a bot in Settings</a>
    : <small>No destinations assigned. Ask the administrator for access to schedule posts.</small>
}

function Schedule({ post }) {
  const { data, submit } = usePortal()
  const [mode,setMode] = useState(post.manual || post.state === 'queued' ? 'manual':'auto')
  const [time,setTime] = useState(localInput(post.scheduledAt || Date.now()+3600000))
  const [ids,setIds] = useState(() => selected(post))
  const main = data.bots.find(b=>b.id===data.mainBotId)
  const revisions = destinationRevisions(data)
  const [original] = useState(()=>({post:scheduleSnapshot(post,data),mainBotId:data.mainBotId,revision:main?.revision,revisions}))
  const stale = data.mainBotId!==original.mainBotId || main?.revision!==original.revision ||
    JSON.stringify(scheduleSnapshot(post,data))!==JSON.stringify(original.post) ||
    ids.some(id=>revisions[id]!==original.revisions[id])
  const active = ids.filter(id => data.bots.some(bot => bot.id === id) && (id!==data.mainBotId || post.highlighted))
  function save(event) {
    event.preventDefault()
    if (stale || !active.length) return
    const review={...original.post,targetRevisions:Object.fromEntries(active.map(id=>[id,original.revisions[id]]))}
    submit('/posts/'+post.id,'PATCH',{mode,targets:active,scheduledAt:new Date(time).getTime(),review},'Post scheduled')
  }
  return <Dialog title={post.state === 'failed' ? 'Retry delivery' : 'Schedule post'}>
    <form onSubmit={save}>
      {post.pairPosition && <p><b>Changing this schedule unpairs the posts.</b> The other post stays on the automatic schedule.</p>}
      <div className="choice">
        <button type="button" aria-pressed={mode==='auto'} onClick={() => setMode('auto')}>Automatic</button>
        <button type="button" aria-pressed={mode==='manual'} onClick={() => setMode('manual')}>Custom time</button>
      </div>
      {mode==='manual' ? <label>Date and time<input type="datetime-local" required value={time} min={localInput(Date.now())} max={localInput(Date.UTC(9999,0)-60_000)} onChange={e=>setTime(e.target.value)}/><small>{Intl.DateTimeFormat().resolvedOptions().timeZone} · Overrides automatic spacing</small></label>
        : data.daily ? <p>Spread across the remaining daily window. {windowLabel(data.daily)}</p>
        : <p>Use the next open slot with a {interval(data.buffer)} buffer.</p>}
      {data.bots.length ? <fieldset><legend>Destinations</legend>
        <Targets active={active} highlighted={post.highlighted} deliveries={post.deliveries} onToggle={id => setIds(flip(active,id))}/>
        {data.mainBotId && !post.highlighted && <small>Only highlights can go to the main destination.</small>}
        {!active.length && <small>Select a destination to schedule this post.</small>}
      </fieldset> : <NoDestinations/>}
      {stale && <p role="alert" className="error">This post or its destinations changed. Reopen the schedule to review it again.</p>}
      <Footer label="Schedule" disabled={stale || !active.length}/>
    </form>
  </Dialog>
}

const linkLines = value => value.split(/\r\n?|\n/).map(line=>line.trim()).filter(Boolean)

function Add() {
  const { data, submit, clearError } = usePortal()
  const main = data.bots.find(b=>b.id===data.mainBotId)
  const [highlight,setHighlight] = useState(null)
  const [ids,setIds] = useState(() => defaultIds(data))
  const revisions = destinationRevisions(data)
  const [seen,setSeen] = useState(()=>revisions)
  const active = ids.filter(id => data.bots.some(bot => bot.id === id) && (id!==data.mainBotId || highlight))
  const moved = ids.filter(id=>id!==highlight?.mainBotId && (id===data.mainBotId || revisions[id]!==seen[id]))
  const stale = highlight && (data.canHighlight===false || highlight.mainBotId !== (data.mainBotId ?? null) ||
    highlight.mainRevision !== (main?.revision ?? null))
  const [hold,setHold] = useState(false)
  const [input,setInput] = useState('')
  const linksField = useRef(null)
  function resetMoved() {
    clearError()
    setIds(ids.filter(id=>!moved.includes(id)))
    setSeen(revisions)
  }
  function toggle(id) {
    clearError()
    setSeen({...seen,[id]:revisions[id]})
    setIds(flip(active,id))
  }
  function mark(checked) {
    clearError()
    setHighlight(checked ? {highlighted:true,mainBotId:main?.id ?? null,mainRevision:main?.revision ?? null} : null)
    const others = ids.filter(id=>id!==data.mainBotId && id!==highlight?.mainBotId)
    setIds(checked && main ? [...others,main.id] : others)
  }
  const previous = !hold && active.length > 0 && data.pairCandidate && data.posts.find(post=>
    post.id===data.pairCandidate && post.state==='queued' && !post.manual && !post.pairPosition &&
    post.deliveries.length===active.length && post.deliveries.every(d=>d.status==='pending' && active.includes(d.botId)))
  function drop(event) {
    event.preventDefault()
    // Browser link drags can include a title in text/plain and comments
    // in text/uri-list. Prefer the actual addresses and preserve their order.
    const uris = event.dataTransfer.getData('text/uri-list')
    const urls = linkLines(uris || event.dataTransfer.getData('text/plain')).filter(line=>!uris || !line.startsWith('#'))
    if (!urls.length) return
    clearError()
    linksField.current.setCustomValidity('')
    setInput(current=>[current.trimEnd(),...urls].filter(Boolean).join('\n'))
    linksField.current.focus()
  }
  function save(event) {
    event.preventDefault()
    if (stale || moved.length) return
    const [url,...links] = linkLines(input)
    if (!url || [url,...links].some(value=>!/^https?:\/\/\S+$/i.test(value))) {
      linksField.current.setCustomValidity('Enter one complete HTTP or HTTPS link per line.')
      linksField.current.reportValidity()
      return
    }
    const fields = event.currentTarget.elements
    const pairWith = previous && fields.pairWith?.checked ? previous.id : undefined
    submit('/posts','POST',{url, ...(links.length ? {links} : {}), text:fields.text.value, targets:active,
      targetRevisions:destinationRevisions(data,active), hold:hold || !active.length, pairWith,...highlight},
      pairWith ? 'Posts paired' : hold || !active.length ? 'Post added to On hold' : 'Post scheduled')
  }
  return <Dialog title="Add post">
    <form onSubmit={save} onDragOver={e=>e.preventDefault()} onDrop={drop}>
      <div>
        <label htmlFor="post-links">Links</label>
        <textarea id="post-links" required ref={linksField} rows="3" value={input} spellCheck={false}
          aria-describedby="link-help" placeholder="Paste or drop links here" autoCapitalize="none"
          onChange={e=>{e.target.setCustomValidity('');clearError();setInput(e.target.value)}}/>
        <small id="link-help">One HTTP or HTTPS link per line, main link first. Relay sends all links in one message, up to 2,000 characters.</small>
      </div>
      <label>Preview note (optional)<textarea name="text" rows="2" maxLength="26000" placeholder="Visible in Relay only"/></label>
      {stale ? <p className="error" role="alert">The main destination changed. <button type="button" className="small-link" onClick={()=>mark(false)}>Clear highlight and review</button></p>
        : <HighlightChoice checked={!!highlight} onChange={mark} mainSelected={active.includes(main?.id)}/>}
      {moved.length>0 && <p role="alert" className="error">A selected destination changed. Your draft is still here. <button type="button" className="small-link" onClick={resetMoved}>Clear changed destinations and review</button></p>}
      {data.bots.length ? <fieldset><legend>Destinations</legend><Targets active={active} highlighted={!!highlight && !stale} onToggle={moved.length || stale ? null : toggle}/></fieldset> : <NoDestinations/>}
      <label className="row check"><input type="checkbox" disabled={!active.length} checked={hold || !active.length} onChange={e=>setHold(e.target.checked)}/>Keep on hold</label>
      {/* A new candidate must never inherit the previous checkbox selection. */}
      {previous && <div className="pair-choice" key={previous.id}>
        <label className="row check"><input type="checkbox" name="pairWith" aria-describedby="pair-help"/>Pair with previous post</label>
        <small id="pair-help">Send this post right after <a className="small-link" target="_blank" rel="noreferrer" href={previous.url}>
          {previous.handle ? '@'+previous.handle : previous.authorName || previous.url}<ArrowUpRight size={13} aria-hidden="true"/>
        </a></small>
      </div>}
      <Footer label="Add post" disabled={!!stale || !!moved.length}/>
    </form>
  </Dialog>
}

function BotInstructions({discord}) {
  return <ol className="bot-steps">
    {discord ? <>
      <li>Open or create an app in the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>. Get a new bot’s token under <b>Bot</b>. For an existing bot, use its saved token.</li>
      <li>Under <b>Installation</b>, use Guild Install with the bot scope. Invite it with View Channel and Send Messages.</li>
      <li>Turn on Developer Mode in Discord’s Advanced settings. Right-click the channel and choose <b>Copy Channel ID</b>.</li>
    </> : <>
      <li>In <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, use <b>/mybots</b> to find your bot’s API token or <b>/newbot</b> for a new bot.</li>
      <li>Add it to the group with permission to send messages. For a channel, grant the bot permission to post as an administrator.</li>
      <li>Use a public @username, negative chat ID or topic link. For a private destination, try <b>Find chat ID</b> below.</li>
    </>}
  </ol>
}

// Save only edits the user makes in a focused field. Password managers can set
// DOM values without an input event, so compare again at every request boundary.
function useBotEntry(onEdit, initial = '') {
  const element = useRef(null)
  const accepted = useRef(initial)
  const [ready,setReady] = useState(Boolean(initial.trim()))
  const warned = 'Please type or paste this value yourself.'

  function set(value) {
    const field = element.current
    if (field.value !== value) field.value = value
    field.setCustomValidity('')
    accepted.current = value
    setReady(Boolean(value.trim()))
    onEdit(value)
  }
  function reject() {
    set('')
    element.current.setCustomValidity(warned)
  }
  function reconcile() {
    if (element.current.value !== accepted.current) reject()
  }
  useEffect(() => {
    const field = element.current
    if (!field) return
    // Avoid appending a real keystroke to a value silently injected during focus.
    function beforeInput(event) {
      if (field.value !== accepted.current) {
        event.preventDefault()
        reject()
      }
    }
    field.addEventListener('beforeinput', beforeInput)
    return () => field.removeEventListener('beforeinput', beforeInput)
  },[])
  function input(event) {
    const {currentTarget:field,nativeEvent} = event
    const value = field.value.replace(/[\r\n]+$/, '')
    if (!nativeEvent.isTrusted || document.activeElement !== field ||
        !/^(insertText|insertFromPaste|insertCompositionText|delete\w+)$/.test(nativeEvent.inputType) ||
        /[\r\n]/.test(value)) return reject()
    set(value)
  }
  function read() {
    reconcile()
    // A deliberately empty optional entry is valid. An unexpected replacement
    // must abort the action, never silently clear a topic or replace a token.
    return element.current.reportValidity() ? accepted.current.trim() : null
  }
  return {set,read,ready,props:{ref:element,defaultValue:initial,onInput:input,onFocus:reconcile,onBlur:reconcile}}
}

function BotEntry({entry,label,secret=false,placeholder,optional=false,numeric=false,maxLength}) {
  const {busy} = usePortal()
  // Chrome recognizes password + text input pairs as saved portal logins.
  // Fall back to native password masking where text security is unavailable.
  const fallback = secret && !globalThis.CSS?.supports?.('-webkit-text-security','disc')
  const Field = fallback ? 'input' : 'textarea'
  return <label>{label}
    <Field {...entry.props} {...(fallback ? {type:'password'} : {rows:1,wrap:'off','aria-multiline':false})}
      aria-label={label} className={secret ? 'bot-entry bot-secret' : 'bot-entry'}
      autoComplete={fallback ? 'new-password' : 'off'} autoCapitalize="none" autoCorrect="off" spellCheck={false}
      data-1p-ignore="true" data-lpignore="true" data-bwignore="true" data-form-type="other"
      required={!optional} disabled={busy} inputMode={numeric ? 'numeric' : undefined}
      maxLength={maxLength ?? (secret ? 280 : 256)} placeholder={placeholder}
      onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing) e.preventDefault()}}/>
  </label>
}

function SavedBot({account}) {
  return <div className={'row saved-bot '+account.platform}>
    <BrandIcon platform={account.platform} size={19}/><b>{brand(account.platform)} · {account.name}</b>
  </div>
}

function EditAccount({account}) {
  const {data,busy,clearError,close,submit} = usePortal()
  const [changed,setChanged] = useState(false)
  const label = useBotEntry(value => {
    setChanged(value.trim() !== account.name)
    clearError()
  },account.name)
  const replacement = useBotEntry(clearError)
  const current = data.bots.find(bot => bot.accountId === account.accountId)
  const stale = !current || current.accountRevision !== account.accountRevision
  function save() {
    if (busy || stale) return
    const name = label.read()
    if (!name) return
    const token = data.demo ? '' : replacement.read()
    if (token === null || (!token && name === account.name)) return
    submit('/bot-accounts/'+account.accountId,'PATCH',{
      name,accountRevision:account.accountRevision,...(token ? {token} : {})
    },'Bot account updated')
  }
  return <Dialog title="Edit bot account">
    <div className="bot-form" role="group" aria-label="Bot account details">
      <SavedBot account={account}/>
      <BotEntry entry={label} label="Account name" maxLength={64} placeholder="Name in Relay"/>
      <small>This name identifies the bot inside Relay. It does not rename the account on {brand(account.platform)}.</small>
      {!data.demo && <>
        <BotEntry entry={replacement} label="Replacement bot token (optional)" optional secret placeholder="Leave blank to keep the saved token"/>
        <small>Use a token for the same bot only. Replacing it updates the connection for all of this bot’s destinations.</small>
      </>}
      {stale && <p className="error" role="alert">The account changed. Close this dialog and review the latest details.</p>}
      <footer className="form-footer">
        <button type="button" className="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="button" className="button primary" disabled={busy || stale || !label.ready || (!changed && !replacement.ready)} onClick={save}>
          {busy ? 'Saving…' : 'Save account'}
        </button>
      </footer>
    </div>
  </Dialog>
}

function BotForm({platform,account,editing,initialTarget=''}) {
  const {data,submit,change,busy,close,clearError,show} = usePortal()
  const discord = platform === 'discord'
  const finder = useRef(null)
  const confirm = useRef(null)
  const [dedicated,setDedicated] = useState(false)
  const [result,setResult] = useState(null)
  const [target,setTarget] = useState(editing?.target ?? initialTarget)
  const [checked,setChecked] = useState(null)
  const [looking,setLooking] = useState(false)

  const current = editing && data.bots.find(bot => bot.id === editing.id)
  const stale = editing && (!current || current.accountId !== editing.accountId ||
    current.revision !== editing.revision || current.accountRevision !== editing.accountRevision)
  const initialTopic = String(editing?.threadId ?? '')
  const [topicText,setTopicText] = useState(initialTopic)
  function resetCheck() {
    setChecked(null)
    clearError()
  }
  const destination = useBotEntry(value => {
    setTarget(value)
    resetCheck()
  },editing?.target ?? initialTarget)
  const topic = useBotEntry(value => {
    setTopicText(value)
    resetCheck()
  },initialTopic)
  const token = useBotEntry(() => {
    if (result?.chats.some(c => c.id === target)) destination.set('')
    setDedicated(false)
    setResult(null)
    setChecked(null)
    clearError()
  })
  function selectChat(id) {
    destination.set(id)
    topic.set('')
    finder.current.open = false
    requestAnimationFrame(() => confirm.current?.focus())
  }
  function connection() {
    if (account) return {accountId:account.accountId}
    const entered = data.demo ? 'simulated' : token.read()
    return entered ? {token:entered} : null
  }
  async function discover() {
    if (busy || stale || !dedicated) return
    const source = connection()
    if (!source) return
    setResult(null)
    setLooking(true)
    setChecked(null)
    const matches = await change('/bots/telegram/chats','POST',{...source,dedicated})
    setResult(matches)
    setLooking(false)
  }
  const invalidTopic = !discord && topicText.trim() && (!/^[1-9]\d{0,9}$/.test(topicText.trim()) || Number(topicText) > 2147483647)
  async function connect() {
    if (busy || stale || invalidTopic) return
    const source = connection()
    if (!source) return
    const address = destination.read()
    if (!address) return
    const thread = discord ? '' : topic.read()
    if (thread === null) return
    if (!checked) {
      if (data.demo) {
        setChecked({target:address,threadId:thread ? Number(thread) : null,group:address+(thread ? ' · Topic '+thread : '')})
      } else {
        setChecked(await change('/bots/check','POST',{
          platform,...source,target:address,...(!discord && {threadId:thread})
        }))
      }
      return
    }
    // Use the verified chat and topic, including IDs extracted from a link.
    const threadId = checked.threadId ?? null
    if (editing) {
      return submit('/bots/'+editing.id,'PATCH',{
        target:checked.target,threadId,revision:editing.revision,accountRevision:editing.accountRevision
      },'Destination updated')
    }
    const saved = await change('/bots','POST',{
      platform,...source,target:checked.target,...(!discord && {threadId})
    },data.demo ? 'Demo destination connected' : account ? 'Destination added' : 'Bot connected')
    if (!saved) return
    if (!data.demo && saved.botId && (discord || checked.forum || threadId)) {
      show('discover',{id:saved.botId,added:true})
    } else close()
  }
  const unchanged = editing && target.trim() === editing.target && topicText.trim() === initialTopic
  const ready = !stale && !unchanged && !invalidTopic && destination.ready && (data.demo || account || token.ready)
  const action = editing ? 'Save destination' : account ? addLabel(platform) : data.demo ? 'Connect demo bot' : 'Connect bot'
  return <div className="bot-form" role="group" aria-label={brand(platform)+' connection'}>
    {account && <SavedBot account={account}/>}
    {editing && <p>Current destination <b>{editing.group}</b></p>}
    {data.offline ? <p>Use a sample Discord channel ID from 101 to 106.</p>
      : editing ? null : data.demo ? <p>Choose a sample destination. This demo never connects to a provider.</p>
      : account ? <p>{discord ? 'Give this bot permission to view and send messages in the channel, then paste the channel ID or link.'
        : 'Add this bot with permission to post. Use a negative chat ID, public @username or topic link.'}</p> : <>
      <BotInstructions discord={discord}/>
      <BotEntry entry={token} label="Bot token" secret placeholder={discord ? 'Bot token without the Bot prefix' : 'API token from BotFather'}/>
    </>}
    <BotEntry entry={destination} label={data.demo ? 'Sample destination' : discord ? 'Channel ID or link' : 'Group or channel'}
      placeholder={data.demo ? 'Daily picks' : discord ? 'Channel ID or discord.com channel link' : 'Chat ID, @username or t.me topic link'}/>
    {!discord && <div className="topic-entry">
      <BotEntry entry={topic} label="Topic ID (optional)" optional numeric placeholder="Leave blank for the main chat"/>
      {topic.ready && <button type="button" className="small-link" disabled={busy} onClick={()=>topic.set('')}>Clear topic</button>}
      {invalidTopic ? <small role="alert" className="error">Use a topic ID from 1 to 2147483647.</small> :
        <small>For a forum topic, enter its ID here or paste a topic link above. Clear this field if the ID differs from the link. For the main chat, use a chat ID or @username with this field blank.</small>}
    </div>}
    {!data.offline && !data.demo && !discord && <details ref={finder} className="chat-finder">
      <summary>Find chat ID</summary>
      <p>In the group, send <code>/relay@YourBot</code> using your bot’s username. For a channel, check after a new channel post.</p>
      <p>Relay reads pending updates once. This can interrupt another app polling the same bot. For a shared bot, enter the ID manually.</p>
      <label className="row check"><input type="checkbox" checked={dedicated} disabled={busy} onChange={e=>{setDedicated(e.target.checked);setResult(null);clearError()}}/>No other app reads this bot’s updates.</label>
      <button type="button" className="button" disabled={busy || stale || !dedicated || (!account && !token.ready)} onClick={discover}>{looking ? 'Looking…':'Look up chats'}</button>
      <div aria-live="polite">
        {result && (result.chats.length ? <>
          <small>Newest activity first. Select an ID, then check its name.</small>
          <div className="chat-list">{result.chats.map(chat =>
            <button key={chat.id} type="button" aria-pressed={target===chat.id} disabled={busy} onClick={()=>selectChat(chat.id)}>
              <span>{chat.type}</span><code>{chat.id}</code>{target===chat.id && <Check size={15}/>}
            </button>)}</div>
        </> : <small>No eligible chats found. Check that the bot was added and has a recent group command or channel post. You can also enter an ID manually.</small>)}
        {result?.limited && <small>Only the first 100 pending updates were checked. Use a known ID if the chat is missing.</small>}
      </div>
    </details>}
    {stale ? <p className="error" role="alert">This destination or its bot account changed. Close this dialog and review the latest settings.</p> :
      <div className="bot-review" role="status">
        {checked ? <>
          <strong><Check size={16}/>{checked.group}</strong>
          <small>{checked.target}{!discord && !checked.threadId && ' · Main chat'}</small>
          {!data.offline && !data.demo && checked.threadId != null && <small>Check the topic ID carefully. Relay verified the forum, but Telegram confirms the topic only during delivery.</small>}
          {editing ? <p className="access-warning">Saving redirects pending posts to this destination. Existing member permissions will apply here too. {editing.id===data.mainBotId && 'The new location will be the main destination and receive highlights only. '}Review the new location before saving.</p> :
            <small>{data.captureDefaults == null ? 'Your new posts will include this destination by default.' :
              'Use Default destinations to include this channel in new captures.'} Existing posts stay unchanged. Members need access from Team.</small>}
        </> : data.demo || data.offline ? <small>Check the sample destination. No provider will be contacted.</small> :
          <small>Relay checks access with {brand(platform)} without sending a message. {account ? 'Relay will use this bot’s saved connection.' : 'Your token is saved only after you confirm.'}</small>}
      </div>}
    <footer className="form-footer">
      <button type="button" className="button" onClick={close} disabled={busy}>Cancel</button>
      <button ref={confirm} type="button" onClick={connect} className="button primary" disabled={busy || !ready}>{busy ? 'Please wait…' : checked ? action : 'Check destination'}</button>
    </footer>
  </div>
}

function Bot({accountId,initialTarget}) {
  const {busy, clearError, data} = usePortal()
  const [platform,setPlatform] = useState('discord')
  if (accountId) {
    const account = data.bots.find(bot=>bot.accountId===accountId)
    if (!account) return <Dialog title="Connection unavailable"><p>This account is no longer connected. Close the dialog and review your destinations.</p></Dialog>
    return <Dialog title={addLabel(account.platform)}>
      <BotForm key={accountId+'-'+account.accountRevision} platform={account.platform} account={account} initialTarget={initialTarget}/>
    </Dialog>
  }
  return <Dialog title="Connect a bot">
    <div className="choice">{['discord','telegram'].map(p => <button key={p} disabled={busy} type="button" className={p} aria-pressed={platform===p} onClick={() => {clearError(); setPlatform(p)}}><BrandIcon platform={p}/>{brand(p)}</button>)}</div>
    <BotForm key={platform} platform={platform}/>
  </Dialog>
}

const inboxModes = [['hold','Keep on hold for review'],['auto','Add to the queue for my destinations']]
const linkNote = expiresAt => 'Open it on the phone or computer signed in to your Telegram account. It works once and expires '+new Date(expiresAt).toLocaleString()+'.'

function TelegramInbox({inbox}) {
  const {show,change,busy} = usePortal()
  // Show the chosen option while the change is saved, then the server's value.
  const [pending,setPending] = useState(null)
  const shown = {mode:inbox.mode,useFxTwitter:inbox.useFxTwitter,...pending}
  async function save(body) {
    setPending(body)
    try { await change('/telegram-inbox','PATCH',body,'Telegram inbox updated') } finally { setPending(null) }
  }
  return <section>
    <div className="between row"><h2><Inbox size={20}/>Telegram inbox</h2>
      {!inbox.connected && <button className="button" onClick={() => show('inbox')}><Plus size={16}/>Connect bot</button>}
    </div>
    <p>Send links to posts on X in a private chat with your own Telegram bot. Only the Telegram account you link can add posts, and only while you’re the administrator. Messages from anyone else are ignored without a reply.</p>
    {!inbox.enabled && <p className="access-warning">The Telegram inbox is turned off on this server. Set RELAY_TELEGRAM_INBOX=true and restart Relay to read messages.</p>}
    {inbox.connected && <>
      <div className="setting-item">
        <div className="logo telegram"><BrandIcon platform="telegram" size={21}/></div>
        <div><b>@{inbox.bot}</b>
          <small>{inbox.linked ? 'Linked to '+inbox.telegramName : 'Not linked yet. Open the link from your Telegram account.'}</small>
          {inbox.linkExpiresAt && <small>Link active until {new Date(inbox.linkExpiresAt).toLocaleString()}</small>}
        </div>
        <div className="row actions">
          <button className="button" disabled={busy} onClick={() => show('inboxLink')}><Link2 size={15}/>{inbox.linked ? 'Relink' : 'Create link'}</button>
          <button className="icon" title="Disconnect the Telegram inbox" onClick={() => show('confirm',{title:'Disconnect the Telegram inbox?',
            message:'Relay stops reading messages sent to @'+inbox.bot+'. Posts already added stay in Relay. Destinations that use this bot stay connected.',
            path:'/telegram-inbox',label:'Disconnect'})}><Trash2 size={17}/></button>
        </div>
      </div>
      {inbox.status && <p role="alert" className="error">{inbox.status}</p>}
      <fieldset className="inbox-options" disabled={busy}><legend>New posts from Telegram</legend>
        {inboxModes.map(([mode,label]) => <label key={mode} className="row check">
          <input type="radio" name="inbox-mode" checked={shown.mode===mode} onChange={() => save({mode})}/>{label}
        </label>)}
        <label className="row check"><input type="checkbox" checked={shown.useFxTwitter} onChange={e => save({useFxTwitter:e.target.checked})}/>Use FXTwitter links</label>
      </fieldset>
    </>}
  </section>
}

function InboxLinkReady({result,title}) {
  return <LinkReady title={title} label="Telegram link" link={result.linkUrl} note={linkNote(result.expiresAt)}>
    <p>Open this link and press <b>Start</b> in Telegram. That links your Telegram account to the inbox. Keep it private: whoever opens it first can add posts as you.</p>
    <a className="small-link" href={result.linkUrl} target="_blank" rel="noreferrer">Open in Telegram <ArrowUpRight size={15}/></a>
  </LinkReady>
}

function ConnectInbox() {
  const {data,change,busy,clearError} = usePortal()
  const saved = [...new Map(data.bots.filter(bot => bot.platform === 'telegram' && bot.accountId).map(bot => [bot.accountId,bot])).values()]
  const [source,setSource] = useState(saved[0]?.accountId ?? 'token')
  const [mode,setMode] = useState('hold')
  const [useFxTwitter,setFx] = useState(true)
  const [dedicated,setDedicated] = useState(false)
  const [result,setResult] = useState(null)
  const token = useBotEntry(() => clearError())
  if (result) return <InboxLinkReady result={result} title="Link your Telegram account"/>
  async function connect(event) {
    event.preventDefault()
    if (busy || !dedicated) return
    let credential = {accountId:source}
    if (source === 'token') {
      const entered = token.read()
      if (!entered) return
      credential = {token:entered}
    }
    const connected = await change('/telegram-inbox','POST',{...credential,dedicated,mode,useFxTwitter},'Telegram inbox connected')
    if (connected) setResult(connected)
  }
  return <Dialog title="Connect a Telegram inbox">
    <form method="post" className="inbox-connect" onSubmit={connect}>
      <p>Use a bot you control. Relay checks it with Telegram without sending a message, then gives you a one-time link to open from your own Telegram account.</p>
      <fieldset disabled={busy}><legend>Bot</legend>
        {saved.map(bot => <label key={bot.accountId} className="row check">
          <input type="radio" name="inbox-source" checked={source===bot.accountId} onChange={() => {setSource(bot.accountId);clearError()}}/>Saved bot @{bot.name}
        </label>)}
        <label className="row check"><input type="radio" name="inbox-source" checked={source==='token'} onChange={() => {setSource('token');clearError()}}/>Enter a bot token</label>
      </fieldset>
      {source === 'token' && <BotEntry entry={token} label="Bot token" secret placeholder="API token from BotFather"/>}
      <fieldset disabled={busy}><legend>New posts from Telegram</legend>
        {inboxModes.map(([value,label]) => <label key={value} className="row check">
          <input type="radio" name="inbox-new-mode" checked={mode===value} onChange={() => setMode(value)}/>{label}
        </label>)}
        <label className="row check"><input type="checkbox" checked={useFxTwitter} onChange={e => setFx(e.target.checked)}/>Use FXTwitter links</label>
      </fieldset>
      <p className="access-warning">Relay reads and confirms every update this bot receives, so other apps reading the same bot stop getting messages. <b>Find chat ID</b> and <b>Find topics</b> won’t work for this bot while the inbox is connected. Group messages are ignored.</p>
      <label className="row check"><input type="checkbox" required checked={dedicated} disabled={busy} onChange={e => {setDedicated(e.target.checked);clearError()}}/>No other app reads this bot’s updates.</label>
      <Footer label="Connect inbox" disabled={!dedicated || (source === 'token' && !token.ready)}/>
    </form>
  </Dialog>
}

function InboxLink() {
  const {data,change} = usePortal()
  const [result,setResult] = useState(null)
  const inbox = data.telegramInbox
  if (result) return <InboxLinkReady result={result} title="New Telegram link"/>
  async function create(event) {
    event.preventDefault()
    const created = await change('/telegram-inbox/link','POST')
    if (created) setResult(created)
  }
  return <Dialog title={inbox?.linked ? 'Link a different Telegram account?' : 'Create a Telegram link?'}>
    <form method="post" onSubmit={create}>
      <p>{inbox?.linked ? inbox.telegramName+' stays linked until someone opens the new link. Then only that Telegram account can add posts.' : 'Relay creates a one-time link that replaces any earlier one.'}</p>
      {!inbox?.connected && <p role="alert" className="error">The Telegram inbox was disconnected. Close this dialog and review the current settings.</p>}
      <Footer label="Create link" disabled={!inbox?.connected}/>
    </form>
  </Dialog>
}

function KeyDialog() {
  const { change, data, busy, close } = usePortal()
  const [key,setKey] = useState(null)
  const [status,setStatus] = useState('')
  async function create() {
    const result = await change('/key','POST')
    if (result) setKey(result.key)
  }
  async function copy() {
    try {await navigator.clipboard.writeText(key);setStatus('Copied')}
    catch {setStatus('Select and copy the key below.')}
  }
  return <Dialog title="Personal extension key">
    {key ? <>
      <p>Copy this key now. You’ll only see it once. Paste it into Relay’s extension options with <b>{location.origin}</b>.</p>
      <input readOnly value={key} aria-label="Extension key" onFocus={e=>e.target.select()}/>
      <div className="row between"><button className="button" onClick={copy}>{status === 'Copied' ? <Check size={16}/> : <Copy size={16}/>}{status || 'Copy key'}</button><button className="button primary" onClick={close}>Done</button></div>
    </> : <>
      <p>{data.hasKey ? 'Your current key will stop working as soon as the new one is created. ' : ''}This key lets Chrome add posts, pair recent captures, check which of your posts are in the pipeline and remove your pending posts. New captures use your personal default destinations. Without a selection they stay on hold.</p>
      <button className="button primary" disabled={busy} onClick={create}>{data.hasKey ? 'Replace key' : 'Generate key'}</button>
    </>}
  </Dialog>
}

export function Credentials({ login=false }) {
  return <>
    <label>Username<input name="username" autoComplete="username" required maxLength="32" placeholder={login ? 'Your username':'e.g. harper'}/></label>
    <label>Password<input name="password" type="password" required minLength="10" autoComplete={login?'current-password':'new-password'} placeholder={login ? 'Your password':'At least 10 characters'}/></label>
  </>
}

function ReviewRemoval({post,review,lastCopy}) {
  const {data,submit}=usePortal()
  const destination=lastCopy && data.bots.find(b=>b.id===selected(post)[0])
  const partial=post.deliveries.some(d=>d.status==='sent')
  const changed=!post.canManage || JSON.stringify(review)!==JSON.stringify(scheduleSnapshot(post,data)) ||
    (lastCopy && (!destination || !partial || selected(post).length!==1))
  function confirm(event) {
    event.preventDefault()
    if (changed) return
    if (lastCopy) submit('/posts/'+post.id,'PATCH',{targets:[],review},'Unsent copy removed. Post moved to History.')
    else submit('/posts/'+post.id,'DELETE',{review},'Post removed')
  }
  return <Dialog title={lastCopy ? 'Remove the last unsent copy?' : 'Remove post?'}>
    <form onSubmit={confirm}>
      {changed ? <p className="error" role="alert">The post or its destinations changed. Close this window to review the post again.</p>
        : lastCopy ? <p>This stops delivery to <b>{brand(destination.platform)} · {destinationLabel(destination,data.bots)}</b>.
          The post moves to History. Messages already sent stay in place and still count toward daily limits.</p>
        : <p>{partial ? 'This cancels the remaining copies and removes the post and its receipts from Relay. Messages already sent stay online and still count toward daily limits.'
          : post.pairPosition ? 'Relay will remove only this post. The other post in the pair stays scheduled.'
          : 'This removes the post from Relay. The original content stays online.'}</p>}
      <Footer label={lastCopy ? 'Remove and archive' : 'Remove'} disabled={changed} danger/>
    </form>
  </Dialog>
}

export function Modals() {
  const { modal, submit, data } = usePortal()
  if (!modal) return null
  if (data.offline && (['key','editAccount','invite','reset','inbox','inboxLink','password'].includes(modal.type) ||
    (modal.type==='bot' && !modal.accountId) || (modal.type==='user' && !modal.member))) return null
  switch (modal.type) {
    case 'key': return <KeyDialog/>
    case 'add': return <Add/>
    case 'mainDestination': return data.user.admin && <MainDestinationDialog/>
    case 'channelLimits': return data.user.admin && <ChannelLimitsDialog botId={modal.botId}/>
    case 'channelReview': return data.user.admin && <ChannelReviewDialog botId={modal.botId}/>
    case 'defaults': return <DefaultDestinationsDialog/>
    case 'confirmLastHighlight': return <ConfirmLastHighlight post={modal.post} payload={modal.payload}/>
    case 'reviewRemoval': return <ReviewRemoval post={modal.post} review={modal.review} lastCopy={modal.lastCopy}/>
    case 'bot': return data.user.admin && <Bot accountId={modal.accountId} initialTarget={modal.initialTarget}/>
    case 'discover': return data.user.admin && !data.demo && <DiscoverDestinations key={modal.id} id={modal.id} added={modal.added}/>
    case 'editAccount': return data.user.admin && <EditAccount account={modal.account}/>
    case 'editDestination': return data.user.admin && <Dialog title="Edit destination">
      <BotForm platform={modal.destination.platform} account={modal.destination} editing={modal.destination}/>
    </Dialog>
    case 'schedule': return <Schedule post={modal.post}/>
    case 'pairPosts': return <PairPostsDialog post={modal.post}/>
    case 'sendNow': return <SendNowDialog post={modal.post} receipt={modal.receipt}/>
    case 'preview': return <Dialog title="Post preview"><Details post={modal.post}/></Dialog>
    case 'user': return data.user.admin && !modal.member?.admin && <MemberAccess member={modal.member}/>
    case 'invite': return data.user.admin && <MemberAccess invite/>
    case 'reset': return data.user.admin && <ResetPassword member={modal.member}/>
    case 'inbox': return data.user.admin && !data.demo && <ConnectInbox/>
    case 'inboxLink': return data.user.admin && !data.demo && <InboxLink/>
    case 'password': return !data.demo && <ChangePassword/>
    case 'buffer': return data.user.admin && <ScheduleSettings spread={modal.spread}/>
    case 'help': return <Dialog title="On hold"><p>Drag a post here to remove its schedule. Turning off its last destination also puts it on hold.</p><p>It stays here until you choose Schedule or drag it back to Scheduled. Changing its destinations alone won’t release it.</p></Dialog>
    case 'demo': return <Dialog title="Local demo"><p>This workspace includes sample posts. Deliveries are simulated and everything resets when you restart the server.</p><p>Start the server with <code>npm start</code> for a persistent portal with real bot connections.</p></Dialog>
    case 'confirm': return <Dialog title={modal.title}><form onSubmit={e=>{e.preventDefault();submit(modal.path,'DELETE',{},'Changes saved')}}><p>{modal.message}</p><Footer label={modal.label} danger/></form></Dialog>
  }
}
