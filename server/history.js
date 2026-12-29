import { createHash } from 'node:crypto'
import { parseLinks } from './links.js'

const pageSize = 25
const fields = 'id,url,links,handle,authorName,text,imageUrl,avatarUrl,state,creator,scheduledAt,manual,completedAt,createdAt,highlighted'

function invalid(message) {
  throw Object.assign(new Error(message), {status:400})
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
      d.sentAt,d.sentAccountId,d.sentTarget,d.sentMessageId,d.deletedAt,b.accountId
      FROM deliveries d JOIN bots b ON b.id=d.botId WHERE d.postId=? ORDER BY b.rowid`)
    for (const post of rows) {
      const access = this.queue.access(scope,post,routes.all(post.id))
      if (!access) continue
      const {creator, ...view} = post
      const {visible,canManage} = access
      // A failure on another destination must not appear in this user's queue.
      if (!canManage && visible.every(d => d.status === 'sent')) {
        view.state = 'sent'
        view.completedAt ??= view.scheduledAt ?? view.createdAt
        view.scheduledAt = null
      }
      const deliveries = visible.map(row => {
        const {botId,status,error,platform,revision,group,deletedAt} = row
        const delivery = {botId,status,error,platform,revision,group}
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
    const latest = this.db.prepare(`SELECT max(postId),count(*) FROM deliveries WHERE botId=? AND historyAt=(
      SELECT max(historyAt) FROM deliveries WHERE botId=? AND historyAt IS NOT NULL)`)
    const head = scope.admin
      ? this.db.prepare(`SELECT max(id),count(*) FROM posts WHERE state='sent' AND completedAt=(
          SELECT max(completedAt) FROM posts WHERE state='sent')`).get()
      : [...scope.ids].map(id=>[id,latest.get(id,id)])
    const partial = active.filter(post=>post.state==='sent').map(p=>[p.id,p.completedAt,p.deliveries])
    // A deletion can change an older page. Only check visible destinations.
    const lastDelete = this.db.prepare(`SELECT max(deletedAt),count(*) FROM deliveries WHERE botId=? AND deletedAt=(
      SELECT max(deletedAt) FROM deliveries WHERE botId=? AND deletedAt IS NOT NULL)`)
    const deleted = scope.admin
      ? this.db.prepare(`SELECT max(deletedAt),count(*) FROM deliveries WHERE deletedAt=(
          SELECT max(deletedAt) FROM deliveries WHERE deletedAt IS NOT NULL)`).get()
      : [...scope.ids].map(id=>lastDelete.get(id,id))
    const historyVersion = createHash('sha256').update(JSON.stringify([head,partial,deleted])).digest('base64url')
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

  history(scope, {q='', before=null} = {}) {
    if (typeof q !== 'string' || q.length > 200 || q.includes('\0')) invalid('Search with up to 200 characters.')
    q = q.trim().replace(/^@(?=\w+$)/,'')
    const cursor = decode(before)
    if (!scope.admin && !scope.ids.size) return {posts:[],next:null}
    const args = []
    let source = 'posts p'
    let search = ''
    if (q && this.searchable && [...q].length >= 3) {
      // Start with matching trigrams so rare terms avoid an archive scan.
      // Quote as one literal substring, including spaces, operators and punctuation.
      source = 'post_search CROSS JOIN posts p ON p.rowid=post_search.rowid'
      search = ' AND post_search MATCH ?'
      args.push('"'+q.replaceAll('"','""')+'"')
    } else if (q) {
      search = ' AND ('+['authorName','handle','text','url','links'].map(field=>
        'instr(lower(p.'+field+'),lower(?))').join(' OR ')+')'
      args.push(q,q,q,q,q)
    }
    const seek = cursor ? ' AND (p.completedAt,p.id) < (?,?)' : ''
    const ids = new Set()
    const collect = rows => rows.forEach(row=>ids.add(row.id))
    if (scope.admin || q) {
      const access = scope.admin ? '' : ` AND EXISTS (SELECT 1 FROM deliveries d
        WHERE d.postId=p.id AND d.botId IN (SELECT value FROM json_each(?)))`
      const grants = scope.admin ? [] : [JSON.stringify([...scope.ids])]
      collect(this.db.prepare(`SELECT p.id FROM ${source} WHERE p.state='sent'${search}${access}${seek}
        ORDER BY p.completedAt DESC,p.id DESC LIMIT ?`).all(...args,...grants,...(cursor ?? []),pageSize+1))
    } else {
      const recent = this.db.prepare(`SELECT postId AS id FROM deliveries WHERE botId=? AND historyAt IS NOT NULL
        ${cursor ? 'AND (historyAt,postId) < (?,?)' : ''} ORDER BY historyAt DESC,postId DESC LIMIT ?`)
      for (const bot of scope.ids) collect(recent.all(bot,...(cursor ?? []),pageSize+1))
    }
    // A partially delivered post is history only if all of this member's routes
    // were sent. These candidates are confined to the small active index.
    if (!scope.admin) {
      const rows = this.db.prepare(`SELECT ${fields} FROM posts p WHERE p.state!='sent'
        AND EXISTS (SELECT 1 FROM deliveries d WHERE d.postId=p.id AND d.status='sent')
        ${cursor ? 'AND (COALESCE(completedAt,scheduledAt,createdAt),id) < (?,?)' : ''}
        ORDER BY COALESCE(completedAt,scheduledAt,createdAt) DESC,id DESC`).iterate(...(cursor ?? []))
      let matched = 0
      for (const p of this.visible(scope,rows)) {
        if (p.state!=='sent') continue
        if (q && ![p.authorName,p.handle,p.text,p.url,...(p.links ?? [])].some(v=>v?.toLowerCase().includes(q.toLowerCase()))) continue
        ids.add(p.id)
        if (++matched > pageSize) break
      }
    }
    const rows = this.db.prepare(`SELECT ${fields} FROM posts WHERE id IN (SELECT value FROM json_each(?))
      ORDER BY COALESCE(completedAt,scheduledAt,createdAt) DESC,id DESC LIMIT ?`).all(JSON.stringify([...ids]),pageSize+1)
    const posts = [...this.visible(scope,rows.slice(0,pageSize))]
    const last = posts.at(-1)
    const next = rows.length > pageSize ? Buffer.from(JSON.stringify([last.completedAt,last.id])).toString('base64url') : null
    return {posts,next}
  }
}
