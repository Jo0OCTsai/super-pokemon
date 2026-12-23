import { check, clean, now, redact } from './common.mjs'
import { environmentRow, artifactRow } from './environment-ledger.mjs'
import { stamp, sensitivePath } from './environment-fs.mjs'
import { archiveInput } from './environment-provider.mjs'
import { artifactManifest } from './artifact-store.mjs'
import { compareResults } from './mission-comparison.mjs'
import { checkReceipts, incoming, visibleAnswer } from './handoffs.mjs'
import { machineStep } from './workflows.mjs'
import { missionRow, sealedReport, versionRow, stepRows, reviewFor, verificationFor, validateOutput } from './mission-ledger.mjs'

// Harnesses report different windows (last message, round, context). Give
// the user the latest measured counters without adding unrelated windows.
function latestUsage(db,id) {
  if (!id) return null
  const row=db.one("SELECT seq,metadata FROM execution_events WHERE run_id=? AND type='usage_updated' ORDER BY seq DESC LIMIT 1",id)
  if (!row?.metadata) return null
  let usage
  try { usage=JSON.parse(row.metadata) } catch { return null }
  const sample={}
  for (const field of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','contextTokens','contextWindow']) {
    const n=usage?.[field]
    if (Number.isSafeInteger(n) && n>=0) sample[field]=n
  }
  return Object.keys(sample).length?{seq:row.seq,...sample}:null
}
function changedPaths(db,r,env) {
  // Never turn a report query into an implicit Runner transfer. Keep the
  // immutable manifest digest in all cases and bound the local preview.
  if (env.plan.transport==='runner') return {paths:null,pathNote:'文件清单保留在来源节点，需要时单独查看'}
  if (r.summary.views.cumulative.files>128) return {paths:null,pathNote:'大型清单请在成果页查看'}
  try {
    const rows=artifactManifest(archiveInput(db,r))
    check(rows.length===r.summary.views.cumulative.files,'文件数量不符')
    const display=name=>sensitivePath(name)?'已隐藏':clean(redact(name),240)
    const paths=rows.slice(0,16).map(f=>({name:display(f.name),from:f.from?display(f.from):null,status:f.status}))
    return {paths,pathNote:rows.length>paths.length?'仅列出前 16 个文件':''}
  } catch {
    return {paths:null,pathNote:'文件清单暂不可读，请核实原归档',unavailable:true}
  }
}
export function attemptDetails(db,a,detail=true,report=false) {
  const job=a.job && db.job(a.job)
  const dispatch=a.job && db.one('SELECT dispatched,released,basis FROM job_dispatch WHERE job=?',a.job)
  const env=a.environment && db.one('SELECT id FROM environments WHERE id=?',a.environment) && environmentRow(db,a.environment)
  const r=a.artifact && artifactRow(db,a.artifact)
  const code=r && {id:r.id,tree:r.summary.tree,complete:r.summary.complete,accepted:r.accepted,...r.summary.views.cumulative}
  if (report && detail && code && env && ['implementation','integration','artifact'].includes(a.kind))
    Object.assign(code,changedPaths(db,r,env))
  const evidence=verificationFor(db,a.id),review=reviewFor(db,a.id)
  const inputs=incoming(db,a.id).map(h=>({id:h.id,source:h.scope.source.step,kind:h.kind,status:h.status,
    artifact:h.artifact,report:h.scope.report,sha256:h.scope.sha256,tree:h.receipt?.tree}))
  const {observation,instruction,...row}=a
  return {...row,agent:env?.agent,node:env?.plan.node,instance:env?.instance,workspace:env?.space,copy:env?.plan.mode,
    started:job?.started,dispatch,code,inputs,review,evidence,usage:latestUsage(db,a.run_id),retained:!!env?.retained,cleanup:env?.cleanup,
    ...(detail?{instruction,answer:a.kind==='test' || a.kind==='review' || !job?null:clean(redact(visibleAnswer(db,a)),1400)}:{})}
}
export function verifyReportAttempt(db,a,saved) {
  validateOutput(db,a)
  if (machineStep(a)) {
    check(a.job && a.run_id && a.artifact,'执行记录不完整，请核实原任务')
    checkReceipts(db,a)
  }
  if (!saved) return
  // Compare only durable facts. Retention, cleanup and usage samples can
  // change independently while the user is inspecting the final report.
  const keys=['id','revision','step','kind','status','job','run_id','environment','artifact','session','turn','input_seal']
  check(keys.every(k=>a[k]===saved[k]) && stamp(verificationFor(db,a.id))===stamp(saved.evidence) &&
    stamp(reviewFor(db,a.id))===stamp(saved.review),'执行记录、实测证据或审查结论与交付报告不符')
  if (a.artifact) {
    const r=artifactRow(db,a.artifact)
    check(saved.code?.id===r.id && saved.code.tree===r.summary.tree &&
      saved.code.sha256===r.summary.views.cumulative.sha256 && saved.code.manifest===r.summary.views.cumulative.manifest,
      '成果版本与交付报告不符')
  }
}
export function buildReport(db,m,v) {
  const steps=stepRows(db,m).map(c=>{
    const s=v.workflow.steps[c.position]
    check(s.id===c.step,'工作流步骤不匹配')
    return {id:c.step,title:s.title,kind:s.kind,status:c.status,reason:c.reason,decision:c.decision,attempt:c.attempt,acceptance:s.acceptance}
  })
  const used=new Set(steps.map(s=>s.attempt))
  const attempts=db.many('SELECT * FROM step_attempts WHERE mission=? ORDER BY created,rowid',m.id)
    .map(a=>{
      const current=used.has(a.id)
      if (current && a.status==='succeeded') verifyReportAttempt(db,a)
      return {...attemptDetails(db,a,current,true),current}
    })
  const active=attempts.filter(a=>a.current)
  const comparison=compareResults(v,steps.map((s,position)=>({...s,position,step:s.id,current:active.find(a=>a.id===s.attempt)})))
  const corrections=db.many('SELECT * FROM rework_records WHERE mission=? ORDER BY created',m.id)
  const unfinished=steps.filter(s=>!['succeeded','skipped'].includes(s.status))
  const risks=[]
  if (db.demo) risks.push('演示数据，未启动真实程序或访问节点。')
  if (!active.some(a=>a.evidence?.passed && a.evidence.expected===0)) risks.push('没有通过的受控测试。')
  if (!active.some(a=>a.review)) risks.push('没有独立审查结论。')
  for (const g of comparison.groups) {
    if (g.decision==='均不采用') risks.push('用户选择不采用任何候选方案。')
    else if (g.decision && !g.options.find(o=>o.decision)?.test?.passed) risks.push('所选方案没有通过受控测试。')
  }
  for (const g of comparison.reviews) if (g.disagreement) risks.push('同一成果存在不同的审查结论。')
  for (const a of active) {
    if (a.code?.unavailable) risks.push(a.step+' · '+a.code.pathNote)
    if (a.reason) risks.push(a.step+' · '+a.reason)
    if (a.review?.findings.length) risks.push(a.step+' 有 '+a.review.findings.length+' 条审查意见需要核实。')
    if (a.code && ['implementation','integration','artifact'].includes(a.kind) &&
      !active.some(b=>b.evidence?.passed && b.evidence.expected===0 && b.evidence.artifacts.some(r=>r.id===a.code.id)))
      risks.push(a.step+' 的代码版本没有直接通过受控测试。')
  }
  return {mission:m.id,revision:v.revision,seal:v.seal,title:m.title,goal:m.goal,context:m.spec.context,
    acceptance:m.spec.acceptance,created:m.created,started:m.started,generated:now(),simulated:!!db.demo,
    agents:[...new Set(attempts.map(a=>a.agent).filter(Boolean))],nodes:[...new Set(attempts.map(a=>a.node).filter(Boolean))],
    steps,attempts,comparison,corrections,unfinished:unfinished.map(s=>s.id),reworks:m.reworks,risks,usage:{tokens:null,cost:null},
    actions:['核实代码差异、测试范围和审查意见，选择要采用的版本。','请自行集成需要的成果，工作台不会提交或推送。','按需保留或分步回收独立环境。']}
}
const literal=v=>String(v ?? '').replace(/[\\\x60*_{}\[\]()<>#!|~]/g,'\\$&').replace(/\n/g,'\n    ')
const bullet=xs=>xs.length?xs.map(x=>'- '+literal(x)).join('\n'):'无'
export function reportMarkdown(r) {
  const out=['# '+literal(r.title),'','超级任务 '+r.mission+' · 计划 v'+r.revision+(r.simulated?' · 隔离演示':''),
    '','报告生成时间 '+new Date(r.generated).toISOString()+'。环境状态为生成时快照。','',literal(r.goal),literal(r.context),'','## 验收条件',bullet(r.acceptance),'','## 完成情况',
    ...r.steps.map(s=>'- '+literal(s.title)+' · '+s.status+(s.decision?' · 用户选择 '+literal(s.decision):'')),
    '','未完成步骤 '+(r.unfinished.join('、') || '无'),'','## 执行与交付记录',
    '共返工 '+r.reworks+' 次。总 Token 和费用未知。']
  for (const g of r.comparison.groups) {
    out.push('','## 方案对比','共同基线 '+g.revision,'用户选择 '+literal(g.decision || '尚未选择'))
    for (const o of g.options) out.push('- '+literal(o.id+' · '+o.agent+' · '+(o.files ?? '待核实')+' 个文件 · '+
      (o.test?'退出码 '+o.test.exit+(o.test.passed?' 通过':' 未通过'):'未验证')+' · '+(o.artifact || '暂无成果')+
      (o.started && o.finished?' · 实现耗时 '+Math.max(0,Math.round((o.finished-o.started)/1000))+' 秒':'')+
      (o.usage?' · 最近用量事件 '+JSON.stringify(o.usage):' · 未报告用量')))
  }
  for (const g of r.comparison.reviews.filter(g=>g.opinions.length>1)) {
    out.push('','## 同一成果的审查意见',g.artifact+(g.disagreement?' · 存在分歧':' · 结论一致'))
    for (const p of g.positions.filter(p=>p.overlap)) out.push('- '+literal(p.file+' · '+p.location+
      ' 有多份意见，'+(p.disagreement?'严重程度不同':'请确认是否为重复项')))
  }
  for (const c of r.corrections) out.push('',(c.automatic?'受限自主返工':'用户批准返工')+' · '+c.artifact+' · 依据 '+c.evaluation,'',literal(c.instruction))
  for (const a of r.attempts) {
    out.push('','### '+a.step+' · v'+a.revision+' · 第 '+a.ordinal+' 次'+(a.current?'':'（历史，不能用于当前验收）'),
      '',[a.agent,a.node,a.copy,a.status,a.job?'任务 #'+a.job:'',a.dispatch?.basis].filter(Boolean).join(' · '))
    if (a.run_id) out.push('','运行 '+a.run_id)
    if (a.usage) out.push('','此尝试最近一次用量事件（非总量） '+literal(JSON.stringify(a.usage)))
    if (a.started && a.finished) out.push('','执行至结算 '+Math.max(0,Math.round((a.finished-a.started)/1000))+' 秒')
    if (a.reason) out.push('',literal(a.reason))
    for (const i of a.inputs) out.push('','交接 '+i.id+' · '+i.source+' · '+i.kind+(i.report?' '+literal(i.report):'')+' · '+i.status+' · SHA-256 '+i.sha256)
    const c=a.code
    if (c) out.push('','成果 '+c.id+' · '+(c.accepted?'已验收':'未验收')+' · '+c.files+' 个文件，+'+c.added+' / −'+c.removed,
      '','Git 树 '+c.tree+' · 累计补丁 SHA-256 '+(c.sha256 || '缺失')+' · 清单 '+c.manifest)
    if (c?.paths?.length) out.push('',bullet(c.paths.map(p=>p.status+'  '+(p.from?p.from+' → ':'')+p.name)))
    if (c?.pathNote) out.push('',literal(c.pathNote))
    if (a.answer) out.push('','Agent 可见结论（供参考）','',literal(a.answer))
    const e=a.evidence
    if (e) {
      out.push('',e.simulated?'演示测试记录':'受控程序实测',literal(e.program)+' · 预期退出码 '+e.expected+' · 实际 '+
        (e.exitCode ?? '未知')+' · '+(e.matched?(e.expected?'已复现':'通过'):'未通过')+' · 输入树 '+e.tree,
        '',literal(e.output || '无可用标准输出'))
      if (e.adapter) out.push('','验证程序配置摘要 '+e.adapter)
      if (e.started && e.finished) out.push('','执行时间 '+new Date(e.started).toISOString()+' 至 '+new Date(e.finished).toISOString())
      for (const t of e.reports) out.push('','程序附件（仅供参考） '+literal(t.name)+' · '+t.sha256)
    }
    if (a.review) {
      out.push('','Agent 审查（供参考） · '+a.review.verdict,'',literal(a.review.summary))
      for (const f of a.review.findings) out.push('- '+literal([f.severity,f.file,f.location,f.evidence,f.suggestion].join(' · ')))
      if (a.review.unresolvedQuestions.length) out.push('',bullet(a.review.unresolvedQuestions))
    }
    if (a.environment) out.push('','环境 '+a.environment+' · '+(a.retained?'保留':a.cleanup==='cleaned'?'已回收':'待处理'))
  }
  return [...out,'','## 风险与待核实项',bullet(r.risks),'','## 下一步',bullet(r.actions),''].join('\n')
}
export function missionReport(db,id) {
  return db.read(()=>{
    const m=missionRow(db,id)
    check(m.revision,'请先保存工作流计划，再生成报告')
    const v=versionRow(db,m)
    const report=m.report?sealedReport(m):buildReport(db,m,v)
    check(v.seal===report.seal,'交付报告与计划版本不一致')
    // Current local ledger data is intentionally outside the immutable
    // acceptance digest. Never contact a node or read its files on display.
    const resources=db.many('SELECT id FROM environments WHERE id IN (SELECT environment FROM step_attempts '+
      'WHERE mission=? AND environment IS NOT NULL) ORDER BY created,id',id).map(({id})=>{
      try {
        const {space,agent,phase,retained,cleanup,updated,plan,resources:r}=environmentRow(db,id)
        const pending=r.discarded?0:db.one('SELECT count(*) n FROM artifacts WHERE environment=? AND accepted IS NULL',id).n
        return {id,space,agent,phase,retained,cleanup,updated,pending,node:plan.node,profileKept:!!r.profileId && !r.profileRemoved,
          neverCreated:!!r.neverCreated,externalRemoval:!!r.externalRemoval}
      } catch { return {id,phase:'unknown',invalid:true} }
    })
    return {report,digest:stamp(report),markdown:reportMarkdown(report),accepted:m.accepted,resources}
  })
}
