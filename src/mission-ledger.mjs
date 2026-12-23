import { check, line, now, redact } from './common.mjs'
import { stamp } from './environment-fs.mjs'
import { environmentRow, artifactRow } from './environment-ledger.mjs'
import { uuid } from './targets.mjs'

export const finishedStates=['completed','cancelled','archived']
export const activeSteps=['preparing','delivering','queued','running','verifying','unverified']
export const settledSteps=['succeeded','skipped','failed','blocked','cancelled']
export const attentionSteps=['waiting_approval','awaiting_decision','waiting_handoff','awaiting_artifact','blocked','failed','unverified']
export const terminal=s=>finishedStates.includes(s)
export const missionAccess=Symbol('mission')
export const missionJob=job=>job?.origin==='mission.step'

function parseRecord(data) {
  try { return JSON.parse(data) }
  catch { throw new Error('记录格式损坏，请检查本机数据库与备份') }
}
export function sealedReport(m) {
  const report=parseRecord(m.report)
  check(report && stamp(report)===m.report_seal && report.mission===m.id && report.revision===m.revision &&
    report.goal===m.goal && report.title===m.title,'交付报告与登记不一致，请核对本机数据库与备份')
  return report
}
export function missionRow(db,id) {
  const m=check(uuid(id) && db.one('SELECT * FROM missions WHERE id=?',id),'找不到超级任务')
  check(!!m.simulated===!!db.demo,'演示任务与实际数据不可混用')
  const spec=parseRecord(m.specification)
  check(spec?.goal===m.goal && spec?.title===m.title,'任务目标与登记不一致，请核对数据库与备份')
  return {...m,spec}
}
export function versionRow(db,m,revision=m.revision) {
  const row=check(db.one('SELECT * FROM workflow_revisions WHERE mission=? AND revision=?',m.id,revision),'找不到计划版本')
  const snapshot=parseRecord(row.snapshot)
  check(stamp([m.id,revision,snapshot])===row.seal,'计划版本核对失败，请检查数据库与备份')
  if (revision===m.revision) check(m.specification===JSON.stringify(snapshot.spec),'任务目标或授权范围与计划不符')
  return {...snapshot,seal:row.seal,revision,created:row.created}
}
export const stepRows=(db,m)=>db.many('SELECT * FROM workflow_steps WHERE mission=? AND revision=? ORDER BY position',m.id,m.revision)
export const stepRow=(db,m,id)=>check(db.one('SELECT * FROM workflow_steps WHERE mission=? AND revision=? AND step=?',m.id,m.revision,id),'找不到当前步骤')
export const attemptRow=(db,id)=>check(db.one('SELECT * FROM step_attempts WHERE id=?',id),'执行尝试不存在')
export function checkedData(row,field) {
  if (!row) return null
  const value=parseRecord(row[field])
  check(stamp(value)===row.seal,'记录摘要不一致，请检查 '+field)
  return value
}
export const verificationFor=(db,id)=>checkedData(db.one('SELECT * FROM verification_records WHERE attempt=?',id),'evidence')
export const reviewFor=(db,id)=>checkedData(db.one('SELECT * FROM review_records WHERE attempt=?',id),'review')
export const receiptFor=(db,id)=>checkedData(db.one('SELECT * FROM handoff_receipts WHERE handoff=?',id),'receipt')
export function logMission(db,m,kind,detail,step=null,notification='') {
  const t=now()
  const seq=db.run('INSERT INTO mission_events(mission,revision,step,kind,detail,created) VALUES(?,?,?,?,?,?)',
    m.id,m.revision,step,kind,line(redact(detail),500),t).lastInsertRowid
  db.run('UPDATE missions SET updated=? WHERE id=?',t,m.id)
  // Keep the full timeline above, but only one outstanding desktop reminder
  // per mission. The pet receives an allowlisted scene, never a free-form title.
  if (notification || ['approved','cancelled','archived'].includes(kind))
    db.run("UPDATE events SET seen=1 WHERE source='mission' AND key>=? AND key<? AND seen=0",m.id+':',m.id+';')
  if (notification) {
    const scene=kind==='completed'?'done':kind==='revision' || notification==='超级任务计划草稿已就绪'?'plan':
      kind==='waiting_handoff'?'handoff':kind==='awaiting_artifact'?'result':kind==='awaiting_acceptance'?'final':
      kind==='waiting_approval'?'execute':kind==='failed' && notification==='测试发现问题'?'test':'attention'
    db.emit({source:'mission',key:m.id+':'+seq,kind:'mission_'+scene,title:notification,
      body:'超级任务 '+m.id.slice(0,8)+(m.revision?' · 版本 '+m.revision:' · 草稿')})
  }
}
export function transition(db,m,status,reason='',notify='') {
  if (m.status===status && m.reason===reason) return
  const time=now()
  const update=db.run('UPDATE missions SET status=?,reason=?,generation=generation+1,updated=?,finished=coalesce(finished,?) WHERE id=? AND revision=? AND generation=?',
    status,reason,time,terminal(status)?time:null,m.id,m.revision,m.generation)
  check(update.changes,'超级任务已更新，请刷新后重试')
  Object.assign(m,{status,reason,generation:m.generation+1})
  logMission(db,m,status,reason || status,null,notify)
}
export function progress(db,m,c,status,reason='',notify='') {
  reason=line(redact(reason),360)
  if (c.status===status && c.reason===reason) return
  const t=now()
  check(db.run('UPDATE workflow_steps SET status=?,reason=?,updated=?,generation=generation+1 WHERE mission=? AND revision=? AND step=? AND generation=?',
    status,reason,t,m.id,m.revision,c.step,c.generation).changes,'步骤状态已改变')
  if (c.attempt && !c.inherited) db.run('UPDATE step_attempts SET status=?,reason=?,finished=? WHERE id=? AND stale IS NULL',
    status,reason,settledSteps.includes(status)?t:null,c.attempt)
  Object.assign(c,{status,reason,updated:t,generation:c.generation+1})
  logMission(db,m,status,reason || status,c.step,notify)
}
export function permission(db,m,kind,subject) {
  return db.one('SELECT * FROM authorization_records WHERE mission=? AND revision=? AND kind=? AND subject=? AND revoked IS NULL',
    m.id,m.revision,kind,subject)
}
export function grant(db,m,kind,subject,scope) {
  const old=permission(db,m,kind,subject)
  const data=JSON.stringify(scope)
  if (old) return check(old.scope===data && old,'现有授权针对不同版本，请重新核实')
  db.run('INSERT INTO authorization_records(mission,revision,kind,subject,scope,granted) VALUES(?,?,?,?,?,?)',
    m.id,m.revision,kind,subject,data,now())
  logMission(db,m,'grant',kind+' · '+subject)
  return permission(db,m,kind,subject)
}
export function granted(db,m,kind,subject,scope) {
  return permission(db,m,kind,subject)?.scope===JSON.stringify(scope)
}
export function revoke(db,m,kind,subject) {
  const count=db.run('UPDATE authorization_records SET revoked=? WHERE mission=? AND revision=? AND kind=? AND subject=? AND revoked IS NULL',
    now(),m.id,m.revision,kind,subject).changes
  if (count) logMission(db,m,'revoke',kind+' · '+subject)
}
export function requireStepGrant(db,m,v,s) {
  check(m.status==='running' && m.revision===v.revision && m.deadline>now() && !db.get('paused'),
    '任务已暂停、过期或不再允许推进')
  check(granted(db,m,'plan',m.id,v.seal) && granted(db,m,'execute',s.id,v.seal),'当前计划或步骤执行授权已撤销')
}
export function missionCopy(db,id) {
  if (!id || db.policy) return
  return db.one("SELECT a.mission,a.step,a.id FROM step_attempts a JOIN missions m ON m.id=a.mission "+
    "WHERE a.environment=? AND ((m.status NOT IN ('completed','cancelled','archived') AND (a.stale IS NULL OR "+
    "EXISTS(SELECT 1 FROM workflow_steps c WHERE c.mission=m.id AND c.revision=m.revision AND c.previous=a.id))) OR "+
    "EXISTS(SELECT 1 FROM effect_queue q WHERE q.attempt=a.id AND q.status IN ('pending','waiting','running','unknown'))) LIMIT 1",id)
}
export function protectCopy(db,id,key) {
  if (key!==missionAccess) check(!missionCopy(db,id),'此副本仍由超级任务使用，请先完成或取消任务')
}
export function validateOutput(db,a,correction) {
  // A stale result may only seed the explicitly recorded correction of
  // the same step. It can never satisfy a test, dependency or acceptance.
  const previous=correction && correction.previous===a.id && correction.mission===a.mission && correction.step===a.step &&
    a.artifact && db.one('SELECT 1 FROM rework_records WHERE mission=? AND revision=? AND previous=? AND artifact=?',
      a.mission,correction.revision,a.id,a.artifact)
  check((!a.stale || previous) && a.status==='succeeded','上游尝试已失效或未完成')
  if (a.artifact) {
    const result=artifactRow(db,a.artifact)
    const env=environmentRow(db,result.environment)
    check(result.summary.complete && (a.kind==='artifact' || result.run_id===a.run_id && result.job===a.job &&
      env.id===a.environment),'上游成果与执行记录不符')
    if (['implementation','integration','artifact'].includes(a.kind)) check(result.accepted,'上游成果尚未验收')
  }
  if (a.kind==='test' || a.kind==='review') {
    const observed=versionRow(db,missionRow(db,a.mission),a.revision).workflow.steps.find(s=>s.id===a.step)?.observe
    if (a.kind==='test') {
      const e=verificationFor(db,a.id)
      check((e?.reliable || db.demo && e?.simulated) && e.attempt===a.id && e.runId===a.run_id && e.input===a.input_seal && e.environment===a.environment &&
        !e.missing.length && (e.matched || observed && e.exitCode===1),'缺少验证证据')
    } else {
      const r=reviewFor(db,a.id)
      check(r && (r.verdict==='pass' || observed && r.verdict==='changes'),'缺少通过的审查结论')
    }
  }
}

export function jobLimit(db,job) {
  if (!job.environment) return db.config.timeoutSeconds
  const row=db.one('SELECT a.mission,a.revision,a.step FROM step_attempts a WHERE a.job=?',job.id)
  if (!row) return db.config.timeoutSeconds
  const m=missionRow(db,row.mission),v=versionRow(db,m,row.revision)
  // The Runner bound is part of the immutable request fingerprint. Use
  // the same claim time for registration and subsequent dispatch checks,
  // even when preflight or the SSH handshake takes more than one second.
  const remaining=m.deadline && job.started?Math.max(1,Math.floor((m.deadline-job.started)/1000)):Infinity
  return Math.min(remaining,db.config.timeoutSeconds,v.workflow.steps.find(s=>s.id===row.step).timeout)
}
export function missionWait(db,item) {
  if (!item.environment) return
  const state=db.one("SELECT m.status,m.deadline,a.stale,m.revision=a.revision AS current,"+
    "EXISTS(SELECT 1 FROM authorization_records r WHERE r.mission=m.id AND r.revision=m.revision AND r.kind='execute' "+
    "AND r.subject=a.step AND r.revoked IS NULL) AS permitted FROM step_attempts a JOIN missions m ON a.mission=m.id WHERE a.job=?",item.id)
  if (state && (state.status!=='running' || state.stale || !state.current || !state.permitted || state.deadline<=now()))
    return {code:'mission',text:'等待超级任务恢复或重新确认执行范围'}
}
