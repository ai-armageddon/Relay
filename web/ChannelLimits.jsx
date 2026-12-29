import React, { useEffect, useRef, useState } from 'react'
import { ChevronRight, Gauge, Star } from 'lucide-react'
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
      <p id="limits-help">Set a daily maximum for each channel. Enter 1 to 1,440 or leave blank for no limit. The main channel gets only the posts you star.</p>
      <fieldset disabled={busy || stale}>
        <legend>Messages per day</legend>
        <DestinationSearch search={search} label="Search connected destinations">
          {edited.size>0 && 'Edited limits stay visible.'}
        </DestinationSearch>
        <ul className="limit-list">
          {data.bots.filter(bot=>search.ids.has(bot.id) || edited.has(bot.id)).map(bot=>{
            const field = 'limit-'+bot.id
            const name = brand(bot.platform)+' · '+destinationLabel(bot,data.bots)
            const limit=parse(values[bot.id] ?? '')
            const remaining=limit!=null && valid(limit) && bot.sentToday!=null && timeZone===initial.timeZone
              ? Math.max(0,limit-bot.sentToday) : null
            return <li key={bot.id} className={'limit-row '+bot.platform}>
              <BrandIcon platform={bot.platform} size={18}/>
              <div className="limit-info">
                <label htmlFor={field}>{name}</label>
                <small id={field+'-details'}>{[bot.name,bot.target].filter(Boolean).join(' · ')}</small>
                {bot.id === data.mainBotId && <small id={field+'-main'} className="limit-main">
                  <Star size={12} fill="currentColor" aria-hidden="true"/>Main destination · Highlights only
                </small>}
                <div id={field+'-usage'}>
                  <LimitUsage bot={bot} always/>
                  {edited.has(bot.id) && <small className="limit-change">{!valid(limit) ? 'Enter a whole number from 1 to 1,440.'
                    : limit===null ? 'Daily limit will be removed.'
                    : remaining===null ? 'New limit of '+limit+' per day.'
                    : remaining===0 ? 'No more sends today with this limit.'
                    : remaining+' more today with this limit.'}</small>}
                </div>
              </div>
              {/* Scrolling the list must never step a focused number. */}
              <input id={field} ref={bot.id===botId ? fieldRef : null} type="number" min="1" max="1440" step="1" inputMode="numeric" autoComplete="off" placeholder="No limit"
                aria-label={'Daily limit for '+name+(bot.name ? ' · '+bot.name : '')}
                aria-describedby={[field+'-details',bot.id === data.mainBotId && field+'-main',field+'-usage','limits-help'].filter(Boolean).join(' ')}
                value={values[bot.id] ?? ''} onWheel={e=>e.currentTarget.blur()}
                onChange={e=>{const {value} = e.target;setValues(current=>({...current,[bot.id]:value}))}}/>
            </li>
          })}
        </ul>
        <small>When a channel fills up, its remaining copies move to the next available day. Other channels can still receive the post. A linked pair stays together. Deleted messages still count.</small>
      </fieldset>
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
