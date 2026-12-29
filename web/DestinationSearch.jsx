import React, { useState } from 'react'
import { Search } from 'lucide-react'
import { brand, destinationLabel, usePortal } from './shared'

// Only search labels and IDs already visible to this login. Nothing here
// contacts a provider, changes a selection or grants access.
export function useDestinationSearch(bots) {
  const [value,setValue]=useState('')
  const query=value.trim().toLowerCase().replace(/^#/,'')
  const matches=query ? bots.filter(bot=>[brand(bot.platform),destinationLabel(bot,bots),bot.name,bot.target,bot.threadId,bot.guildName,bot.guildId]
    .some(part=>part!=null && String(part).toLowerCase().includes(query))) : bots
  return {value,setValue,query,matches,ids:new Set(matches.map(bot=>bot.id)),total:bots.length}
}

export function DestinationSearch({search,label,placeholder,disabled,children}) {
  const {data}=usePortal()
  const {value,setValue,query,matches,total}=search
  if (total<5 && !value) return null
  return <div className="destination-search">
    <div>
      <Search size={16} aria-hidden="true"/>
      <input type="search" disabled={disabled} aria-label={label} placeholder={placeholder ?? (data.user.admin ? 'Search by channel, bot or ID' : 'Search channels')}
        value={value} onChange={event=>setValue(event.target.value)} autoComplete="off"
        onKeyDown={event=>{if (event.key==='Enter') event.preventDefault()}}/>
    </div>
    <small role="status">{query && matches.length+' of '+total+' match.'}{children && <> {children}</>}</small>
  </div>
}
