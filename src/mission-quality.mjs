import { check, clean, line, now, redact } from './common.mjs'
import { artifactRow, environmentRow } from './environment-ledger.mjs'
import { stamp, validPath, sensitivePath } from './environment-fs.mjs'
import { executionRecord } from './records.mjs'
import { fields, parseDocument, readOnly, producesCode, safeText } from './workflows.mjs'
import { incoming, visibleAnswer } from './handoffs.mjs'
import { progress, reviewFor, verificationFor } from './mission-ledger.mjs'

export const reviewFormat='仅输出一份 JSON。verdict 只能为 pass 或 changes。阻塞项或未解决问题必须选 changes。'+
  '格式 {"summary":"审查范围和结论","verdict":"pass","findings":[],"unresolvedQuestions":[]}。'+
  'findings 每项格式 {"severity":"blocking 或 suggestion","file":"相对文件名","location":"位置","evidence":"依据","suggestion":"建议"}。'
export function parseReview(value) {
  const r=fields(parseDocument(value,32000),['summary','verdict','findings','unresolvedQuestions'],'审查结果')
  const summary=safeText(r.summary,'审查结论',1600)
  check(['pass','changes'].includes(r.verdict) && Array.isArray(r.findings) && r.findings.length<=24 &&
    Array.isArray(r.unresolvedQuestions) && r.unresolvedQuestions.length<=12,'审查结果格式或数量无效')
  const findings=r.findings.map(f=>{
    fields(f,['severity','file','location','evidence','suggestion'],'审查发现')
    check(['blocking','suggestion'].includes(f.severity) && validPath(f.file) && !sensitivePath(f.file),'审查等级或文件路径无效')
    for (const k of ['file','location','evidence','suggestion']) safeText(f[k],'审查发现',k==='file'?360:800)
    return f
  })
  const unresolvedQuestions=r.unresolvedQuestions.map(q=>safeText(q,'未解决问题',400))
  const blocking=findings.some(f=>f.severity==='blocking')
  check(r.verdict!=='pass' || !blocking && !unresolvedQuestions.length,'审查结论与阻塞项矛盾，需要人工核实')
  check(r.verdict!=='changes' || blocking || unresolvedQuestions.length,'缺少要求修改的具体依据')
  return {summary,verdict:r.verdict,findings,unresolvedQuestions}
}
export function failureKind(reason='') {
  for (const [code,regex] of [
    ['test',/测试未通过|复现未达到预期|缺少指定测试报告/],['review',/审查要求修改/],
    ['identity',/身份|替换|实例|节点登记|配置.*变化/],['permission',/授权|审批|权限|策略/],
    ['unknown',/待核实|结果未知|现场未|停止依据/],['timeout',/超时/],['budget',/预算|次数上限/],
    ['offline',/离线|未连接|连接失败|断线/],['rate_limit',/限流|429|rate limit/i],
    ['auth',/凭据|认证|登录|401/],['service',/服务不可用|模型服务|503/],['denied',/拒绝|取消/],
    ['version',/基线|文件清单|摘要|冲突|过期|同一文件/],['handoff',/交接|传输|接收/],
    ['artifact',/成果|归档/],['protocol',/协议|审查|格式|JSON/],
    ['environment',/环境|Docker|副本|磁盘/],
  ]) if (regex.test(reason)) return code
  return 'execution'
}
function verification(db,s,a,job,e,dispatch,result) {
  const proof=db.one("SELECT proof FROM runner_runs WHERE job=? AND link='closed' AND run_id=?",job.id,a.run_id)
  const remote=proof?.proof && JSON.parse(proof.proof)
  const observation=a.observation && JSON.parse(a.observation)
  const code=remote?remote.exitCode:observation?.exitCode
  const record=executionRecord(db,'job',a.job)
  const verified=Number.isInteger(code) && !!dispatch.dispatched && !!dispatch.released &&
    (remote?dispatch.basis==='runner_exit' && remote.groupStopped && !remote.signal && !['expired','timeout'].includes(remote.issue):
      ['local_exit','target_exit'].includes(dispatch.basis)) &&
    (code===0?job.status==='succeeded':job.status==='failed') && !record?.issue && !job.stop
  const inputs=incoming(db,a.id).filter(h=>h.artifact)
  const reports=result.summary.reports
  const missing=(e.plan.reports ?? []).filter(path=>!reports.some(r=>r.name===path))
  const matched=verified && code===s.expect && !missing.length
  const evidence={attempt:a.id,job:job.id,runId:a.run_id,program:s.agent,adapter:e.plan.adapter?.digest ?? null,
    node:e.plan.node,instance:e.instance,environment:e.id,physical:e.physical,container:e.resources.containerId ?? null,
    input:a.input_seal,tree:e.resources.receipt.tree,artifacts:inputs.map(h=>({id:h.artifact,sha256:h.scope.sha256,tree:h.scope.tree})),
    started:record?.started,finished:record?.finished,exitCode:code ?? null,expected:s.expect,basis:db.demo?'demo':dispatch.basis,
    output:clean(redact(observation?.output ?? job.result),4000),reports,missing,reliable:verified && !db.demo,
    dispatched:dispatch.dispatched,released:dispatch.released,matched,passed:matched && code===0,simulated:!!db.demo}
  db.run('INSERT OR IGNORE INTO verification_records VALUES(?,?,?,?)',a.id,JSON.stringify(evidence),stamp(evidence),now())
  const saved=verificationFor(db,a.id)
  check(stamp(saved)===stamp(evidence),'同一次验证出现互相矛盾的证据')
  check(verified,'没有可信的程序退出及停止依据，不能认定测试通过')
  check(!missing.length,'缺少指定测试报告，请核实环境和输出路径')
  return saved
}
export function evaluateJob(db,m,c,s,a) {
  const job=db.job(a.job)
  if (job.status==='queued') return progress(db,m,c,'queued')
  if (db.demo && job.status==='running' && s.demoNode && db.get('demoMission:'+m.id)?.offline)
    return progress(db,m,c,'unverified','演示机器已断线，保留同一次执行。点「恢复连接」继续。')
  if (job.status==='running') return progress(db,m,c,'running')
  if (job.status==='unverified') return progress(db,m,c,'unverified','执行停止待核实，原环境仍受保护','执行停止待核实')
  const d=db.one('SELECT * FROM job_dispatch WHERE job=?',a.job)
  const e=environmentRow(db,a.environment)
  const failed=reason=>progress(db,m,c,'failed',reason,s.kind==='test'?'测试发现问题':'超级任务需要处理')
  if (!d?.released || !d.basis) return progress(db,m,c,'unverified','等待执行停止依据')
  if (['collecting','stopping','running'].includes(e.phase)) return progress(db,m,c,'verifying','等待成果收集')
  if (e.current_run || ['unknown','collection_failed'].includes(e.phase)) return progress(db,m,c,'unverified',
    e.error || '成果收集待核实，请检查原副本','成果收集待核实')
  if (!['local_exit','target_exit','runner_exit'].includes(d.basis) || !a.run_id || !d.dispatched)
    return failed(job.error || '未获得可用的执行及停止依据')
  const row=db.one('SELECT id FROM artifacts WHERE environment=? AND job=? AND run_id=?',a.environment,a.job,a.run_id)
  if (!row) return failed('缺少与本次执行匹配的成果')
  const result=artifactRow(db,row.id)
  check(result.run_id===a.run_id && (!a.artifact || a.artifact===row.id),'归档版本与执行不符')
  if (!a.artifact) db.run('UPDATE step_attempts SET artifact=? WHERE id=?',row.id,a.id)
  check(result.summary.complete,'成果清单包含未收录的变更，请检查原环境')
  if (s.kind==='test') {
    const fact=verification(db,s,a,job,e,d,result)
    if (!fact.matched && s.observe && fact.exitCode===1)
      return progress(db,m,c,'succeeded','对比结果已收集，测试未通过（退出码 1）')
    if (!fact.matched) return failed((s.expect?'复现未达到预期':'测试未通过')+'，退出码 '+fact.exitCode+'。'+line(fact.output,160))
  } else {
    if (job.status!=='succeeded') return failed(job.error || '执行未完成 · '+job.status)
    if (readOnly(s)) check(result.summary.tree===e.resources.receipt?.tree &&
      (e.plan.mode!=='worktree' || result.summary.head===e.plan.source.revision) &&
      !result.summary.views.index && !result.summary.views.committed,'只读步骤改变了输入，不能沿用本次结论')
    if (s.kind==='review') {
      const review=parseReview(visibleAnswer(db,a))
      db.run('INSERT OR IGNORE INTO review_records VALUES(?,?,?,?)',a.id,JSON.stringify(review),stamp(review),now())
      check(stamp(reviewFor(db,a.id))===stamp(review),'审查记录不一致')
      if (review.verdict!=='pass' && s.observe)
        return progress(db,m,c,'succeeded','审查意见已收集，存在阻塞问题或未解决问题')
      if (review.verdict!=='pass') return failed('审查要求修改 · '+review.summary)
    }
    if (producesCode(s)) {
      const view=result.summary.views.cumulative
      check(view.files && view.sha256,'没有产生有效代码变更')
      if (a.previous) {
        const prev=db.one('SELECT artifact FROM step_attempts WHERE id=?',a.previous)
        if (prev?.artifact) check(artifactRow(db,prev.artifact).summary.views.cumulative.sha256!==view.sha256,
          '返工未产生新变化，已停止自动推进')
      }
      if (!result.accepted) return progress(db,m,c,'awaiting_artifact','请检查并验收指定的累计成果','有成果等待验收')
    }
  }
  progress(db,m,c,'succeeded')
}
