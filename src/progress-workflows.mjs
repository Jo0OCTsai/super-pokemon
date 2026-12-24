import { check } from './common.mjs'
import { artifactRow, environmentRow } from './environment-ledger.mjs'
import { activeSteps, attemptRow, granted, missionRow, sealedReport, stepRows, versionRow, verificationFor, reviewFor } from './mission-ledger.mjs'
import { incoming, checkReceipts } from './handoffs.mjs'
import { verifyReportAttempt } from './mission-report.mjs'
import { producesCode } from './workflows.mjs'
import { runnerStatus } from './runner-sync.mjs'
import { artifactFacts, during, evidence, issue, mark, shortTitle } from './progress-evidence.mjs'

const waiting={
  waiting_approval:'等待步骤授权',waiting_handoff:'等待核对交接范围和接收方',
  awaiting_artifact:'等待验收本版成果',awaiting_decision:'等待你选择后续方案',
}
const stages={
  draft:'草稿尚未启动，继续编辑计划。',awaiting_review:'需要复核计划版本和执行权限。',
  approved:'计划已批准，等待你决定是否启动。',awaiting_acceptance:'已有交付报告，等待最终验收。',
  paused:'流程已暂停，请核对原因和现场。',planning:'正在制定计划，尚未批准执行。',
  running:'计划正在推进，查看步骤与依赖。',cancelling:'已申请取消，仍在核实停止和收集结果。',
}

function acceptedReport(db,m,v,cursors) {
  if (!m.accepted && m.status!=='completed') return
  const report=sealedReport(m)
  check(m.accepted && ['completed','archived'].includes(m.status) && v && report.seal===v.seal &&
    granted(db,m,'final',m.id,{seal:v.seal,report:m.report_seal}) && report.steps.length===cursors.length &&
    !!report.simulated===!!m.simulated,'缺少最终验收依据')
  const saved=new Map(report.attempts.filter(a=>a.current).map(a=>[a.id,a]))
  for (const c of cursors) {
    const s=report.steps[c.position]
    check(s?.id===c.step && s.attempt===c.attempt && s.status===c.status && s.decision===c.decision &&
      (c.status==='skipped' || c.status==='succeeded' && c.attempt),'交付版本与当前步骤不符')
    if (c.attempt) verifyReportAttempt(db,attemptRow(db,c.attempt),check(saved.get(c.attempt),'缺少当前尝试'))
  }
  return report
}

function patchInputs(db,a,cursors) {
  const env=environmentRow(db,a.environment),list=incoming(db,a.id)
  checkReceipts(db,a,env,list)
  const patches=list.filter(h=>h.kind==='patch')
  for (const h of patches) {
    const u=attemptRow(db,h.upstream)
    const code=artifactRow(db,h.artifact)
    check(u.mission===a.mission && !u.stale && u.status==='succeeded' &&
      cursors.some(c=>c.attempt===u.id && c.status==='succeeded') && code.id===u.artifact &&
      code.accepted && code.summary.complete && code.seal===h.scope.seal && code.summary.tree===h.scope.tree &&
      code.summary.views.cumulative.sha256===h.scope.sha256 && code.environment===h.scope.source.environment &&
      (a.kind!=='review' || env.agent!==code.agent && env.agent!==h.scope.source.agent),'成果版本或作者不符')
  }
  return patches.map(h=>h.artifact)
}

// A stored step verdict alone cannot establish that the expected program
// finished. Check durable job/dispatch facts even after the monitor expires.
function stoppedStep(db,a,s) {
  const d=db.one(`SELECT j.status,j.stop,j.environment,j.space,j.agent,d.dispatched,d.released,d.basis,d.outcome,d.connection,
    r.issue,r.started,r.finished,x.run_id retained,x.simulated,x.status runStatus,rr.run_id remoteId
    FROM jobs j JOIN job_dispatch d ON d.job=j.id
    LEFT JOIN execution_records r ON r.kind='job' AND r.ref=j.id
    LEFT JOIN execution_runs x ON x.id=(SELECT id FROM execution_runs WHERE job=j.id ORDER BY id DESC LIMIT 1)
    LEFT JOIN runner_runs rr ON rr.job=j.id WHERE j.id=?`,a.job)
  if (!d || d.stop || d.issue || d.environment!==a.environment || d.space!==s.workspace || d.agent!==s.agent ||
    !d.dispatched || !(d.released>=d.dispatched) || d.outcome!==d.status || d.connection!=='closed' ||
    d.retained && (d.simulated || d.retained!==a.run_id || d.runStatus!==d.status)) return
  if (d.basis==='runner_exit') {
    const run=runnerStatus(db,a.job)
    if (run?.link!=='closed' || run.runId!==a.run_id || !run.proof?.groupStopped) return
    d.proof=run.proof
  } else if (d.remoteId || !['local_exit','target_exit'].includes(d.basis)) return
  return d
}

function quality(db,item,cursors,s,a,ref,qualityById) {
  const test=s.kind==='test'
  const result=test?verificationFor(db,a.id):reviewFor(db,a.id)
  if (!result) {
    check(a.status!=='succeeded','缺少实测证据或审查记录')
    return
  }
  const ids=patchInputs(db,a,cursors)
  const stored=db.one('SELECT created FROM '+(test?'verification_records':'review_records')+' WHERE attempt=?',a.id)
  const at=stored.created
  if (item.simulated) {
    evidence(item,'demo',at,'演示流程，未实际运行'+(test?'验证程序':'独立审查'),ref)
    return
  }
  if (test) {
    const e=result
    const d=stoppedStep(db,a,s)
    check(e.attempt===a.id && e.job===a.job && e.runId===a.run_id && e.input===a.input_seal &&
      e.environment===a.environment && e.program===s.agent && e.expected===s.expect,'实测证据与步骤不匹配')
    const ran=e.reliable && !e.simulated && e.runId && e.dispatched && e.released>=e.dispatched && e.dispatched===d?.dispatched &&
      d.released===e.released && d.basis===e.basis && d.started===e.started && d.finished===e.finished &&
      (e.basis!=='runner_exit' || d.proof.exitCode===e.exitCode && !d.proof.signal) &&
      Number.isInteger(e.exitCode) && d.status===(e.exitCode===0?'succeeded':'failed')
    if (!ran) {
      check(a.status!=='succeeded','无法核实成功步骤的实际退出与停止依据')
      evidence(item,'testUnknown',at,'测试执行或停止依据不完整，待核实',ref)
      return
    }
    const passed=e.passed && e.matched && e.exitCode===0 && e.expected===0 && !e.missing.length && a.status==='succeeded'
    const reproduced=e.expected===1 && e.matched && e.exitCode===1 && !e.missing.length
    const failed=e.expected===0 && e.exitCode!==0
    const label=passed?'受控测试通过':reproduced?'已复现预期失败，不能算测试通过':
      failed?'受控测试失败':e.missing.length?'已执行，缺少指定报告':'已执行，未满足预期'
    const when=e.finished || at
    evidence(item,passed?'testPass':failed?'testFail':'testRan',when,label+' · 退出码 '+e.exitCode,
      {...ref,reportCount:e.reports.length,inputs:item.partial?undefined:ids})
    if (failed) {
      item.testFailed=true
      item.failedAt=Math.max(item.failedAt || 0,when)
    }
    if (passed) for (const r of e.artifacts) if (r.tree===e.tree) qualityById.tested.add(r.id)
  } else {
    check(stoppedStep(db,a,s)?.status==='succeeded','审查工具的退出依据不完整')
    check(ids.length===1 && ['changes','pass'].includes(result.verdict),'审查依据不完整')
    const pass=result.verdict==='pass' && !result.findings.some(f=>f.severity==='blocking') &&
      !result.unresolvedQuestions.length && a.status==='succeeded'
    check(pass || result.verdict==='changes','审查结论不一致')
    evidence(item,pass?'reviewPass':'reviewChanges',at,pass?'独立审查通过':'独立审查要求修改',
      {...ref,findings:result.findings.length,inputs:item.partial?undefined:ids})
    qualityById[pass?'reviewed':'changes'].add(ids[0])
    if (!pass) item.reviewChanges=true
  }
}

function inspectSteps(db,item,m,v,rows) {
  const codes=new Set(),qualityById={tested:new Set(),reviewed:new Set(),changes:new Set()}
  const visible=[]
  for (const c of rows) {
    const s=v.workflow.steps[c.position]
    check(s?.id===c.step,'步骤顺序异常')
    if (item.partial && !item.spaces.includes(s.workspace)) continue
    visible.push(c)
    const a=c.attempt && attemptRow(db,c.attempt)
    const ref={step:c.step,space:s.workspace,revision:m.revision}
    if (a) {
      check(a.mission===m.id && a.step===c.step && a.kind===s.kind && !a.stale &&
        (a.revision===m.revision || c.inherited),'步骤已失效或尝试不符')
      if (c.status==='succeeded' && !m.accepted) verifyReportAttempt(db,a)
      if (!item.simulated && c.status==='succeeded' && a.job && !['test','review'].includes(s.kind))
        check(stoppedStep(db,a,s)?.status==='succeeded','步骤执行状态与停止回执不一致')
      const turn=a.turn && db.one('SELECT position FROM session_turns WHERE id=? AND session=? AND job=?',a.turn,a.session,a.job)
      Object.assign(ref,{attempt:a.id,ordinal:a.ordinal,version:a.revision,job:a.job,runId:a.run_id,
        session:a.session,position:turn?.position,environment:a.environment})
      if (a.run_id && s.agent && !item.tools.includes(s.agent)) item.tools.push(s.agent)
      const code=producesCode(s)
      if (a.artifact) {
        const r=artifactFacts(db,item,a.artifact,{...ref,change:code,environment:a.environment,
          job:s.kind==='artifact'?undefined:a.job,runId:s.kind==='artifact'?undefined:a.run_id})
        if (code && r.summary.views.cumulative.files) codes.add(r.id)
        if (code && c.status==='succeeded' && s.kind!=='artifact') {
          check(a.status==='succeeded' && r.summary.complete && r.accepted && r.summary.views.cumulative.files,'开发缺少验收依据')
          evidence(item,'developed',a.finished || c.updated,'开发步骤完成，这版变更已验收',{...ref,artifact:r.id})
        }
      } else if (code && c.status==='succeeded') throw new Error('缺少成果')
      if (['test','review'].includes(s.kind)) quality(db,item,rows,s,a,ref,qualityById)
      if (a.job && activeSteps.includes(c.status)) {
        const live=db.one(`SELECT j.status,j.stop,r.link,ms.offline,d.connection,
          (SELECT min(q.expires) FROM session_requests q WHERE q.turn=t.id AND q.run_id=t.run_id AND q.status='pending' AND q.expires>?) pending
          FROM jobs j LEFT JOIN job_dispatch d ON j.id=d.job LEFT JOIN runner_runs r ON j.id=r.job LEFT JOIN session_turns t ON t.job=j.id
          LEFT JOIN managed_sessions ms ON ms.id=t.session WHERE j.id=?`,Date.now(),a.job)
        if (live?.status==='unverified' || live?.offline || live?.connection==='lost' ||
          ['stale','unknown','lost'].includes(live?.link)) item.unverifiedStep=c.step
        else if (live?.pending && live.status==='running' && !live.stop) {
          item.requestStep=c.step
          item.expires=Math.min(item.expires || Infinity,live.pending)
        }
      }
      if (a.status==='succeeded' && ['analysis','summary','approval'].includes(s.kind))
        evidence(item,'step',a.finished || c.updated,({analysis:'只读分析已返回',summary:'汇总步骤已返回',approval:'已记录人工决定'})[s.kind],ref)
    }
    if (c.status==='failed' || c.status==='blocked') evidence(item,'failure',c.updated,c.status==='failed'?'步骤失败':'步骤受阻',ref)
    if (Object.hasOwn(waiting,c.status)) evidence(item,'waiting',c.updated,waiting[c.status],ref)
    if (activeSteps.includes(c.status)) evidence(item,'stepActive',c.updated,c.status==='unverified'?'执行状态待核实':'步骤进行中',ref)
  }
  item.needsVerify=!item.simulated && [...codes].some(id=>!qualityById.tested.has(id))
  item.needsReview=!item.simulated && [...codes].some(id=>!qualityById.reviewed.has(id) || qualityById.changes.has(id))
  const uncertain=visible.find(c=>c.status==='unverified' || c.step===item.unverifiedStep)
  const bad=visible.find(c=>['blocked','failed'].includes(c.status))
  const confirm=visible.find(c=>Object.hasOwn(waiting,c.status) || c.step===item.requestStep)
  const running=visible.find(c=>activeSteps.includes(c.status))
  const focus=uncertain || bad || confirm || running
  if (focus) {
    item.step=focus.step
    item.stepStatus=focus.status
    item.dependents=visible.filter(c=>c.status==='waiting_dependencies' && v.workflow.steps[c.position].dependsOn.includes(focus.step))
      .map(c=>c.step)
  }
  item.needsApproval=!!confirm || ['draft','awaiting_review','approved','awaiting_acceptance'].includes(m.status)
  item.inFlight=!!running && !uncertain
  if (uncertain) return ['unverified','尚未核实停止或连接状态，请先检查原执行。']
  if (bad) return ['blocked',item.testFailed?'受控测试未通过，先核对退出码和测试报告。':
    item.reviewChanges?'审查发现待解决的问题，请核对意见。':'步骤失败或受阻，请查看原因与恢复选项。']
  if (confirm) return ['confirm',confirm.step===item.requestStep?'原生会话等待你的决定。':waiting[confirm.status]+'。']
}

function workflowItem(db,ctx,id,at) {
  const item={id,key:'mission:'+id,kind:'mission',spaces:[],title:'超级任务',at,currentAt:at,facts:[],tools:[]}
  try {
    const m=missionRow(db,id)
    const all=m.spec.scope.spaces
    item.spaces=all.filter(s=>!ctx.ids || ctx.ids.includes(s))
    if (!item.spaces.length) return
    item.partial=item.spaces.length!==all.length
    if (!item.partial) item.title=shortTitle(m.title)
    else item.title='跨项目目标 · 仅列所选项目'
    Object.assign(item,{revision:m.revision,status:m.status,currentAt:m.updated,simulated:!!m.simulated,draft:m.status==='draft'})
    const v=m.revision?versionRow(db,m):null
    const rows=v?stepRows(db,m):[]
    check(!v || v.workflow.steps.length===rows.length,'缺少步骤')
    const report=acceptedReport(db,m,v,rows)
    evidence(item,'goal',m.created,'建立目标')
    if (v) evidence(item,'plan',v.created,'当前计划第 '+m.revision+' 版',{revision:m.revision})
    const focus=inspectSteps(db,item,m,v,rows)
    if (!item.partial && !ctx.current) {
      const recent=db.one(`SELECT seq,revision,created,step FROM mission_events WHERE mission=? AND created>=? AND created<?
        ORDER BY seq DESC LIMIT 1`,id,ctx.range.start,ctx.range.end)
      if (recent) evidence(item,'timeline',recent.created,recent.revision===m.revision?'目标时间线有更新':'旧版时间线，仅作追溯',
        {eventSeq:recent.seq,revision:recent.revision,step:recent.step})
    }
    if (report) {
      item.completedAt=m.simulated?undefined:m.accepted
      evidence(item,m.simulated?'demo':'final',m.accepted,m.simulated?'演示验收':'用户已最终验收本版目标',{revision:m.revision})
      return mark(item,m.simulated?'archived':'completed',m.simulated?'演示流程已结束。':'已最终验收，请在交付报告核对范围和未覆盖的风险。')
    }
    if (['cancelled','archived'].includes(m.status)) return mark(item,'cancelled','目标已取消，没有最终验收。')
    if (focus) return mark(item,...focus)
    if (m.status==='paused') return mark(item,'blocked',stages.paused)
    if (item.needsApproval) return mark(item,'confirm',stages[m.status])
    if (m.status==='running' && item.needsVerify) return mark(item,'verify','开发已有成果，未见本版通过受控测试。')
    if (m.status==='running' && item.needsReview) return mark(item,'review','已有开发成果，未见对应版本通过独立审查。')
    return mark(item,'running',stages[m.status] || '请打开原计划确认当前步骤。')
  } catch {
    if (ctx.ids && !item.spaces.length) return
    return issue(item)
  }
}
export function workflowItems(db,ctx,missions) {
  const items=[]
  for (const [id,at] of missions) {
    const item=workflowItem(db,ctx,id,at)
    if (!item) continue
    if (!ctx.current && item.partial) {
      const times=item.facts.filter(f=>during(ctx.range,f.at)).map(f=>f.at)
      if (!times.length) continue
      item.at=Math.max(...times)
    }
    items.push(item)
  }
  return items
}
