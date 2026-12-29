import { createHash } from 'node:crypto'
import { parseLinks, xStatus } from './links.js'

const pageSize = 25
// Pasted links often use a mobile or alternate hostname and tracking data.
// A full status link searches for that exact ID, not a longer ID with the same prefix.
const pastedStatus = /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter|fxtwitter)\.com\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})(?=$|[/?#])/i
const statusMatches = (url,links,id) => xStatus(url)===id || links.some(link=>xStatus(link)===id)
const fields = 'id,url,links,handle,authorName,text,imageUrl,avatarUrl,state,creator,scheduledAt,manual,completedAt,createdAt,highlighted'

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), {status})
}

function decode(before) {
  if (before === null) return null
  if (typeof before === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(before)) {
    let cursor
    try { cursor = JSON.parse(Buffer.from(before,'base64url')) } catch {}
    if (Array.isArray(cursor) && cursor.length === 2 && Number.isSafeInteger(cursor[0]) &&
        typeof cursor[1] === 'string' && /^[\w-]{1,128}$/.test(cursor[1])) return cursor
  }
  invalid('Invalid history cursor.')
}

function searchIndex(db) {
  // Stock Node includes FTS5. On builds without it, keep literal search available.
  if (!db.prepare("SELECT 1 FROM pragma_module_list WHERE name='fts5'").get()) return false
  const columns = db.prepare('PRAGMA table_info(post_search)').all()
  if (columns.length && !columns.some(c=>c.name==='links')) {
    // Rebuild only the derived index when upgrading an existing archive.
    db.exec(`DROP TRIGGER IF EXISTS search_insert; DROP TRIGGER IF EXISTS search_update;
      DROP TRIGGER IF EXISTS search_delete; DROP TABLE post_search;`)
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='post_search'").get()) {
    // The external-content index contains trigrams, not another copy of each post.
    db.exec(`CREATE VIRTUAL TABLE post_search USING fts5(
        authorName,handle,text,url,links, content='posts', columnsize=0, tokenize='trigram'
      );
      INSERT INTO post_search(post_search) VALUES('rebuild');
      CREATE TRIGGER search_insert AFTER INSERT ON posts BEGIN
        INSERT INTO post_search(rowid,authorName,handle,text,url,links)
          VALUES(new.rowid,new.authorName,new.handle,new.text,new.url,new.links);
      END;
      CREATE TRIGGER search_update AFTER UPDATE OF authorName,handle,text,url,links ON posts BEGIN
        INSERT INTO post_search(post_search,rowid,authorName,handle,text,url,links)
          VALUES('delete',old.rowid,old.authorName,old.handle,old.text,old.url,old.links);
        INSERT INTO post_search(rowid,authorName,handle,text,url,links)
          VALUES(new.rowid,new.authorName,new.handle,new.text,new.url,new.links);
      END;
      CREATE TRIGGER search_delete AFTER DELETE ON posts BEGIN
        INSERT INTO post_search(post_search,rowid,authorName,handle,text,url,links)
          VALUES('delete',old.rowid,old.authorName,old.handle,old.text,old.url,old.links);
      END;`)
  }
  return true
}

export class PostReader {
  constructor(queue) {
    this.queue = queue
    const db = this.db = queue.db
    this.searchable = searchIndex(db)
    if (!db.prepare("SELECT 1 FROM pragma_function_list WHERE name='relay_status_matches'").get()) {
      db.function('relay_status_matches',{deterministic:true},(url,links,id)=>
        +statusMatches(url,links ? links.split('\n') : [],id))
    }
    // Keep a seekable feed per destination. A member with a sparse grant should
    // never have to read through the entire owner's archive to find one page.
    const needsTime = !db.prepare("PRAGMA table_info(deliveries)").all().some(c=>c.name==='historyAt')
    if (needsTime) {
      db.exec(`ALTER TABLE deliveries ADD COLUMN historyAt INTEGER;
        UPDATE deliveries SET historyAt=(SELECT completedAt FROM posts WHERE id=postId AND state='sent');`)
    }
    // Older sends have no provider ID. Never reconstruct it from a URL or use
    // the current route as a substitute for the original chat.
    if (!db.prepare("PRAGMA table_info(deliveries)").all().some(c=>c.name==='sentMessageId')) {
      db.exec(`ALTER TABLE deliveries ADD COLUMN sentMessageId TEXT;
        ALTER TABLE deliveries ADD COLUMN sentAccountId TEXT;
        ALTER TABLE deliveries ADD COLUMN sentTarget TEXT;
        ALTER TABLE deliveries ADD COLUMN sentAt INTEGER;
        ALTER TABLE deliveries ADD COLUMN deletedAt INTEGER;`)
    }
    // The old feed copied the whole post's completion time into each route.
    // Preserve each actual send time instead, including copies already delivered
    // while another route rolls over. Keep legacy dates when no receipt exists.
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (needsTime || version<2) {
      db.exec(`DROP TRIGGER IF EXISTS history_time;
        UPDATE deliveries SET historyAt=sentAt
        WHERE status='sent' AND sentAt IS NOT NULL AND historyAt IS NOT sentAt;
        UPDATE deliveries SET historyAt=(SELECT completedAt FROM posts WHERE id=postId)
        WHERE status='sent' AND historyAt IS NULL AND sentAt IS NULL;`)
      // Keep the original attempt date for old partial sends, before grant
      // cleanup can close them. This supplies no new provider receipt or ID.
      if (version<2) db.exec('PRAGMA user_version=2')
    }
    db.exec(`CREATE INDEX IF NOT EXISTS active_posts ON posts(url,id) WHERE state!='sent';
      CREATE INDEX IF NOT EXISTS pending_routes ON deliveries(postId,botId) WHERE status IN ('pending','failed');
      CREATE INDEX IF NOT EXISTS sent_posts ON posts(state,completedAt,id) WHERE state='sent';
      CREATE INDEX IF NOT EXISTS sent_routes ON deliveries(botId,historyAt,postId) WHERE historyAt IS NOT NULL;
      CREATE INDEX IF NOT EXISTS deleted_messages ON deliveries(deletedAt) WHERE deletedAt IS NOT NULL;
      CREATE INDEX IF NOT EXISTS deleted_routes ON deliveries(botId,deletedAt) WHERE deletedAt IS NOT NULL;
      -- Older split posts can leave a member's archive without changing
      -- its latest delivery. Keep a counter per route, never the post text.
      CREATE TABLE IF NOT EXISTS history_removals(botId TEXT PRIMARY KEY, revision INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS removed_receipt AFTER DELETE ON deliveries
      WHEN old.status='sent' BEGIN
        INSERT INTO history_removals(botId,revision) VALUES(old.botId,1)
          ON CONFLICT(botId) DO UPDATE SET revision=revision+1;
      END;
      CREATE TRIGGER IF NOT EXISTS history_time AFTER UPDATE OF state,completedAt ON posts
      WHEN new.state='sent' OR old.state='sent' BEGIN
        UPDATE deliveries SET historyAt=CASE WHEN new.state='sent' THEN coalesce(historyAt,new.completedAt) END
          WHERE postId=new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS history_insert AFTER INSERT ON deliveries WHEN new.status='sent' BEGIN
        UPDATE deliveries SET historyAt=(SELECT completedAt FROM posts WHERE id=new.postId AND state='sent')
          WHERE postId=new.postId AND botId=new.botId;
      END;`)
  }

  *visible(scope, rows) {
    const routes = this.db.prepare(`SELECT d.botId,d.status,d.error,b.platform,b.revision,COALESCE(d.sentLabel,b."group") AS "group",
      d.sentAt,d.historyAt,d.sentAccountId,d.sentTarget,d.sentMessageId,d.deletedAt,b.accountId
      FROM deliveries d JOIN bots b ON b.id=d.botId WHERE d.postId=? ORDER BY b.rowid`)
    for (const post of rows) {
      const access = this.queue.access(scope,post,routes.all(post.id))
      if (!access) continue
      const {creator, ...view} = post
      const {visible,canManage} = access
      // A failure on another destination must not appear in this user's queue.
      if (!canManage && visible.every(d => d.status === 'sent')) {
        view.state = 'sent'
        const times = visible.map(d=>d.sentAt ?? d.historyAt).filter(Number.isFinite)
        view.completedAt = times.length ? Math.max(...times) : view.completedAt ?? view.createdAt
        view.manual = 0
        view.scheduledAt = null
      }
      const deliveries = visible.map(row => {
        const {botId,status,error,platform,revision,group,deletedAt} = row
        const delivery = {botId,status,error,platform,revision,group}
        if (status==='sent' && row.sentAt!=null) delivery.sentAt=row.sentAt
        if (deletedAt != null) delivery.deletedAt = deletedAt
        else if (scope.admin && view.state === 'sent' && status === 'sent') {
          delivery.deletion = {blocked:this.queue.deletionBlock(row),target:row.sentTarget,sentAt:row.sentAt}
        }
        return delivery
      })
      yield {...parseLinks(view), manual:!!view.manual, highlighted:!!view.highlighted, deliveries, canManage}
    }
  }

  board(scope, historyOnly = false) {
    // While browsing History only split receipts can affect a member's view.
    // No queued text, images or timeline are needed on those refreshes.
    const columns = historyOnly ? 'id,creator,state,scheduledAt,completedAt,createdAt' : fields
    const split = historyOnly ? "AND EXISTS (SELECT 1 FROM deliveries WHERE postId=p.id AND status='sent')" : ''
    const rows = historyOnly && scope.admin ? [] : this.db.prepare(`SELECT ${columns} FROM posts p
      WHERE state!='sent' ${split} ORDER BY scheduledAt IS NULL, scheduledAt, completedAt DESC, rowid DESC`).iterate()
    const active = [...this.visible(scope,rows)]
    // The archive is append-only. Read its head from the index, including ties,
    // and track split deliveries that moved in or out of this member's history.
    const latest = this.db.prepare(`SELECT max(postId),count(*),
      (SELECT revision FROM history_removals WHERE botId=?) AS removals
      FROM deliveries WHERE botId=? AND historyAt=(
      SELECT max(historyAt) FROM deliveries WHERE botId=? AND historyAt IS NOT NULL)`)
    const head = scope.admin
      ? this.db.prepare(`SELECT max(id),count(*) FROM posts WHERE state='sent' AND completedAt=(
          SELECT max(completedAt) FROM posts WHERE state='sent')`).get()
      : [...scope.ids].map(id=>[id,latest.get(id,id,id)])
    // Confirmed copies are already indexed. Only legacy split records need
    // a separate marker. A private rollover must not change this fingerprint.
    const missingTime = this.db.prepare('SELECT 1 FROM deliveries WHERE postId=? AND botId=? AND historyAt IS NULL')
    const partial = active.filter(post=>post.state==='sent' &&
      post.deliveries.some(d=>d.sentAt==null && missingTime.get(post.id,d.botId)))
      .map(p=>[p.id,p.completedAt,p.deliveries]).sort(([a],[b])=>a<b?-1:a>b?1:0)
    // A receipt can already be indexed while a second visible copy is
    // pending. Canceling that copy moves the post into History without
    // adding another receipt. Ignore the order and timing of hidden work.
    const unfinished=scope.admin ? [] : active.filter(p=>p.state!=='sent' &&
      p.deliveries.some(d=>d.status==='sent')).map(p=>p.id).sort()
    // A deletion can change an older page. Only check visible destinations.
    const lastDelete = this.db.prepare(`SELECT max(deletedAt),count(*) FROM deliveries WHERE botId=? AND deletedAt=(
      SELECT max(deletedAt) FROM deliveries WHERE botId=? AND deletedAt IS NOT NULL)`)
    const deleted = scope.admin
      ? this.db.prepare(`SELECT max(deletedAt),count(*) FROM deliveries WHERE deletedAt=(
          SELECT max(deletedAt) FROM deliveries WHERE deletedAt IS NOT NULL)`).get()
      : [...scope.ids].map(id=>lastDelete.get(id,id))
    const historyVersion = createHash('sha256').update(JSON.stringify([head,partial,unfinished,deleted])).digest('base64url')
    if (historyOnly) return {posts:[],historyVersion}
    // Insert both cards at the first post's slot, even if another row has
    // the same time. Never disclose the existence of a hidden counterpart.
    const posts = active.filter(post=>post.state!=='sent')
    const visible = new Map(posts.map(p=>[p.id,p]))
    // A post moved with Next day stays on or after this local date.
    for (const {postId,notBefore} of this.db.prepare(`SELECT d.postId,d.notBefore FROM post_days d
      JOIN posts p ON p.id=d.postId WHERE p.state='queued'`).iterate()) {
      if (visible.has(postId)) visible.get(postId).dayChoice = notBefore
    }
    const followers = new Map()
    for (const {firstId,secondId} of this.db.prepare('SELECT * FROM post_pairs').iterate()) {
      const first = visible.get(firstId), second = visible.get(secondId)
      if (!first || !second) continue
      first.pairPosition = 1
      second.pairPosition = 2
      followers.set(firstId,second)
    }
    const ordered = followers.size ? posts.filter(p=>p.pairPosition!==2)
      .flatMap(p=>p.pairPosition===1 ? [p,followers.get(p.id)] : [p]) : posts
    return {posts:ordered,historyVersion}
  }

  history(scope, {q='', before=null, botId=null, highlightedOnly=false} = {}) {
    if (typeof q !== 'string' || q.length > 200 || q.includes('\0')) invalid('Search with up to 200 characters.')
    q = q.trim().replace(/^@(?=\w+$)/,'')
    if (typeof highlightedOnly !== 'boolean') invalid('Choose whether to show only highlights.')
    if (botId !== null && typeof botId !== 'string') invalid('Choose one destination.')
    const cursor = decode(before)
    // Unknown and forbidden destinations must be indistinguishable.
    if (botId !== null && !scope.ids.has(botId)) invalid('Select only destinations available to this login.',403)
    if (!scope.admin && !scope.ids.size) return {posts:[],next:null}
    const statusId = q.match(pastedStatus)?.[1]
    const needle = statusId ? '/status/'+statusId : q
    const args = []
    let source = 'posts p'
    let search = ''
    if (needle && this.searchable && [...needle].length >= 3) {
      // Start with matching trigrams so rare terms avoid an archive scan.
      // Quote as one literal substring, including spaces, operators and punctuation.
      source = 'post_search CROSS JOIN posts p ON p.rowid=post_search.rowid'
      search = ' AND post_search MATCH ?'
      args.push('"'+needle.replaceAll('"','""')+'"')
    } else if (q) {
      search = ' AND ('+['authorName','handle','text','url','links'].map(field=>
        'instr(lower(p.'+field+'),lower(?))').join(' OR ')+')'
      args.push(needle,needle,needle,needle,needle)
    }
    if (statusId) {
      search += ' AND relay_status_matches(p.url,p.links,?)'
      args.push(statusId)
    }
    const highlight = highlightedOnly ? ' AND p.highlighted=1' : ''
    const dates = new Map()
    const collect = rows => rows.forEach(({id,at})=>dates.set(id,at))
    const selected = botId===null ? [...scope.ids] : [botId]
    const slice = cursor ?? []
    if (scope.admin && botId===null) {
      // The owner's whole archive keeps the post completion order.
      const seek = cursor ? ' AND (p.completedAt,p.id) < (?,?)' : ''
      collect(this.db.prepare(`SELECT p.id,p.completedAt AS at FROM ${source}
        WHERE p.state='sent'${search}${highlight}${seek}
        ORDER BY p.completedAt DESC,p.id DESC LIMIT ?`).all(...args,...slice,pageSize+1))
    } else if (q) {
      // Seek *after* grouping. An older copy must not bring a post that
      // was on the previous page back across the cursor.
      const seek = cursor ? ' HAVING (max(d.historyAt),p.id) < (?,?)' : ''
      collect(this.db.prepare(`SELECT p.id,max(d.historyAt) AS at FROM ${source}
        JOIN deliveries d ON d.postId=p.id AND d.status='sent'
        WHERE p.state='sent'${search}${highlight} AND d.historyAt IS NOT NULL
          AND d.botId IN (SELECT value FROM json_each(?))
        GROUP BY p.id${seek} ORDER BY at DESC,p.id DESC LIMIT ?`)
        .all(...args,JSON.stringify(selected),...slice,pageSize+1))
    } else {
      // Keep the per-route index seek for sparse grants. For each post only
      // its latest visible receipt contributes to the merged ordering.
      const all = selected.length>1
      const excludeOlder = all ? ` AND NOT EXISTS (SELECT 1 FROM deliveries newer
        WHERE newer.postId=d.postId AND newer.status='sent' AND newer.historyAt>d.historyAt
        AND newer.botId IN (SELECT value FROM json_each(?)))` : ''
      const recent = this.db.prepare(`SELECT d.postId AS id, d.historyAt AS at FROM deliveries d
        JOIN posts p ON p.id=d.postId AND p.state='sent'
        WHERE d.botId=? AND d.historyAt IS NOT NULL AND d.status='sent'${highlight}${excludeOlder}
        ${cursor ? 'AND (d.historyAt,d.postId) < (?,?)' : ''}
        ORDER BY d.historyAt DESC,d.postId DESC LIMIT ?`)
      const access = all ? [JSON.stringify(selected)] : []
      for (const bot of selected) collect(recent.all(bot,...access,...slice,pageSize+1))
    }
    if (!scope.admin) {
      // Split posts live only in the small active index. The viewer must
      // not see a hidden destination's scheduled time in results or cursors.
      const rows = this.db.prepare(`SELECT ${fields} FROM posts p WHERE p.state!='sent'${highlight}
        AND EXISTS (SELECT 1 FROM deliveries d WHERE d.postId=p.id AND d.status='sent'${botId===null?'':' AND d.botId=?'})`)
        .iterate(...(botId===null ? [] : [botId]))
      for (const post of this.visible(scope,rows)) {
        if (post.state!=='sent') continue
        const at = post.deliveries.find(d=>d.botId===botId)?.sentAt ?? post.completedAt
        if (cursor && (at>cursor[0] || (at===cursor[0] && post.id>=cursor[1]))) continue
        if (statusId && !statusMatches(post.url,post.links ?? [],statusId)) continue
        if (q && !statusId && ![post.authorName,post.handle,post.text,post.url,...(post.links ?? [])]
          .some(value=>value?.toLowerCase().includes(q.toLowerCase()))) continue
        dates.set(post.id,at)
      }
    }
    const ordered = [...dates.keys()].sort((a,b)=>dates.get(b)-dates.get(a) || (a<b ? 1 : a>b ? -1 : 0)).slice(0,pageSize)
    const rows = this.db.prepare(`SELECT ${fields} FROM posts WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ordered))
    const byId = new Map([...this.visible(scope,rows)].map(p=>[p.id,p]))
    const posts = ordered.filter(id=>byId.has(id)).map(id=>({...byId.get(id),completedAt:dates.get(id)}))
    const last = posts.at(-1)
    const next = dates.size>pageSize && last ? Buffer.from(JSON.stringify([last.completedAt,last.id])).toString('base64url') : null
    return {posts,next}
  }
}
