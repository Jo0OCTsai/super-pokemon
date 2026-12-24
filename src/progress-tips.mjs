// One bounded lookup for the same latest event already considered by the
// desktop. No message/title, project, run, user or node name goes to the pet.
import { check } from './common.mjs'
import { trusted } from './environment-ledger.mjs'

export const intervals=[1,10,30,60]
export function reminderSettings(db) {
  const interval=db.get('progressInterval',10)
  return {progressTips:db.get('progressTips',true)===true,progressInterval:intervals.includes(interval)?interval:10}
}
const missionScene={
  mission_plan:['confirm','awaiting_review'],mission_final:['confirm','awaiting_acceptance'],
  mission_execute:['confirm','waiting_approval'],mission_result:['confirm','awaiting_artifact'],
  mission_handoff:['confirm','waiting_handoff'],mission_test:['testFailed','failed'],
}
function eventState(db,e) {
  if (e.job && ['proposal','success','error'].includes(e.kind)) {
    const j=db.one('SELECT id,status,origin,updated FROM jobs WHERE id=?',e.job)
    if (!j || ['session.turn','mission.step'].includes(j.origin)) return
    let scene
    if (e.kind==='success') {
      const edit=db.one(`SELECT 1 FROM execution_events WHERE run_id=(SELECT run_id FROM execution_runs
        WHERE job=? AND simulated=0 ORDER BY id DESC LIMIT 1) AND (type='file_changed' OR
        (type='tool_completed' AND status='completed' AND json_valid(metadata) AND json_extract(metadata,'$.action') IN ('edit','write'))) LIMIT 1`,e.job)
      if (!edit) return
      if (j.status==='succeeded' && !db.one('SELECT 1 FROM progress_confirmations WHERE job=?',e.job)) scene='verify'
    } else if (e.kind==='proposal' && j.status==='proposed') scene='confirm'
    else if (e.kind==='error') scene=j.status==='unverified'?'unverified':['failed','interrupted'].includes(j.status)?'blocked':null
    if (!scene || db.one(`SELECT 1 FROM jobs c JOIN job_routes r ON r.job=c.id WHERE c.parent=?
      AND json_valid(r.recommendation) AND json_extract(r.recommendation,'$.kind')='retry' LIMIT 1`,e.job)) return {}
    return {scene,item:'job:'+e.job}
  }
  if (e.source==='mission' && Object.hasOwn(missionScene,e.kind)) {
    const [scene,status]=missionScene[e.kind]
    const row=db.one(`SELECT m.id,m.status,c.status step FROM events e JOIN mission_events x
      ON x.seq=CAST(substr(e.key,38) AS INTEGER) AND e.key=x.mission||':'||x.seq
      JOIN missions m ON m.id=x.mission AND m.revision=x.revision
      LEFT JOIN workflow_steps c ON c.mission=m.id AND c.revision=m.revision AND c.step=x.step WHERE e.id=?`,e.id)
    if (!row || row.step!==status && row.status!==status || ['cancelled','archived','completed'].includes(row.status)) return {}
    return {scene,item:'mission:'+row.id}
  }
}
export function progressNotice(db,e,at=Date.now()) {
  if (!e || e.seen || db.demo) return
  const target=eventState(db,e)
  if (!target) return
  const settings=reminderSettings(db)
  const silent={id:e.id,show:false}
  if (!target.scene || !settings.progressTips || !db.get('taskTips',true) || db.get('hidden') || db.get('quiet',0)>at ||
    e.created<at-30000 || e.created>at+5000 ||
    db.one('SELECT 1 FROM progress_choices WHERE item=? AND updated>=? AND dismissed IS NOT NULL AND (until IS NULL OR until>?)',
      target.item,e.created,at)) return silent
  const last=db.get('progressLastNotice')
  const show=!last || last.id<e.id && at-last.at>=settings.progressInterval*60000
  const count=target.scene==='confirm' && e.job?db.one("SELECT count(*) n FROM jobs WHERE status='proposed' AND origin NOT IN ('session.turn','mission.step')").n:1
  return {id:e.id,scene:target.scene,count:Math.min(100,Math.max(1,count)),show}
}
// A receipt limits repeat display across restarts. It is neither an approval
// nor a mark-as-read and can only refer to a current, eligible local event.
export function recordNotice(db,id) {
  trusted()
  check(Number.isSafeInteger(id),'提醒编号无效')
  return db.tx(()=>{
    const e=db.one('SELECT id,job,kind,source,seen,created FROM events WHERE seen=0 ORDER BY id DESC LIMIT 1')
    if (e?.id!==id || !progressNotice(db,e)?.show) return false
    db.set('progressLastNotice',{id,at:Date.now()})
    return true
  })
}
