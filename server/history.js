import { createHash } from 'node:crypto'

const pageSize = 25
const fields = 'id,url,handle,authorName,text,imageUrl,avatarUrl,state,creator,scheduledAt,manual,completedAt,createdAt'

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
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='post_search'").get()) {
    // The external-content index contains trigrams, not another copy of each post.
    db.exec(`CREATE VIRTUAL TABLE post_search USING fts5(
        authorName,handle,text,url, content='posts', columnsize=0, tokenize='trigram'
      );
      INSERT INTO post_search(post_search) VALUES('rebuild');
      CREATE TRIGGER search_insert AFTER INSERT ON posts BEGIN
        INSERT INTO post_search(rowid,authorName,handle,text,url)
          VALUES(new.rowid,new.authorName,new.handle,new.text,new.url);
      END;
      CREATE TRIGGER search_update AFTER UPDATE OF authorName,handle,text,url ON posts BEGIN
        INSERT INTO post_search(post_search,rowid,authorName,handle,text,url)
          VALUES('delete',old.rowid,old.authorName,old.handle,old.text,old.url);
        INSERT INTO post_search(rowid,authorName,handle,text,url)
          VALUES(new.rowid,new.authorName,new.handle,new.text,new.url);
      END;
      CREATE TRIGGER search_delete AFTER DELETE ON posts BEGIN
        INSERT INTO post_search(post_search,rowid,authorName,handle,text,url)
          VALUES('delete',old.rowid,old.authorName,old.handle,old.text,old.url);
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
    if (!db.prepare("PRAGMA table_info(deliveries)").all().some(c=>c.name==='historyAt')) {
      db.exec(`ALTER TABLE deliveries ADD COLUMN historyAt INTEGER;
        UPDATE deliveries SET historyAt=(SELECT completedAt FROM posts WHERE id=postId AND state='sent');`)
    }
    db.exec(`CREATE INDEX IF NOT EXISTS active_posts ON posts(url,id) WHERE state!='sent';
      CREATE INDEX IF NOT EXISTS pending_routes ON deliveries(postId,botId) WHERE status IN ('pending','failed');
      CREATE INDEX IF NOT EXISTS sent_posts ON posts(state,completedAt,id) WHERE state='sent';
      CREATE INDEX IF NOT EXISTS sent_routes ON deliveries(botId,historyAt,postId) WHERE historyAt IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS history_time AFTER UPDATE OF state,completedAt ON posts
      WHEN new.state='sent' OR old.state='sent' BEGIN
        UPDATE deliveries SET historyAt=CASE WHEN new.state='sent' THEN new.completedAt END
          WHERE postId=new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS history_insert AFTER INSERT ON deliveries WHEN new.status='sent' BEGIN
        UPDATE deliveries SET historyAt=(SELECT completedAt FROM posts WHERE id=new.postId AND state='sent')
          WHERE postId=new.postId AND botId=new.botId;
      END;`)
  }

  *visible(scope, rows) {
    const routes = this.db.prepare(`SELECT d.botId,d.status,d.error,b.platform,b.revision,COALESCE(d.sentLabel,b."group") AS "group"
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
      yield {...view, manual:!!view.manual, deliveries:visible, canManage}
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
    const historyVersion = createHash('sha256').update(JSON.stringify([head,partial])).digest('base64url')
    return {posts:historyOnly ? [] : active.filter(post=>post.state!=='sent'),historyVersion}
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
      search = ' AND ('+['authorName','handle','text','url'].map(field=>
        'instr(lower(p.'+field+'),lower(?))').join(' OR ')+')'
      args.push(q,q,q,q)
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
        if (q && ![p.authorName,p.handle,p.text,p.url].some(v=>v?.toLowerCase().includes(q.toLowerCase()))) continue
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
