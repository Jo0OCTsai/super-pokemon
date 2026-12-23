// Rework is a new attempt on the approved graph, never an edge back to a
// predecessor. Keep the old proof, expire its consumers, and ask again for
// every handoff into a new physical copy.
import { check, now } from './common.mjs'
import { stamp } from './environment-fs.mjs'
import { environmentRow, artifactRow } from './environment-ledger.mjs'
import { downstream, machineStep, safeText } from './workflows.mjs'
import { attemptRow, stepRows, granted, grant, revoke, activeSteps, progress, logMission, validateOutput,
  verificationFor, reviewFor } from './mission-ledger.mjs'
import { incoming } from './handoffs.mjs'

export function discardIntent(db,a) {
  if (!a || a.job || a.input_seal || !a.environment || a.continued) return
  if (!db.one("SELECT 1 FROM effect_queue WHERE attempt=? AND kind='deliver' AND claimed IS NOT NULL",a.id)) return
  const time=now()
  db.run("INSERT OR IGNORE INTO effect_queue(id,mission,revision,attempt,kind,status,due,created) VALUES(?,?,?,?,'discard','pending',?,?)",
    a.id+':discard',a.mission,a.revision,a.id,time,time)
}
// Retry only a previously registered discard, never allow the UI to
// specify an environment, remote path, operation parameters or new batch.
export function retryDiscard(db,m,data) {
  const op=check(db.one("SELECT q.* FROM effect_queue q JOIN step_attempts a ON a.id=q.attempt "+
    "WHERE q.id=? AND q.mission=? AND q.kind='discard' AND q.status='failed' AND a.mission=q.mission "+
    "AND a.job IS NULL AND a.input_seal IS NULL",data.effect,m.id),'没有可重试的暂存清理')
  check(data.finished===op.finished,'清理登记已变化，请刷新后核实')
  db.run("UPDATE effect_queue SET status='pending',due=?,finished=NULL,reason='' WHERE id=?",now(),op.id)
  logMission(db,m,'discard_retry','用户重试清理原交接暂存分块 '+op.attempt)
}
export function expireInputs(db,m,a) {
  if (!a) return
  const t=now()
  db.run("UPDATE effect_queue SET status='cancelled',finished=? WHERE attempt=? AND kind<>'discard' AND status IN ('pending','waiting')",t,a.id)
  for (const h of db.many('SELECT id FROM handoffs WHERE downstream=?',a.id)) {
    for (const kind of ['read','transfer','input']) revoke(db,m,kind,h.id)
  }
  db.run("UPDATE handoffs SET status='expired',updated=? WHERE downstream=? AND status NOT IN ('received','expired','revoked')",t,a.id)
  discardIntent(db,a)
}

function sameSession(db,previous) {
  if (!previous.session || db.demo) return false
  const e=environmentRow(db,previous.environment)
  if (e.plan.transport!=='local' || e.phase!=='awaiting_review' || e.current_run || e.cleanup!=='none' || !e.resources.receipt) return false
  const s=db.one("SELECT * FROM managed_sessions WHERE id=? AND environment=? AND lifecycle='open' AND offline=0",previous.session,e.id)
  if (!s?.native_id || !s.capabilities || !JSON.parse(s.capabilities).sessionResume) return false
  const last=db.one('SELECT id FROM session_turns WHERE session=? ORDER BY position DESC LIMIT 1',s.id)
  return last?.id===previous.turn && db.one('SELECT id FROM artifacts WHERE environment=? ORDER BY rowid DESC LIMIT 1',e.id)?.id===previous.artifact
}
export function continuation(db,s,c) {
  if (!s.interactive || !c.previous) return
  const old=attemptRow(db,c.previous)
  if (sameSession(db,old)) return old
}
export function continuationProof(db,a) {
  const previous=attemptRow(db,a.previous)
  validateOutput(db,previous,a)
  const result=artifactRow(db,previous.artifact)
  const e=environmentRow(db,a.environment)
  check(a.continued && a.environment===previous.environment && e.id===result.environment && a.session===previous.session &&
    a.session && e.plan.transport==='local' && !e.plan.simulated && e.resources.receipt,'原生会话或环境已变化')
  return {attempt:a.id,session:a.session,previous:a.previous,artifact:result.id,accepted:result.accepted,
    tree:result.summary.tree,state:result.summary.state,seal:result.seal,receipt:stamp(e.resources.receipt)}
}

function diagnosis(db,s,a) {
  if (s.kind==='test') {
    const e=verificationFor(db,a.id)
    if (!(e?.reliable || db.demo && e?.simulated) || e.passed || e.expected!==0 || e.exitCode!==1 || e.missing.length) return
    // Program output is a hint for classification only. Exit and stop
    // evidence above must come from the executor, never a report file.
    if (/ENOENT|ENOSPC|EACCES|EPERM|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|not found|permission denied|timed? ?out|ECONN|环境异常|凭据|限流/i.test(e.output)) return
    const assertion=/AssertionError|ERR_ASSERTION|Assertion failed|assertion failure|断言失败/i.test(e.output)
    return {message:'受控测试 '+s.id+' 退出码 1，请核对本步骤验收要求，修复未通过的行为并保留测试。',
      issue:stamp([s.id,'test',e.program,e.exitCode]),automatic:assertion}
  }
  const r=reviewFor(db,a.id)
  const blockers=r?.findings.filter(f=>f.severity==='blocking')
  if (r?.verdict!=='changes' || !blockers?.length) return
  return {message:'审查 '+s.id+' 发现 '+blockers.length+' 个阻塞问题，请按本步骤验收条件检查实现。',
    issue:stamp([s.id,'review',blockers.map(f=>[f.file,f.location]).sort()]),automatic:!r.unresolvedQuestions.length}
}
function affectedRows(db,m,v,target) {
  const ids=downstream(v.workflow.steps,[target])
  return stepRows(db,m).filter(c=>ids.has(c.step))
}
function obstacle(db,m,rows) {
  for (const c of rows) {
    if (activeSteps.includes(c.status) || activeSteps.includes(c.resume_status) || c.attempt && db.one(
      "SELECT 1 FROM effect_queue WHERE attempt=? AND status IN ('running','unknown')",c.attempt))
      return c.step+' 尚未确认停止，请先核实原尝试'
    if (c.attempt && db.one('SELECT 1 FROM step_attempts WHERE mission=? AND revision=? AND step=? AND ordinal>=?',
      m.id,m.revision,c.step,m.spec.limits.attempts)) return c.step+' 已达单步尝试上限，请修订计划'
  }
  return ''
}
export function suggestionFor(db,m,v,c) {
  if (c.status!=='failed' || !c.attempt) return
  const s=v.workflow.steps[c.position]
  if (!s.rework) return
  const a=attemptRow(db,c.attempt)
  const verdict=diagnosis(db,s,a)
  if (!verdict) return
  const [patch]=incoming(db,a.id).filter(h=>h.kind==='patch')
  const rows=affectedRows(db,m,v,s.rework)
  const origin=rows.find(r=>r.step===s.rework)
  if (!patch?.receipt || patch.status!=='received' || patch.upstream!==origin?.attempt || origin.status!=='succeeded') return
  const previous=attemptRow(db,origin.attempt)
  validateOutput(db,previous)
  check(previous.artifact===patch.artifact,'失败依据与开发版本不符')
  const limit=m.reworks>=m.spec.limits.reworks?'返工次数已用完，请修订计划':obstacle(db,m,rows)
  const same=db.one('SELECT 1 FROM rework_records WHERE mission=? AND issue=?',m.id,verdict.issue)
  const conflict=rows.some(r=>r.step!==s.id && (['failed','blocked','awaiting_decision','awaiting_artifact'].includes(r.status) ||
    v.workflow.steps[r.position].kind==='review' && r.status==='succeeded' && s.kind==='review'))
  const manual=same?'已出现相同问题，请人工核实':conflict?'其他分支存在分歧或需要处理，请人工核实':
    !verdict.automatic?'失败原因需要人工确认':''
  return {...verdict,automatic:!limit && !manual,blocked:limit,manual,step:s.rework,evaluation:a.id,previous:previous.id,
    artifact:patch.artifact,session:sameSession(db,previous),affected:rows.map(r=>r.step)}
}
function reset(db,m,v,rows,proposal,instruction,due) {
  const t=now()
  for (const c of rows) {
    if (c.attempt) {
      const old=attemptRow(db,c.attempt)
      expireInputs(db,m,old)
      db.run('UPDATE step_attempts SET stale=coalesce(stale,?) WHERE id=?',t,old.id)
    }
    revoke(db,m,'decision',c.step)
    if (m.spec.mode==='step') revoke(db,m,'execute',c.step)
    const target=c.step===proposal?.step
    const previous=target?proposal.previous:!proposal?c.previous:null
    const message=target?instruction:!proposal?c.instruction:null
    db.run("UPDATE workflow_steps SET status='waiting_dependencies',reason='',attempt=NULL,decision=NULL,inherited=NULL,"+
      "generation=generation+1,previous=?,instruction=?,updated=?,due=?,resume_status=NULL WHERE mission=? AND revision=? AND step=?",
      previous,message,t,due,m.id,v.revision,c.step)
  }
}
export function restart(db,m,v,c,action,data={},automatic=false) {
  check(m.status==='running' && m.deadline>now() && granted(db,m,'plan',m.id,v.seal),'请先核实授权及预算并恢复任务')
  check(['failed','blocked'].includes(c.status) && machineStep(v.workflow.steps[c.position]),'只有明确失败或阻塞且已经停止的步骤可以重新尝试')
  const t=now()
  const proposal=action==='rework'?check(suggestionFor(db,m,v,c),'当前没有可以归因的失败和已验收版本，请核实原记录'):null
  const target=proposal?.step ?? c.step
  const rows=affectedRows(db,m,v,target)
  const reason=proposal?.blocked || obstacle(db,m,rows)
  check(!reason,reason)
  let due=null
  if (proposal) {
    check(!automatic || proposal.automatic,'当前问题需要人工核实')
    // Only the fixed diagnosis or text deliberately supplied by this local
    // user can flow back. No remote stderr, review text or history is copied.
    const message=proposal.message+(data.instruction?' 用户补充 '+safeText(data.instruction,'修正要求',1200):'')
    db.run('INSERT INTO rework_records VALUES(?,?,?,?,?,?,?,?,?)',proposal.evaluation,m.id,m.revision,
      proposal.previous,proposal.artifact,proposal.issue,message,Number(automatic),t)
    db.run('UPDATE missions SET reworks=reworks+1 WHERE id=?',m.id)
    if (!automatic) grant(db,m,'rework',proposal.evaluation,{seal:v.seal,previous:proposal.previous,message})
    reset(db,m,v,rows,proposal,message,null)
  } else {
    if (automatic) {
      const a=attemptRow(db,c.attempt)
      due=t+Math.min(30000,1000*2**(a.ordinal-1))
      check(due<m.deadline,'已达自动重试时限')
    } else grant(db,m,'retry',c.attempt || c.step+'.'+c.generation,{seal:v.seal,step:c.step})
    reset(db,m,v,rows,null,null,due)
  }
  logMission(db,m,action,(automatic?'按预授权':'用户确认')+(proposal?'返工 ':'重试 ')+target+
    '，重新核实 '+rows.map(r=>r.step).join('、')+(due?'，等待退避':''),c.step)
}

// Only an observed, pre-dispatch refusal may automatically create another
// attempt. A lost acknowledgement, a model answer or a timeout never does.
function safeToRetry(db,m,c) {
  const a=attemptRow(db,c.attempt)
  if (!a.job || a.ordinal>=m.spec.limits.attempts || now()+30000>=m.deadline || now()-a.created>120000) return false
  const d=db.one('SELECT * FROM job_dispatch WHERE job=?',a.job)
  const j=db.job(a.job)
  return j.status==='failed' && !j.stop && d?.released && d.basis==='not_sent' && !d.dispatched &&
    /临时不可用|资源暂时|暂时离线|连接失败|连接中断|连接超时|EAGAIN|ECONNREFUSED/.test(j.error)
}
export function autonomous(db,m,v,rows) {
  if (m.spec.mode!=='auto') return false
  const rework=granted(db,m,'auto_rework',m.id,v.seal),retry=granted(db,m,'auto_retry',m.id,v.seal)
  if (!rework && !retry) return false
  for (const c of rows) {
    if (c.status!=='failed' || !c.attempt) continue
    if (rework && suggestionFor(db,m,v,c)?.automatic) {
      restart(db,m,v,c,'rework',{},true)
      return true
    }
    if (retry && safeToRetry(db,m,c) && !obstacle(db,m,affectedRows(db,m,v,c.step))) {
      restart(db,m,v,c,'retry',{},true)
      return true
    }
  }
  return false
}
export function reconcileOriginal(db,m,v,c) {
  check(c.attempt && c.status==='unverified','此步骤没有待核实操作')
  const op=db.one("SELECT * FROM effect_queue WHERE attempt=? AND status='unknown' AND kind IN ('prepare','deliver')",c.attempt)
  check(op,'请在任务或环境详情核实原执行与成果收集，不能重发')
  check(m.status==='running' && m.deadline>now() && granted(db,m,'execute',c.step,v.seal),'请先恢复执行授权和时间预算')
  db.run("UPDATE effect_queue SET status='pending',due=?,reason='' WHERE id=?",now(),op.id)
  if (op.kind==='deliver') db.run("UPDATE handoffs SET status='transferring',reason='',updated=? WHERE downstream=? AND status='unverified'",
    now(),c.attempt)
  progress(db,m,c,op.kind==='prepare'?'preparing':'delivering','核实原操作，只从确认的断点继续')
}
