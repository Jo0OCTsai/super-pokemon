import { randomUUID } from 'node:crypto'
import { check, configAt, now, redact } from './common.mjs'
import { trusted } from './environment-ledger.mjs'
import { stamp } from './environment-fs.mjs'
import { checkScope, previewTargets, validateTargets, verificationRules, requireRuntime } from './workflow-targets.mjs'
import { differences, downstream, machineStep, missionSpec, workflow } from './workflows.mjs'
import { missionRow, sealedReport, versionRow, stepRow, stepRows, attemptRow, validateOutput, terminal, transition,
  grant, granted, logMission, progress, revoke, activeSteps } from './mission-ledger.mjs'
import { restart, reconcileOriginal, discardIntent, retryDiscard } from './mission-recovery.mjs'
import { verifyReportAttempt } from './mission-report.mjs'
import { cancelPlan, requestPlan } from './plans.mjs'
import { cancel } from './jobs.mjs'

export function createMission(db,value,key=randomUUID(),proposal) {
  trusted()
  check(typeof key==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(key) && redact(key)===key,'请提供有效的创建标识')
  const spec=missionSpec(value)
  const draft=proposal?workflow(proposal,spec):null
  const hash=stamp([spec,draft])
  return db.tx(()=>{
    const old=db.one('SELECT id,creation_hash FROM missions WHERE creation_key=?',key)
    if (old) {
      check(hash===old.creation_hash,'创建标识已用于其他目标')
      return missionRow(db,old.id)
    }
    checkScope(db,spec)
    const id=randomUUID(), t=now()
    db.run("INSERT INTO missions(id,creation_key,creation_hash,goal,title,specification,status,created,updated,simulated) VALUES(?,?,?,?,?,?,'draft',?,?,?)",
      id,key,hash,spec.goal,spec.title,JSON.stringify(spec),t,t,Number(!!db.demo))
    if (draft) db.run('UPDATE missions SET proposal=? WHERE id=?',JSON.stringify(draft),id)
    const m=missionRow(db,id)
    logMission(db,m,'created','已建立目标，等待规划')
    return m
  })
}
export function editable(db,m,generation) {
  check(m.generation===generation,'计划或状态已更新，请刷新后重新编辑')
  check(['draft','paused','awaiting_review','approved','awaiting_acceptance'].includes(m.status),'请先暂停，再修订计划')
  check(!stepRows(db,m).some(s=>s.resume_status==='queued' || activeSteps.includes(s.status) && !['preparing','delivering'].includes(s.status)) &&
    !db.one("SELECT 1 FROM effect_queue WHERE mission=? AND revision=? AND status IN ('running','unknown')",m.id,m.revision),
    '仍有活动步骤或操作需要核实，请等待停止证据再修订')
}
function invalidate(db,m) {
  for (const a of db.many('SELECT * FROM step_attempts WHERE mission=? AND revision=? AND job IS NULL AND stale IS NULL',m.id,m.revision))
    discardIntent(db,a)
  db.run("UPDATE effect_queue SET status='cancelled',finished=? WHERE mission=? AND revision=? AND kind<>'discard' AND status IN ('pending','waiting')",
    now(),m.id,m.revision)
  db.run("UPDATE handoffs SET status='expired',updated=? WHERE mission=? AND revision=? AND status NOT IN ('received','expired')",
    now(),m.id,m.revision)
  db.run('UPDATE authorization_records SET revoked=? WHERE mission=? AND revision=? AND revoked IS NULL AND kind NOT IN (\'decision\',\'final\')',
    now(),m.id,m.revision)
}
export async function saveWorkflow(db,id,{spec:input,workflow:plan,generation}) {
  trusted()
  const base=missionRow(db,id)
  editable(db,base,generation)
  const spec=missionSpec(input ?? base.spec)
  const steps=workflow(plan ?? JSON.parse(base.proposal || 'null'),spec)
  const targets=await previewTargets(db,spec,steps)
  return db.tx(()=>{
    const m=missionRow(db,id)
    editable(db,m,generation)
    const previous=m.revision?versionRow(db,m):null
    if (stamp([m.goal,m.spec.scope])!==stamp([spec.goal,spec.scope])) unshare(db,m)
    const snapshot={spec,workflow:steps,targets}
    const diff=differences(previous,snapshot)
    const old=new Map(stepRows(db,m).map(s=>[s.step,s]))
    const reset=new Set(diff.affected)
    for (const c of old.values()) {
      if (c.status!=='succeeded') reset.add(c.step)
      else if (c.attempt) {
        try { validateOutput(db,attemptRow(db,c.attempt)) } catch { reset.add(c.step) }
      } else if (!c.decision) reset.add(c.step)
    }
    const affected=downstream(steps.steps,reset)
    diff.affected=steps.steps.map(s=>s.id).filter(id=>affected.has(id))
    const t=now(), rev=m.revision+1
    const seal=stamp([id,rev,snapshot])
    invalidate(db,m)
    for (const c of old.values()) if (affected.has(c.step) || diff.removed.includes(c.step)) {
      if (c.attempt) db.run('UPDATE step_attempts SET stale=coalesce(stale,?) WHERE id=?',t,c.attempt)
    }
    db.run('INSERT INTO workflow_revisions VALUES(?,?,?,?,?)',id,rev,JSON.stringify(snapshot),seal,t)
    for (const [pos,s] of steps.steps.entries()) {
      const reused=!affected.has(s.id) && old.get(s.id)
      db.run('INSERT INTO workflow_steps(mission,revision,step,position,status,updated,attempt,decision,inherited) VALUES(?,?,?,?,?,?,?,?,?)',
        id,rev,s.id,pos,reused?'succeeded':'waiting_dependencies',t,reused?.attempt ?? null,reused?.decision ?? null,reused?.revision ?? null)
    }
    for (const s of steps.steps) for (const d of s.dependsOn)
      db.run('INSERT INTO workflow_dependencies VALUES(?,?,?,?)',id,rev,s.id,d)
    db.run("UPDATE missions SET revision=?,specification=?,title=?,goal=?,status='awaiting_review',reason='',generation=generation+1,"+
      'proposal=NULL,report=NULL,report_seal=NULL,deadline=NULL,updated=? WHERE id=?',rev,JSON.stringify(spec),spec.title,spec.goal,t,id)
    const saved=missionRow(db,id)
    logMission(db,saved,'revision','新版本需确认，重新评估 '+diff.affected.join('、'),null,'超级任务计划待确认')
    return {...versionRow(db,saved),diff}
  })
}
function requireCurrent(db,id,data) {
  const m=missionRow(db,id)
  check(m.revision===data.revision && m.generation===data.generation,'页面状态已过期，请刷新后核对本次决定')
  return m
}
function approvePlan(db,m,v,data) {
  check(m.status==='awaiting_review' && data.seal===v.seal,'请先查看当前计划的完整授权范围')
  check([data.autoRetry,data.autoRework].every(x=>x===undefined || typeof x==='boolean'),
    '请分别确认自动重试与自动返工，必须使用布尔值')
  if (!db.demo) db.config=configAt(db.home)
  validateTargets(db,v.spec,v.workflow)
  for (const s of v.workflow.steps.filter(machineStep)) requireRuntime(db,s,v.targets[s.id])
  const choice=data.execute ?? []
  const available=v.workflow.steps.filter(machineStep).map(s=>s.id)
  check(Array.isArray(choice) && new Set(choice).size===choice.length && choice.every(id=>available.includes(id)) &&
    (!choice.length || m.spec.mode!=='step'),'请逐项核实允许执行的步骤')
  grant(db,m,'plan',m.id,v.seal)
  for (const step of choice) grant(db,m,'execute',step,v.seal)
  if (data.autoRework===true || data.autoRetry===true) {
    check(m.spec.mode==='auto','仅受限自主模式允许预先确认重试与返工策略')
    if (data.autoRework===true) grant(db,m,'auto_rework',m.id,v.seal)
    if (data.autoRetry===true) grant(db,m,'auto_retry',m.id,v.seal)
  }
  transition(db,m,'approved')
}
function activate(db,m,v) {
  check(granted(db,m,'plan',m.id,v.seal),'请先批准当前计划')
  const {seconds,tokens,costCents}=m.spec.limits
  check(!tokens && !costCents,'当前适配器无法保证硬性 Token 或费用限制，未启动，请修订预算')
  const started=m.started || now(), deadline=started+seconds*1000
  check(deadline>now(),'任务总时长已耗尽，请修订预算')
  db.run('UPDATE missions SET started=?,deadline=? WHERE id=?',started,deadline,m.id)
  transition(db,m,'running')
}
function stopMission(db,m) {
  check(!terminal(m.status) && m.status!=='cancelling','任务已结束或正在取消')
  // Mark cancellation first. Cancelling an as-yet unclaimed plan also
  // invokes the legacy planner callback inside this same transaction.
  transition(db,m,'cancelling','正在等待已提交操作返回与执行停止证据')
  for (const p of db.many("SELECT p.id FROM plans p JOIN mission_plans mp ON mp.plan=p.id WHERE mp.mission=? AND p.status IN ('queued','running')",m.id)) cancelPlan(db,p.id)
  invalidate(db,m)
  for (const job of db.many("SELECT j.id FROM jobs j JOIN step_attempts a ON a.job=j.id WHERE a.mission=? AND "+
    "(j.status IN ('queued','running') OR (j.status='unverified' AND EXISTS(SELECT 1 FROM runner_keys WHERE job=j.id))) AND stop=0",m.id))
    cancel(db,job.id)
}
function confirmStep(db,m,v,action,data) {
  const c=stepRow(db,m,data.step)
  check(c.generation===data.stepGeneration && v.seal===data.seal,'步骤或版本已变化，请重新核对')
  const s=v.workflow.steps[c.position]
  check(s.id===c.step && m.status==='running','任务已暂停或步骤登记不一致')
  if (action==='execute') {
    check(machineStep(s) && c.status==='waiting_approval','当前步骤没有待确认的执行授权')
    grant(db,m,'execute',s.id,v.seal)
    const target=c.resume_status || 'waiting_dependencies'
    db.run('UPDATE workflow_steps SET resume_status=NULL WHERE mission=? AND revision=? AND step=?',m.id,m.revision,s.id)
    progress(db,m,c,target,target==='waiting_handoff'?'请选择并授权需要交付的输入':'')
  } else if (action==='reconcile') reconcileOriginal(db,m,v,c)
  else if (action==='retry' || action==='rework') restart(db,m,v,c,action,data)
  else {
    check(c.status==='awaiting_decision' && s.choices?.includes(data.choice),'选项不在当前决策范围')
    grant(db,m,'decision',s.id,{seal:v.seal,choice:data.choice})
    db.run('UPDATE workflow_steps SET decision=? WHERE mission=? AND revision=? AND step=?',data.choice,m.id,m.revision,s.id)
    progress(db,m,c,'succeeded')
  }
}
function unshare(db,m) {
  const count=db.run('UPDATE mission_proposals SET shared=0 WHERE mission=? AND shared=1',m.id).changes
  if (count) logMission(db,m,'unshare','已关闭原 dsh 工作区的进度查询')
  return count
}
export function missionAction(db,id,action,data) {
  trusted()
  return db.tx(()=>{
    const m=requireCurrent(db,id,data)
    const v=m.revision?versionRow(db,m):null
    switch (action) {
      case 'discard': retryDiscard(db,m,data); break
      case 'unshare': check(unshare(db,m),'进度未共享');break
      case 'approve': approvePlan(db,m,v,data); break
      case 'start': case 'resume':
        check(m.status===(action==='start'?'approved':'paused'),'请核对当前计划、暂停状态与执行授权')
        activate(db,m,v)
        break
      case 'pause':
        check(m.status==='running','当前任务没有在自动推进')
        transition(db,m,'paused','暂停后续派发，已发出的任务会继续收集结果')
        break
      case 'revoke':
        check(['approved','running','paused'].includes(m.status),'当前计划没有可撤销的后续执行授权')
        for (const kind of ['plan','auto_rework','auto_retry']) revoke(db,m,kind,m.id)
        for (const s of v.workflow.steps) revoke(db,m,'execute',s.id)
        transition(db,m,'awaiting_review','已撤销后续执行授权，已发出的任务将继续核实')
        break
      case 'retry': case 'rework': case 'reconcile': case 'execute': case 'decide': confirmStep(db,m,v,action,data); break
      case 'cancel': stopMission(db,m); break
      case 'accept': {
        check(m.status==='awaiting_acceptance' && m.report && sealedReport(m).seal===v.seal && data.report===m.report_seal,
          '请先核对当前版本的交付报告')
        const steps=stepRows(db,m),report=sealedReport(m)
        check(steps.length===v.workflow.steps.length && steps.length===report.steps.length,'实际步骤与计划不一致')
        const reported=new Map(report.attempts.filter(a=>a.current).map(a=>[a.id,a]))
        for (const c of steps) {
          const saved=report.steps[c.position]
          check(saved?.id===c.step && saved.attempt===c.attempt && saved.status===c.status && saved.decision===c.decision &&
            (c.status==='skipped' || c.status==='succeeded' && c.attempt),'步骤未完成或记录已变更，请核对原报告')
          if (c.attempt) {
            const a=attemptRow(db,c.attempt)
            check(a.mission===m.id && a.step===c.step && a.kind===saved.kind,'执行尝试与计划不符')
            verifyReportAttempt(db,a,check(reported.get(a.id),'交付报告中缺少当前尝试'))
          }
        }
        grant(db,m,'final',m.id,{seal:v.seal,report:data.report})
        db.run('UPDATE missions SET accepted=? WHERE id=?',now(),id)
        transition(db,m,'completed','已由用户最终验收','超级任务已完成')
        break
      }
      case 'archive':
        check(['completed','cancelled'].includes(m.status),'请先验收或取消超级任务')
        transition(db,m,'archived')
        break
      default: throw new Error('不支持的超级任务操作')
    }
    return missionRow(db,id)
  })
}

export function planMission(db,id,{generation,planner}) {
  trusted()
  return db.tx(()=>{
    const m=missionRow(db,id)
    editable(db,m,generation)
    const {spec}=m, {scope}=spec
    checkScope(db,spec)
    const plan=requestPlan(db,{goal:m.goal,spaces:scope.spaces,planner},true)
    const configured=verificationRules(db)
    const verifier=new Set(configured.map(r=>r.agent))
    const available=(space,a)=>!space.runner || a===space.agent || Object.hasOwn(space.environmentAgents ?? {},a)
    const rules=configured.filter(r=>{
      if (!scope.spaces.includes(r.workspace) || !scope.agents.includes(r.agent) || !scope.copies.includes(r.copy) ||
        !scope.nodes.includes(r.node) || (r.template && !scope.templates.includes(r.template))) return false
      const space=db.requireSpace(r.workspace)
      return space.mode==='work' && (db.demo || r.node===(space.runner || 'local')) && available(space,r.agent)
    })
    const catalog=plan.catalog.map(({id,label,kind,summary,keywords,preferred})=>{
      const space=db.requireSpace(id)
      const agents=scope.agents.filter(a=>available(space,a) &&
        (db.demo || !verifier.has(a) || rules.some(r=>r.workspace===id && r.agent===a)))
      return {id,label,kind,summary,keywords,agents,mode:space.mode,node:space.runner || 'local',
        preferred:agents.includes(preferred) && !verifier.has(preferred)?preferred:undefined}
    })
    db.run('UPDATE plans SET catalog=? WHERE id=?',JSON.stringify(catalog),plan.id)
    db.run('INSERT INTO mission_plans VALUES(?,?,?,?,?)',plan.id,id,m.revision,JSON.stringify({spec,verifications:rules}),m.status)
    transition(db,m,'planning','正在生成建议，不会启动执行步骤')
    return {id,plan:plan.id,status:m.status}
  })
}
