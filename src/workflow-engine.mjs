import { randomUUID } from 'node:crypto'
import { check, line, now, redact } from './common.mjs'
import { stamp } from './environment-fs.mjs'
import { cancel } from './jobs.mjs'
import { activeSteps, attemptRow, granted, missionRow, progress, stepRows, transition, versionRow } from './mission-ledger.mjs'
import { existingArtifact, requireRuntime } from './workflow-targets.mjs'
import { autonomous, continuation } from './mission-recovery.mjs'
import { inputsFor, incoming } from './handoffs.mjs'
import { evaluateJob } from './mission-quality.mjs'
import { buildReport } from './mission-report.mjs'
import { WorkflowEffects, intent } from './workflow-effects.mjs'

function begin(db,m,c,s,v) {
  let environment=null,artifact=null
  if (s.kind==='artifact') {
    const {a,e}=existingArtifact(db,s.artifact,m.spec)
    check(v.targets[s.id].stamp===stamp([e.intent,a.id,a.seal,a.accepted]),'上游指定成果已发生变化')
    environment=e.id
    artifact=a.id
  } else if (s.kind!=='approval') {
    requireRuntime(db,s,v.targets[s.id])
    environment=randomUUID()
  }
  const resume=continuation(db,s,c)
  if (resume) environment=resume.environment
  const ordinal=db.one('SELECT count(*) AS n FROM step_attempts WHERE mission=? AND revision=? AND step=?',m.id,m.revision,s.id).n+1
  check(ordinal<=m.spec.limits.attempts,'已达本步骤尝试次数上限')
  const id=randomUUID()
  db.run('INSERT INTO step_attempts(id,mission,revision,step,ordinal,environment,artifact,status,kind,created,previous,instruction,session,continued) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,m.id,m.revision,s.id,ordinal,environment,artifact,'pending',s.kind,now(),c.previous,c.instruction,resume?.session ?? null,Number(!!resume))
  db.run('UPDATE workflow_steps SET attempt=? WHERE mission=? AND revision=? AND step=?',id,m.id,m.revision,s.id)
  c.attempt=id
  if (s.kind==='approval') progress(db,m,c,'awaiting_decision','需要你选择后续方案','超级任务需要决定')
  else if (s.kind==='artifact') progress(db,m,c,'succeeded')
  else {
    progress(db,m,c,'preparing',resume?'核实原生会话与已验收的副本':'准备全新独立副本')
    intent(db,m,{id},'prepare')
  }
}
function settleJobs(db,m,steps,rows) {
  for (const c of rows) {
    if (!c.attempt || !['queued','running','unverified','verifying','awaiting_artifact'].includes(c.status)) continue
    const a=attemptRow(db,c.attempt)
    if (!a.job) continue
    try { evaluateJob(db,m,c,steps[c.position],a) }
    catch (error) {
      if (error.code?.startsWith('ERR_SQLITE')) throw error
      progress(db,m,c,'failed',error.message,'超级任务需要核实结果')
    }
  }
}
function schedule(db,m,v,rows) {
  const steps=v.workflow.steps
  const states=new Map(rows.map(c=>[c.step,c]))
  // Revoking a grant may park a claimed copy or queued job. Its slot still
  // belongs to this attempt, so re-authorizing it cannot exceed the cap.
  let slots=m.spec.limits.parallel-rows.filter(c=>activeSteps.includes(c.status) || activeSteps.includes(c.resume_status)).length
  for (const c of rows) {
    const s=steps[c.position]
    check(s.id===c.step,'步骤与批准版本不一致')
    if (c.status==='waiting_approval' && granted(db,m,'execute',s.id,v.seal)) {
      db.run('UPDATE workflow_steps SET resume_status=NULL WHERE mission=? AND revision=? AND step=?',m.id,m.revision,s.id)
      progress(db,m,c,c.resume_status || 'waiting_dependencies')
    }
    if (['preparing','delivering','waiting_handoff','queued'].includes(c.status) && !granted(db,m,'execute',s.id,v.seal)) {
      db.run('UPDATE workflow_steps SET resume_status=? WHERE mission=? AND revision=? AND step=?',c.status,m.id,m.revision,s.id)
      progress(db,m,c,'waiting_approval','执行授权已撤销，请重新核实步骤','有步骤需要你确认执行')
      continue
    }
    if (c.status==='waiting_handoff') {
      const list=incoming(db,c.attempt)
      if (list.some(h=>h.status==='revoked')) {
        progress(db,m,c,'blocked','交接授权已撤销，请核实现场后重新尝试')
      } else if (slots>0 && list.length===inputsFor(s,attemptRow(db,c.attempt)).length && list.every(h=>h.status==='approved' && h.grants.length===3)) {
        progress(db,m,c,'delivering','交付已授权输入并核对应用结果')
        intent(db,m,{id:c.attempt},'deliver')
        slots--
      }
      continue
    }
    if (c.status!=='waiting_dependencies' || c.due>now()) continue
    const deps=s.dependsOn.map(id=>states.get(id))
    if (s.when && states.get(s.when.step).status==='succeeded' && states.get(s.when.step).decision!==s.when.choice) {
      progress(db,m,c,'skipped','人工选择了其他分支')
      continue
    }
    if (deps.some(d=>d.status==='skipped') && (deps.every(d=>d.status==='skipped') ||
      s.inputs?.some(i=>states.get(i.from).status==='skipped') || (s.when && states.get(s.when.step).status==='skipped'))) {
      progress(db,m,c,'skipped','当前分支无可用输入')
      continue
    }
    if (!deps.every(d=>['succeeded','skipped'].includes(d.status))) continue
    const machine=!['approval','artifact'].includes(s.kind)
    if (machine && !granted(db,m,'execute',s.id,v.seal)) {
      progress(db,m,c,'waiting_approval','需要本步骤的执行授权','有步骤需要你确认执行')
      continue
    }
    if (machine && slots<=0) continue
    try {
      begin(db,m,c,s,v)
      if (machine) slots--
    } catch (error) {
      if (error.code?.startsWith('ERR_SQLITE')) throw error
      progress(db,m,c,'blocked',error.message,'超级任务需要处理')
    }
  }
}
function cancelling(db,m,rows) {
  if (db.one("SELECT 1 FROM mission_plans x JOIN plans p ON p.id=x.plan WHERE x.mission=? AND p.status IN ('queued','running')",m.id)) return
  for (const op of db.many("SELECT q.*,a.environment FROM effect_queue q JOIN step_attempts a ON a.id=q.attempt "+
    "WHERE q.mission=? AND q.status='unknown'",m.id)) {
    const e=db.one('SELECT phase,current_run FROM environments WHERE id=?',op.environment)
    const cleared=op.kind==='deliver' && db.one("SELECT 1 FROM effect_queue WHERE attempt=? AND kind='discard' AND status='done'",op.attempt)
    if (!e || e.current_run || !['ready','stopped','cleaned','failed','awaiting_review'].includes(e.phase) ||
      (op.kind==='deliver' && !cleared)) return
    db.run("UPDATE effect_queue SET status='cancelled',finished=?,reason='已核实原登记，未重放' WHERE id=?",now(),op.id)
  }
  if (db.one("SELECT 1 FROM effect_queue WHERE mission=? AND status IN ('running','pending','waiting')",m.id)) return
  for (const c of rows) {
    if (['succeeded','failed','skipped','cancelled'].includes(c.status)) continue
    if (c.attempt) {
      const a=attemptRow(db,c.attempt)
      if (a.job && ['queued','running','unverified'].includes(db.job(a.job).status)) return
      if (a.environment && db.one("SELECT 1 FROM environments WHERE id=? AND (current_run IS NOT NULL OR phase='unknown')",a.environment)) return
    }
    progress(db,m,c,'cancelled','取消后续执行，已产生的成果及环境保留')
  }
  transition(db,m,'cancelled','已停止，不自动回收资源')
}
export function reconcile(db,id,blocked=false) {
  return db.tx(()=>{
    const m=missionRow(db,id)
    const rows=stepRows(db,m)
    const v=m.revision && versionRow(db,m)
    if (v) settleJobs(db,m,v.workflow.steps,rows)
    if (m.status==='cancelling') return cancelling(db,m,rows)
    // Pausing or revoking future grants does not reset the deadline of
    // work that was already sent. Still request cancellation on expiry,
    // and never infer a release from that request alone.
    if (m.deadline && now()>=m.deadline) {
      const pending=db.many("SELECT j.id FROM step_attempts a JOIN jobs j ON j.id=a.job WHERE a.mission=? AND j.stop=0 "+
        "AND (j.status IN ('queued','running') OR (j.status='unverified' AND EXISTS(SELECT 1 FROM runner_keys WHERE job=j.id)))",m.id)
      for (const j of pending) cancel(db,j.id)
      if (m.status==='running' || pending.length)
        transition(db,m,m.status==='running'?'paused':m.status,'总时长预算耗尽，已请求停止活动执行，请核实后调整预算','超级任务预算已耗尽')
      return
    }
    if (m.status!=='running' || blocked || db.get('paused')) return
    check(granted(db,m,'plan',m.id,v.seal),'执行计划授权范围与当前版本不符')
    if (autonomous(db,m,v,rows)) return
    schedule(db,m,v,rows)
    if (rows.length && rows.every(c=>['succeeded','skipped'].includes(c.status))) {
      const report=buildReport(db,m,v)
      db.run('UPDATE missions SET report=?,report_seal=? WHERE id=?',JSON.stringify(report),stamp(report),m.id)
      transition(db,m,'awaiting_acceptance','请核对交付报告与风险，选择保留的环境','超级任务等待最终验收')
    }
  })
}

export class WorkflowEngine {
  last=''
  due=0
  sweep=0
  cursors=new Map()
  constructor(db) {
    this.db=db
    this.effects=new WorkflowEffects(db)
  }
  tick(blocked=false) {
    const db=this.db
    const change=db.version()+':'+blocked, start=now()
    if (this.last===change && this.due>start) return
    const paused=!!db.get('paused')
    const sweep=this.sweep<=start || this.paused!==paused || this.blocked!==blocked || this.due<=start
    if (this.sweep<=start) this.sweep=start+15000
    let due=this.sweep
    // Activity updates and heartbeats change the database version too. When
    // nothing can progress without a human decision, its event cursor is
    // enough. Job settlement and artifact acceptance still use live records.
    const jobs=db.many(`SELECT m.id,m.status,m.deadline,
      (SELECT max(seq) FROM mission_events WHERE mission=m.id) AS seq,
      EXISTS(SELECT 1 FROM workflow_steps s WHERE s.mission=m.id AND s.revision=m.revision
        AND s.status IN ('queued','running','unverified','verifying','awaiting_artifact')) AS follow
      FROM missions m WHERE m.status IN ('running','cancelling') OR
        (m.status IN ('paused','awaiting_review','approved') AND follow)
      ORDER BY m.updated,m.id`)
    const cursors=new Map()
    for (const {id,deadline,status,seq,follow} of jobs) {
      if (deadline>start) due=Math.min(due,deadline)
      cursors.set(id,seq)
      if (!sweep && status==='running' && !follow && deadline>start && seq && this.cursors.get(id)===seq) continue
      try { reconcile(db,id,blocked) }
      catch (err) {
        if (err.code?.startsWith('ERR_SQLITE')) throw err
        db.tx(()=>{
          // A malformed specification must not fail a second time in the
          // error handler and prevent unrelated missions from progressing.
          const m=db.one('SELECT id,revision,status,generation FROM missions WHERE id=?',id)
          const reason=err instanceof SyntaxError?'记录格式损坏，请核实原登记':line(redact(err.message),240)
          if (m?.status==='running') transition(db,m,'paused',reason,'超级任务记录需要核实')
        })
      }
    }
    if (!blocked) this.effects.tick()
    for (const sql of [
      "SELECT min(due) AS due FROM workflow_steps WHERE due>? AND status='waiting_dependencies'",
      "SELECT min(due) AS due FROM effect_queue WHERE due>? AND status IN ('pending','waiting')",
    ]) {
      const deferred=db.one(sql,start)?.due
      if (deferred) due=Math.min(due,deferred)
    }
    this.cursors=cursors
    this.last=change
    this.paused=paused
    this.blocked=blocked
    this.due=due
  }
  close() { return this.effects.close() }
}
