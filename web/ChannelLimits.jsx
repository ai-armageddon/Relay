import React, { useEffect, useRef, useState } from 'react'
import { ChevronRight, Gauge, Hash, MessageSquare, Star } from 'lucide-react'
import { BrandIcon, Dialog, Footer, brand, destinationLabel, usePortal } from './shared'
import { DestinationSearch, useDestinationSearch } from './DestinationSearch'
import './channel-limits.css'

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const zones = Intl.supportedValuesOf?.('timeZone') ?? []
const zoneLabel = name => name.replaceAll('_',' ')
const parse = value => value.trim() === '' ? null : Number(value)
const valid = limit => limit === null || (Number.isInteger(limit) && limit >= 1 && limit <= 1440)

// Confirmed copies sent today against the saved limit. Older servers send neither.
export function LimitUsage({bot, always=false}) {
  const {dailyLimit,sentToday} = bot
  if (dailyLimit == null) return always && sentToday != null ? <small className="limit-usage">{sentToday} sent today</small> : null
  return <small className={'limit-usage'+(sentToday >= dailyLimit ? ' full' : '')}>
    {sentToday == null ? 'Up to '+dailyLimit+' a day' : sentToday+' / '+dailyLimit+' today'}
  </small>
}

export function ChannelLimitsSetting() {
  const {data,show} = usePortal()
  const total = data.bots.length
  const limited = data.bots.filter(bot=>bot.dailyLimit != null).length
  return <div className="setting-item limits-setting">
    <Gauge size={18} aria-hidden="true"/>
    <div>
      <b>Daily limits</b>
      <small>{limited ? limited+' of '+total+(total === 1 ? ' destination has' : ' destinations have')+' a daily limit.'
        : total ? 'Set a daily maximum for each destination.' : 'Connect a destination to set its daily limit.'}</small>
    </div>
    <button className="button" disabled={!total} aria-haspopup="dialog" onClick={()=>show('channelLimits')}>
      Channel limits<ChevronRight size={15} aria-hidden="true"/>
    </button>
  </div>
}

const snapshot = data => ({
  mainBotId:data.mainBotId,
  timeZone:data.limitTimeZone ?? data.daily?.timeZone ?? localZone,
  dailyZone:data.daily?.timeZone ?? null,
  bots:data.bots.map(({id,revision,dailyLimit})=>({id,revision,limit:dailyLimit ?? null})),
})

// Group the display only. The form and the saved limits still use destination
// IDs, even when a single bot is connected to several different servers.
function limitGroups(bots) {
  const discord=new Map()
  const telegram={key:'telegram',platform:'telegram',title:'Telegram',bots:[]}
  for (const bot of bots) {
    if (bot.platform==='telegram') {
      telegram.bots.push(bot)
      continue
    }
    const key=bot.guildId ? 'guild-'+bot.guildId : 'unknown-'+(bot.accountId ?? 'legacy')
    if (!discord.has(key)) discord.set(key,{
      key,platform:'discord',guildId:bot.guildId,
      title:bot.guildName || (bot.guildId ? 'Server '+bot.guildId : 'Discord channels'),
      bots:[]
    })
    discord.get(key).bots.push(bot)
  }
  return [...discord.values(),telegram]
}

function LimitGroup({group,visible,children}) {
  const {data,change,busy}=usePortal()
  const [looking,setLooking]=useState(false)
  const [unnamed,setUnnamed]=useState(false)
  const discord=group.platform==='discord'
  const source=visible[0]
  const canIdentify=discord && !source.guildName && source.accountId && !data.demo
  async function identify() {
    if (busy || looking) return
    setLooking(true)
    const {id,revision,accountRevision}=source
    const result=await change('/bots/'+id+'/server','POST',{revision,accountRevision})
    setUnnamed(!!result && !result.guildName)
    setLooking(false)
  }
  const detail=discord ? group.guildId
    ? 'Discord server'+(source.guildName ? ' · '+group.guildId : '')
    : 'Server unknown'+(source.name ? ' · Bot '+source.name : '') : 'Chats and topics'
  return <div role="group" aria-label={group.title+' · '+detail} className={'limit-group '+group.platform}>
    <div className="limit-heading">
      <BrandIcon platform={group.platform} size={21}/>
      <div>
        <h3 title={group.title}>{group.title}</h3>
        <small>{detail}</small>
        {canIdentify && <button className="small-link" type="button" disabled={busy || looking}
          title={'Look up the server for #'+source.group+' and its other saved channels'} onClick={identify}>
          {looking ? 'Looking up server…' : 'Look up server on Discord'}
        </button>}
        {canIdentify && unnamed && <small role="status">Discord didn’t return a name. Showing the server ID.</small>}
      </div>
      <span className="limit-count" title={visible.length+(visible.length===1?' destination':' destinations')}>{visible.length}</span>
    </div>
    <ul>{children}</ul>
  </div>
}

function LimitRow({bot,siblings,value,edited,sameZone,fieldRef,onChange}) {
  const {data}=usePortal()
  const field = 'limit-'+bot.id
  const name = brand(bot.platform)+' · '+destinationLabel(bot,data.bots)
  const limit=parse(value)
  const remaining=limit!=null && valid(limit) && bot.sentToday!=null && sameZone
    ? Math.max(0,limit-bot.sentToday) : null
  return <li className={'limit-row '+bot.platform}>
    {bot.platform==='discord' ? <Hash size={16} aria-hidden="true"/> : <MessageSquare size={16} aria-hidden="true"/>}
    <div className="limit-info">
      <label htmlFor={field}>{destinationLabel(bot,siblings)}</label>
      <small id={field+'-details'}>{[bot.name,bot.target].filter(Boolean).join(' · ')}</small>
      {bot.id === data.mainBotId && <small id={field+'-main'} className="limit-main">
        <Star size={12} fill="currentColor" aria-hidden="true"/>Main destination · Highlights only
      </small>}
      <div id={field+'-usage'}>
        <LimitUsage bot={bot} always/>
        {edited && <small className="limit-change">{!valid(limit) ? 'Enter a whole number from 1 to 1,440.'
          : limit===null ? 'Daily limit will be removed.'
          : remaining===null ? 'New limit of '+limit+' per day.'
          : remaining===0 ? 'No more sends today with this limit.'
          : remaining+' more today with this limit.'}</small>}
      </div>
    </div>
    {/* Scrolling the list must never step a focused number. */}
    <input id={field} ref={fieldRef} type="number" min="1" max="1440" step="1" inputMode="numeric" autoComplete="off" placeholder="No limit"
      aria-label={'Daily limit for '+name+(bot.name ? ' · '+bot.name : '')}
      aria-describedby={[field+'-details',bot.id === data.mainBotId && field+'-main',field+'-usage','limits-help'].filter(Boolean).join(' ')}
      value={value} onWheel={e=>e.currentTarget.blur()}
      onChange={e=>onChange(e.target.value)}/>
  </li>
}

export function ChannelLimitsDialog({botId}) {
  const {data,busy,submit,clearError} = usePortal()
  // The board refreshes while this is open. Edits apply to what was first shown.
  const [initial] = useState(()=>snapshot(data))
  const [values,setValues] = useState(()=>Object.fromEntries(initial.bots.map(({id,limit})=>[id,String(limit ?? '')])))
  const [chosenZone,setZone] = useState(initial.timeZone)
  const [choices] = useState(()=>[...new Set([localZone,initial.timeZone,'UTC',...zones])])
  const search=useDestinationSearch(data.bots)
  const fieldRef = useRef(null)
  useEffect(()=>{
    const field=fieldRef.current
    if (!field) return
    field.focus({preventScroll:true})
    field.select()
    field.closest('li')?.scrollIntoView({block:'nearest'})
  },[botId])
  const latest = snapshot(data)
  const stale = latest.mainBotId !== initial.mainBotId || latest.timeZone !== initial.timeZone || latest.dailyZone !== initial.dailyZone ||
    latest.bots.length !== initial.bots.length || initial.bots.some(saved=>!latest.bots.some(bot=>
      bot.id === saved.id && bot.revision === saved.revision && bot.limit === saved.limit))
  const timeZone = initial.dailyZone ?? chosenZone
  const limits = initial.bots.map(({id,revision,limit})=>({id,revision,limit:parse(values[id]),previousLimit:limit}))
  const edited = new Set(limits.filter(row=>row.limit!==row.previousLimit).map(row=>row.id))
  const changed = timeZone !== initial.timeZone || edited.size>0
  function save(event) {
    event.preventDefault()
    if (busy || stale || !changed || !limits.every(({limit})=>valid(limit))) return
    submit('/settings/channel-limits','PATCH',{timeZone,previousTimeZone:initial.timeZone,limits},'Channel limits saved')
  }
  return <Dialog title="Channel limits">
    <form onSubmit={save} onChange={clearError} className="channel-limits">
      <p id="limits-help">Set 1 to 1,440 messages per channel per day. Leave blank for no limit.</p>
      <DestinationSearch search={search} disabled={busy || stale} label="Search connected destinations" placeholder="Search servers or channels">
        {edited.size>0 && 'Edited limits stay visible.'}
      </DestinationSearch>
      <div className="limit-list">
        <fieldset aria-label="Messages per day" disabled={busy || stale}>
          {limitGroups(data.bots).map(group=>{
            const visible=group.bots.filter(bot=>search.ids.has(bot.id) || edited.has(bot.id))
            if (!visible.length) return null
            return <LimitGroup key={group.key} group={group} visible={visible}>
              {visible.map(bot=><LimitRow key={bot.id} bot={bot} siblings={group.bots}
                value={values[bot.id] ?? ''} edited={edited.has(bot.id)} sameZone={timeZone===initial.timeZone}
                fieldRef={bot.id===botId ? fieldRef : null}
                onChange={value=>setValues(current=>({...current,[bot.id]:value}))}/>)}
            </LimitGroup>
          })}
        </fieldset>
      </div>
      <small>Extra copies wait for the next available day. Other channels can still receive the post. Linked pairs stay together. Deleted messages count.</small>
      {initial.dailyZone ? <p className="limit-zone">Days follow the automatic schedule’s time zone, <b>{zoneLabel(initial.dailyZone)}</b>.</p>
        : <label>Time zone
          <select value={chosenZone} disabled={busy || stale} onChange={e=>setZone(e.target.value)}>
            {choices.map(name=><option key={name} value={name}>{zoneLabel(name)}{name === localZone ? ' (local)' : ''}</option>)}
          </select>
          <small>{timeZone===initial.timeZone ? 'Sets when each day starts and ends for these limits.'
            : 'Today’s counts still use '+zoneLabel(initial.timeZone)+'. They will update when you save.'}</small>
        </label>}
      {stale && !busy && <p className="error" role="alert">The limits, time zone or a connection changed. Reopen this window to review the latest settings.</p>}
      <Footer label="Save limits" disabled={stale || !changed}/>
    </form>
  </Dialog>
}
