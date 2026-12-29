import {fail} from './destinations.js'

// A missing preference means all eligible destinations, as on older installs.
// An explicit empty selection keeps captures on hold even if access expands.
export class CaptureDefaults {
  constructor(queue) {
    this.queue = queue
    this.db = queue.db
    this.db.exec(`CREATE TABLE IF NOT EXISTS capture_preferences (
        userId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS capture_routes (
        userId TEXT REFERENCES capture_preferences(userId) ON DELETE CASCADE,
        botId TEXT REFERENCES bots(id) ON DELETE CASCADE,
        PRIMARY KEY(userId,botId)
      );
      CREATE INDEX IF NOT EXISTS capture_route_destination ON capture_routes(botId)`)
  }

  selected(scope,mainBotId) {
    if (!this.db.prepare('SELECT 1 FROM capture_preferences WHERE userId=?').get(scope.id)) return null
    return this.db.prepare('SELECT botId FROM capture_routes WHERE userId=? ORDER BY rowid').all(scope.id)
      .map(r=>r.botId).filter(id=>id!==mainBotId && scope.ids.has(id))
  }

  view(scope,bots,mainBotId) {
    const eligible=bots.filter(b=>scope.ids.has(b.id) && b.id!==mainBotId)
    return {captureDefaults:this.selected(scope,mainBotId),
      defaultRevisions:Object.fromEntries(eligible.map(b=>[b.id,b.revision]))}
  }

  forCapture(scope,main,highlighted) {
    const selected=this.selected(scope,main?.id)
    const eligible=selected===null ? scope.ids : new Set(selected)
    return [...scope.ids].filter(id=>id===main?.id ? highlighted : eligible.has(id))
  }

  forget(botId) {
    this.db.prepare('DELETE FROM capture_routes WHERE botId=?').run(botId)
  }

  prune(userId) {
    this.db.prepare(`DELETE FROM capture_routes WHERE userId=? AND NOT EXISTS (
      SELECT 1 FROM member_destinations m WHERE m.memberId=capture_routes.userId AND m.botId=capture_routes.botId)`).run(userId)
  }

  save(input,userId,record) {
    const {targets,previous,revisions} = input
    if (Object.keys(input).length!==3 || !revisions || typeof revisions!=='object' || Array.isArray(revisions) ||
        ![targets,previous].every(ids=>ids===null || (Array.isArray(ids) && new Set(ids).size===ids.length &&
          ids.every(id=>typeof id==='string')))) fail(400,'Choose valid default destinations.')
    this.queue.atomic(()=>{
      const scope=this.queue.scope(userId)
      const {captureDefaults,defaultRevisions}=this.view(scope,this.queue.bots(),this.queue.mainDestination()?.id)
      const ids=Object.keys(defaultRevisions)
      if (targets?.some(id=>!Object.hasOwn(defaultRevisions,id))) fail(403,'Choose only available regular destinations.')
      if (JSON.stringify(previous)!==JSON.stringify(captureDefaults) || Object.keys(revisions).length!==ids.length ||
          ids.some(id=>!Object.hasOwn(revisions,id) || revisions[id]!==defaultRevisions[id])) {
        fail(409,'Your defaults or destination access changed. Reopen the window and review them again.')
      }
      this.db.prepare('DELETE FROM capture_preferences WHERE userId=?').run(userId)
      if (targets!==null) {
        this.db.prepare('INSERT INTO capture_preferences(userId) VALUES(?)').run(userId)
        const add=this.db.prepare('INSERT INTO capture_routes(userId,botId) VALUES(?,?)')
        for (const id of targets) add.run(userId,id)
      }
      record('capture.defaults-updated',{mode:targets===null?'All eligible':targets.length?'Custom':'On hold'})
    })
  }
}
