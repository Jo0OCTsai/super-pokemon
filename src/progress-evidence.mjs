import { check, line, redact } from './common.mjs'
import { stamp } from './environment-fs.mjs'
import { artifactRow, environmentRow, trusted } from './environment-ledger.mjs'
import { jobSummaries, otherRecords } from './progress-activity.mjs'
import { runnerStatus } from './runner-sync.mjs'

export const progressLabels={
  completed:'已完成',running:'进行中',verify:'待验证',review:'待审查',confirm:'待确认',blocked:'受阻',
  cancelled:'已取消',unverified:'执行状态待核实',activity:'有活动，具体进展未知',insufficient:'暂无足够信息',
  returned:'结果待核对',knowledge:'已确认项目知识',archived:'已归档',record:'记录待核实',
}
export function evidence(item,kind,at,text,source={}) {
  if (Number.isSafeInteger(at) && at>0) item.facts.push({kind,at,text,...source})
}
export const during=(range,at)=>at>=range.start && at<range.end
export function shortTitle(text) {
  return line(redact(text),80).replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/ig,'[标识已隐藏]')
}
export function mark(item,state,reason) {
  item.state=state
  item.label=progressLabels[state]
  item.reason=reason
  item.open=['confirm','blocked','review','verify','running','record','unverified'].includes(state)
  item.needsApproval=state==='confirm' || !!item.needsApproval
  return item
}
export function issue(item) {
  // A partially inspected ledger must not remain in any evidence filter.
  for (const key of ['completedAt','canConfirm','testFailed','reviewChanges','needsVerify','needsReview',
    'artifactPending','needsApproval','inFlight','dependents','expires']) delete item[key]
  item.facts=[]
  return mark(item,'record','记录或版本缺少可核对的依据，请先查看原始记录。')
}
export function artifactFacts(db,item,id,{job,runId,space,environment,change=true,...ref}={}) {
  const r=artifactRow(db,id),e=environmentRow(db,r.environment)
  check((!space || e.space===space) && (!environment || environment===e.id) && (!job || r.job===job) &&
    (!runId || runId===r.run_id),'来源与成果不一致')
  const v=r.summary.views.cumulative
  const source={space:e.space,job,runId,artifact:id,environment:e.id,digest:v.sha256,files:v.files,...ref}
  const count=Number(v.files)
  check(Number.isSafeInteger(count) && count>=0 && (!count || v.sha256),'成果摘要不完整')
  // A verifier or reviewer starts with the author's input tree. Its own
  // archive can describe exactly the same patch and is only a trace.
  evidence(item,change?'artifact':'executionArchive',r.created,(change?'累计归档':'执行快照（可含输入变更）')+' · '+count+' 个文件'+
    (r.summary.complete?'':' · 清单不完整'),source)
  if (change) {
    if (r.accepted && r.summary.complete) evidence(item,'accepted',r.accepted,'已验收这版成果',source)
    item.hasChange ||= count>0
    item.artifactPending ||= !r.accepted || !r.summary.complete
  }
  return r
}

const exited=j=>j.status==='succeeded' && !j.simulated && !j.demoTurn &&
  (!j.runId || j.runStatus==='succeeded' && !!j.runEnd) &&
  j.released>=j.dispatched && !!j.dispatched && j.outcome==='succeeded' && !['lost','unknown','interrupted'].includes(j.connection) &&
  (!j.runnerRun && ['local_exit','target_exit'].includes(j.basis) || j.basis==='runner_exit' && j.proof && j.link==='closed' &&
    (!j.runId || j.runnerRun===j.runId)) && !j.issue && !j.stop
function validateStop(db,j) {
  if (j?.basis==='runner_exit') {
    const run=runnerStatus(db,j.id)
    j.proof=!!(run?.link==='closed' && run.proof?.groupStopped && run.runId===j.runnerRun)
  }
}
const canConfirm=j=>exited(j) && !j.simulated && j.answered && !j.session && j.origin!=='session.turn' &&
  j.origin!=='mission.step' && j.feedback!=='revise' && !!j.space
function confirmationSeal(db,id) {
  // Feedback ("useful") is not part of the outcome. The checked result, scope,
  // execution and release receipt are. A replacement must be checked afresh.
  const row=db.one(`SELECT j.id,j.space,j.agent,j.origin,j.prompt,j.result,j.status,j.environment,j.plan,
    d.dispatched,d.outcome,d.released,d.basis
    FROM jobs j JOIN job_dispatch d ON d.job=j.id
    WHERE j.id=?`,id)
  return row && stamp(row)
}
function checkableResult(db,job) {
  if (db.demo) return
  const [j]=jobSummaries(db,new Map([[job,{job}]]))
  validateStop(db,j)
  if (!j || !canConfirm(j) || db.one('SELECT 1 FROM step_attempts WHERE job=?',job) ||
    db.one(`SELECT 1 FROM jobs c JOIN job_routes r ON r.job=c.id WHERE c.parent=? AND c.space=?
      AND json_valid(r.recommendation) AND json_extract(r.recommendation,'$.kind')='retry'`,job,j.space)) return
  return j
}
export function resultCheckStatus(db,job) {
  const j=checkableResult(db,job)
  return j?{confirmed:!!j.seal && j.seal===confirmationSeal(db,job)}:null
}
export function confirmProgress(db,{job,seal,decision}={}) {
  trusted()
  check(Number.isSafeInteger(job) && job>0 && !db.demo,'请选择实际任务')
  return db.tx(()=>{
    const j=check(checkableResult(db,job),'任务或结果已变化，请重新打开核对')
    const expected=confirmationSeal(db,job)
    if (decision===undefined) {
      const {prompt,result}=db.one('SELECT prompt,result FROM jobs WHERE id=?',job)
      return {seal:expected,job,space:j.space,title:shortTitle(j.title),prompt:redact(prompt),result:redact(result),confirmed:j.seal===expected}
    }
    check(expected && expected===seal && ['accept','undo'].includes(decision),'原结果已变化，请重新核对')
    if (decision==='undo') {
      check(j.seal===seal,'核对记录已变化')
      db.run('DELETE FROM progress_confirmations WHERE job=?',job)
    } else if (j.seal!==expected) {
      db.run(`INSERT INTO progress_confirmations(job,seal,confirmed) VALUES(?,?,?)
        ON CONFLICT(job) DO UPDATE SET seal=excluded.seal,confirmed=excluded.confirmed`,job,seal,Date.now())
    }
    return {job,confirmed:decision==='accept'}
  })
}

function actionFacts(item,j,actions,ref) {
  if (!j.runId) return
  for (const e of actions.all(j.runId)) {
    const source={...ref,seq:e.seq}
    if (e.type==='file_changed' || ['edit','write'].includes(e.action) && e.status==='completed') {
      item.reportedChange=true
      evidence(item,'edit',e.timestamp,'工具报告文件变更，需核对差异',source)
    } else if (e.action==='test') {
      evidence(item,'toolTest',e.timestamp,e.status==='failed'?'工具报告测试命令失败，未独立验证':'记录到测试命令，无法确认测试通过',source)
      if (e.status==='failed') item.reportedFailure=true
    }
  }
}
function assessJob(db,ctx,g,j,actions,earlierEdits) {
  const session=g.kind==='session'
  validateStop(db,j)
  const item={...g,spaces:j.space?[j.space]:[],status:j.status,title:session?shortTitle(j.sessionTitle):shortTitle(j.title),
    currentAt:Math.max(j.confirmed || 0,j.lastEvent || 0,j.reported || 0,j.released || 0,j.finished || 0,j.updated),
    simulated:!!(db.demo || j.simulated || j.demoTurn),tools:j.dispatched && j.agent?[j.agent]:[],agent:j.agent,
    environment:j.environment,origin:j.origin,session:j.session,lifecycle:j.lifecycle,facts:[]}
  const ref={job:j.id,runId:j.runId,runNumber:j.runNumber,session:j.session,position:j.position,space:j.space}
  if (session && (!j.session || j.session!==g.id || j.turnRun && j.runId && j.turnRun!==j.runId)) return issue(item)
  const end=j.finished || j.runEnd || j.released
  for (const row of g.history) if (row.job!==j.id) {
    evidence(item,'history',row.at,session?'本期间有会话轮次，当前状态见最新轮次':'旧尝试 · 已有后续重试',{...row,session:j.session})
  }
  delete item.history
  evidence(item,'created',j.created,session?'发起第 '+j.position+' 轮':'登记任务',ref)
  evidence(item,'queued',j.queued,'进入队列',ref)
  evidence(item,'started',j.dispatched,'已派发执行',ref)
  if (j.answered && end) evidence(item,'answer',end,'已有返回结果，内容需核对',ref)
  if (!item.simulated && exited(j)) evidence(item,'exit',j.released,'程序正常结束，有停止依据',ref)
  else if (j.status==='succeeded' && !item.simulated) evidence(item,'legacy',end,'记录为成功，无法单独核实程序退出',ref)
  else if (j.status==='failed' || j.status==='interrupted') evidence(item,'failure',end || j.updated,
    j.status==='interrupted'?'执行中断':'执行失败',ref)
  else if (j.status==='cancelled') evidence(item,'cancelled',end || j.updated,'已取消',ref)
  if (j.claims) evidence(item,'claims',j.recorded,'回答引用 '+j.claims+' 处文件线索，打开原任务复查',ref)
  if (!item.simulated) actionFacts(item,j,actions,ref)
  if (!item.simulated && j.reported && !item.reportedChange) {
    item.reportedChange=true
    evidence(item,'edit',j.reported,'工具曾报告文件变更，活动明细已过保留期，请复查差异',ref)
  }
  if (session && !item.simulated) {
    // A later answer cannot silently verify a modification from an earlier
    // turn of a conversation. Keep the exact source turn on a single card.
    for (const edit of earlierEdits.all(j.session,j.space,j.id)) {
      item.reportedChange=true
      evidence(item,'edit',edit.at,edit.seq?'此前轮次报告文件变更，需核对差异':'此前轮次报告文件变更，活动明细已过保留期',
        {...ref,job:edit.job,runId:edit.runId,runNumber:edit.runNumber,seq:edit.seq,position:edit.position})
    }
  }
  if (j.artifact) {
    try {
      // Older snapshots remain accessible in the original environment. They
      // cannot generate another "accept this version" recommendation.
      const latest=db.one('SELECT id FROM artifacts WHERE environment=? ORDER BY created DESC,rowid DESC LIMIT 1',j.environment)
      if (j.artifact===latest?.id) artifactFacts(db,item,j.artifact,{...ref,environment:j.environment})
      else evidence(item,'history',end,'此副本已有新版本，旧成果仅供追溯',ref)
    } catch { return issue(item) }
  }
  item.canConfirm=!db.demo && !!canConfirm(j)
  if (j.confirmed && item.canConfirm) {
    if (j.seal!==confirmationSeal(db,j.id)) return issue(item)
    item.completedAt=j.confirmed
    evidence(item,'checked',j.confirmed,'用户核对了本次要求',ref)
  }
  item.needsVerify=item.needsReview=!!(item.reportedChange || item.hasChange)
  item.needsApproval=!!item.artifactPending
  if (j.pending) item.expires=j.pending
  if (j.status==='unverified' || ['running','queued'].includes(j.status) &&
    (j.offline || j.connection==='lost' || ['stale','unknown','lost'].includes(j.link)))
    return mark(item,'unverified','未取得可靠停止依据。先核实原执行或恢复连接，避免重复派发。')
  if (j.status==='cancelled') return mark(item,'cancelled','原任务已取消，不计作交付。')
  if (['failed','interrupted'].includes(j.status))
    return mark(item,'blocked',j.status==='failed'?'最近一次执行失败，先核对记录再决定是否重试。':'上次执行中断，请先检查现场。')
  if (j.status==='proposed') {
    item.draft=j.origin==='manual' && !j.event && !j.queued
    return mark(item,'confirm',j.queued?'此前的授权不再适用，请重新预览。':item.draft?'草稿尚未送出，继续编辑或取消。':'等待本机核对并批准，尚未执行。')
  }
  if (j.pending && j.status==='running' && !j.stop) return mark(item,'confirm','当前会话正在等待你的输入或权限决定。')
  if (['queued','running'].includes(j.status)) return mark(item,'running',j.stop?'已请求停止，尚未收到停止依据。':
    j.status==='queued'?'等待调度，尚未开始执行。':'执行中，请从监控查看最新事件。')
  if (j.status!=='succeeded') return mark(item,'insufficient','缺少可用的状态记录。')
  if (j.feedback==='revise') return mark(item,'confirm','你已标记需要改进，请核对原结果并补充要求。')
  if (item.completedAt) return mark(item,'completed','你已核对本次要求。测试、审查、归档验收与发布需分别核对。')
  if (item.artifactPending) return mark(item,'confirm','已收集成果，等待核对本版清单和验收。')
  if (item.needsVerify) return mark(item,'verify',(item.hasChange?'已有归档变更':'工具报告了文件变化')+'，未找到对应版本的受控测试和独立审查。')
  if (item.simulated) return mark(item,'returned','演示记录，未实际执行。')
  if (j.answered && !end) return mark(item,'returned','留有回答，缺少可靠的返回时间与程序退出依据。')
  if (!j.answered && !exited(j)) return mark(item,'insufficient','只有历史状态，缺少返回结果和可靠退出依据。')
  return mark(item,'returned',session?(j.lifecycle==='open'?'会话仍开放，可以回到原轮次核对并继续。':'会话已返回，请核对这一轮的结果。'):'程序或工具有返回记录，仍需核对是否满足要求。')
}

export function jobItems(db,ctx,groups) {
  if (!groups.size) return []
  const actions=db.db.prepare(`WITH actions AS (SELECT type,timestamp,seq,status,
      CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.action') END action FROM execution_events
      WHERE run_id=? AND type IN ('file_changed','tool_completed','agent_completed'))
    SELECT type,timestamp,max(seq) seq,status,action FROM actions WHERE type='file_changed' OR
      (type='tool_completed' AND action IN ('edit','write','test')) GROUP BY type,action,status`)
  const earlierEdits=db.db.prepare(`SELECT t.job,t.position,r.id runNumber,r.run_id runId,e.seq,coalesce(max(e.timestamp),pe.reported) at
    FROM session_turns t JOIN jobs j ON j.id=t.job LEFT JOIN progress_edits pe ON pe.job=t.job
    LEFT JOIN execution_runs r ON r.run_id=t.run_id AND r.job=t.job AND r.simulated=0
    LEFT JOIN execution_events e ON e.run_id=r.run_id AND
      (e.type='file_changed' OR (e.type='tool_completed' AND e.status='completed' AND
        CASE WHEN json_valid(e.metadata) THEN json_extract(e.metadata,'$.action') END IN ('write','edit')))
    WHERE t.session=? AND j.space=? AND j.id<>? AND (e.seq IS NOT NULL OR pe.reported IS NOT NULL)
    GROUP BY t.position ORDER BY t.position DESC LIMIT 36`)
  const keys=new Map([...groups.values()].map(g=>[g.job,g]))
  return jobSummaries(db,groups).map(j=>assessJob(db,ctx,keys.get(j.id),j,actions,earlierEdits))
}
export function extraItems(db,ctx) {
  const {proposals,artifacts,observations,notes}=otherRecords(db,ctx)
  const work=[]
  const entry=(kind,id,space,at,title)=>({kind,id,key:kind+':'+id,spaces:space?[space]:[],at,currentAt:at,title,
    simulated:!!db.demo,facts:[],tools:[]})
  for (const p of proposals) {
    const i=entry('proposal',p.id,p.space,p.atTime,'新的目标提议')
    evidence(i,'proposal',i.at,'外部提议 #'+p.id+' 尚未采纳',{event:p.id})
    work.push(mark(i,'confirm','等待本机决定是否采纳，未授权规划或执行。'))
  }
  for (const r of artifacts) {
    const at=ctx.current || during(ctx.range,r.accepted)?r.accepted || r.created:r.created
    const i=entry('artifact',r.environment,r.space,at,'独立副本成果')
    i.environment=r.environment
    try {
      artifactFacts(db,i,r.id,{space:r.space})
      i.needsVerify=i.needsReview=!i.simulated && !!i.hasChange
      work.push(i.artifactPending?mark(i,'confirm','等待核对这版归档及验收。'):i.needsVerify?
        mark(i,'verify','这版成果已验收，尚未找到对应的测试和独立审查。'):mark(i,'archived','这版成果已验收。'))
    } catch { work.push(issue(i)) }
  }
  for (const o of observations) {
    const i=entry('observation',o.space,o.space,o.atTime,'外部工具活动')
    i.tools=['dsh']
    evidence(i,'observation',i.at,'本机 dsh 观察记录 · '+o.n+' 条活动线索')
    work.push(mark(i,'activity','只有时间或数量，不能判断做了什么、完成度或工时。'))
  }
  for (const n of notes) {
    const i=entry('note',n.id,n.space,n.atTime,'已保存知识 #'+n.id)
    evidence(i,'knowledge',i.at,'已确认项目知识，时效和依据请在原记录复查',{note:n.id,job:n.job})
    work.push(mark(i,'knowledge','知识登记不代表代码变更或验收。'))
  }
  return work
}
