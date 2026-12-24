import { jobLimit, missionJob, protectCopy } from './mission-ledger.mjs'
import { dispatchAllowed } from './handoffs.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { finishTurn, jobTurn, managed, runnerSession, setTurnRun, turnInput, turnPlan, withdrawTurn } from './session-ledger.mjs'
import { forJob, taskSpace, executionSpace, bindingOf, reserveCopy, copyPhase, endCopy } from './environment-ledger.mjs'
import { check, clean, line, now, redact } from './common.mjs'
import { initialRoute, routeReason, routeRecord } from './router.mjs'
import { enqueueRecord, startRecord, finishRecord, executionRecord } from './records.mjs'
import { blockingJob, nextAvailable } from './scheduler.mjs'
import { acceptsContainer, destination, approvedDestination } from './targets.mjs'
import { buildPrompt, contextFor, extractCandidate, proposeNote } from './memory.mjs'
import { protocolFor } from './harness.mjs'
import { currentRun, finishRun, recordDispatch, runnerTransition, startRun, verifyRun } from './activity.mjs'
import { contract, digest, fingerprint, localBinding, requestFor, requireRunner, RunnerError, validateProof } from './runner-contract.mjs'
import { lastBinding } from './runner-checks.mjs'
import { finishEvidence, rootIdentity } from './evidence.mjs'
import { commandIdentity, commandConfiguration, toolBinding } from './tool-registry.mjs'
import { validateInstance, policyFor } from './harness-policy.mjs'
import { checkTransferIdle } from './task-transfer.mjs'
import { requireHarness, recommendHarness, choiceRecord } from './harness-selection.mjs'

function permissions(store, space, agent) {
  return { mode:space.mode, projectMode:space.projectMode, agent, personal:space.personal, policy:space.policy, refs:space.refs,
    vault:store.config.vault, summary:space.summary,
    override:space.environment?digest(store.config.agents[agent] ?? null):store.config.agents[agent] ?? null,
    ...(space.output === 'text' ? {output:'text'} : {}) }
}
export function inputDigest(prompt,items) {
  return createHash('sha256').update(JSON.stringify([prompt,items])).digest('hex')
}
export function planOf(store, space, agent, prompt, items, bindKnown=true,instance) {
  const excerpts = items ?? contextFor(store,space,prompt).payload.items
  const input = inputDigest(prompt,excerpts)
  if (space.runner) check(agent===space.agent && !store.demo,'Runner 工作区仅允许已核对版本的 Agent，演示不连接节点')
  const runner = space.runner ? {command:contract(store.config,space,agent).command,timeoutSeconds:store.config.timeoutSeconds,
    targetBinding:bindKnown ? lastBinding(store,space) : undefined} : {}
  const tool=toolBinding(store,space,agent,instance,policyFor(store,space)?.mode!=='legacy')
  const local=!store.demo && space.kind==='local' && !space.environment && !space.workflow && !space.runner
    ? {directory:rootIdentity(space.root),command:!tool?commandIdentity(store,space,agent):undefined,
      configuration:!tool && policyFor(store,space)?.mode!=='legacy'?commandConfiguration(store,space,agent):undefined} : undefined
  return JSON.stringify({ version:3, local, space:space.id, ...destination(space), ...bindingOf(space), ...permissions(store,space,agent), ...runner,
    tool,transfer:space.transfer,commands:space.commands,input })
}
// Keep the complete prepared plan in memory through preflight. Reconstructing
// it from the *later* configuration would lose the actual command and mode.
export function authorizedPlan(store, job, space, items) {
  if (managed(job)) {
    try { if (turnPlan(store,job,space)===job.plan) return job.plan }
    catch { /* Reject on any binding, message or configuration change. */ }
    return
  }
  if (!store.agents.includes(job.agent) || job.space !== space.id || (job.environment || null)!==(space.environment || null)) return
  try {
    // A group of jobs can be approved before the first probe. Learning the
    // binding for one must not silently change the others' fingerprints.
    const saved=JSON.parse(job.plan)
    requireHarness(store,space,job.agent,saved.tool?.instance,job.prompt,{commands:space.commands,independent:space.transfer?.authors || space.transfer?.agent})
    const plan = planOf(store,space,job.agent,job.prompt,items,!space.runner || !!saved.targetBinding,saved.tool?.instance)
    if (job.plan === plan) return plan
    // Match v2 choices exactly. Its original approval did not bind excerpts,
    // but the inputs prepared now must still match at the time of delivery.
    if (!space.environment && !space.runner && space.kind !== 'ssh-docker' && !space.resource && !space.containerId &&
      job.plan === JSON.stringify({ kind:space.kind, target:space.target, root:space.root,
        ...permissions(store,space,job.agent) })) return plan
  } catch { /* An unavailable vault or obsolete target requires review. */ }
}

// A plan may contain local adapter arguments. Only the explicit local CLI
// detail query returns it for compatibility.
export function jobView({ plan, ...job }) {
  return job
}
export function submit(store, input, recommendation = null) {
  const { origin = 'manual', event = null, parent = null } = input
  check(origin!=='session.turn' && origin!=='mission.step','外部事件不能创建会话轮次')
  const prompt = clean(input.prompt, 6001)
  check(prompt && prompt.length <= 6000, '任务字数应为 1 至 6000')
  check(redact(prompt) === prompt, '任务疑似包含凭据，请移除后再提交')
  return store.tx(() => {
    if (event) {
      const found = store.one('SELECT * FROM jobs WHERE event=?', event)
      if (found) return found
    }
    const route = recommendation ?? initialRoute(store, { ...input, prompt })
    const space = input.unselected && origin==='manual' ? null : input.space || route.space
    if (input.environment!=null) check(space && input.environment && origin==='manual' && !event && process.env.SUPER_POKEMON_WORKER!=='1',
      '外部提议不能绑定独立执行环境')
    protectCopy(store,input.environment)
    const s = space ? executionSpace(store,space,input.environment,input.agent) : null
    // A local first-use draft may intentionally leave the tool undecided.
    const unassigned = origin==='manual' && !input.environment && !input.agent && (input.deferTool || route.kind==='direct' && route.agent===null)
    const agent = unassigned ? null : input.agent || (input.environment?s.agent:route.space === space && route.agent) || s?.agent || null
    if (agent) check(store.agents.includes(agent), 'Agent 未注册')
    if (input.instance) {
      check(origin==='manual' && !event && process.env.SUPER_POKEMON_WORKER!=='1','仅本机用户可选择安装实例')
      if (input.draftOnly || parent) {
        validateInstance(store,s,agent,input.instance)
      } else {
        check(s,'请先选择工作区')
        toolBinding(store,s,agent,input.instance)
      }
    }
    // External adapters and CLI proposals without an explicit tool keep
    // their old routing record for legacy readers. A new local review must
    // not mistake that historical hint for a manual choice or permission.
    const projectPolicy=s && policyFor(store,s)
    const suggestTool=!!(projectPolicy && projectPolicy.mode!=='legacy' && !input.agent && !input.instance &&
      !unassigned && !input.task && !parent && origin!=='planner')
    const task=input.task || (suggestTool?{suggestTool:true}:undefined)
    const reason = routeReason(route, space, agent, task?.decision)
    const time = now()
    const jobId = store.run('INSERT INTO jobs(space,agent,prompt,origin,event,status,reason,created,updated,parent) ' +
      "VALUES(?,?,?,?,?,'proposed',?,?,?,?)", space, agent, prompt, origin, event, reason, time, time, parent).lastInsertRowid
    if (input.environment) store.run('UPDATE jobs SET environment=? WHERE id=?',input.environment,jobId)
    store.run('INSERT INTO job_routes(job,recommendation,initial_space,initial_agent) VALUES(?,?,?,?)',
      jobId, JSON.stringify({...route,instance:input.instance || undefined,task}), space, agent)
    if (event) store.run('UPDATE events SET job=? WHERE id=?', jobId, event)
    else if (origin !== 'planner') store.emit({ source: origin, key: 'proposal:' + jobId, kind: 'proposal',
      title: '任务 #' + jobId + ' 待确认', body: prompt, space, job: jobId, seen: origin === 'manual' })
    store.markDirty(space)
    return store.job(jobId)
  })
}

// Only local interactive clients call approve. Incoming event adapters can only propose.
export function approve(store, id, edits = {}, followup = null, previewItems, preparedTask) {
  check(process.env.SUPER_POKEMON_WORKER !== '1', '执行进程无权批准任务，请在本机工作台或终端操作')
  return store.tx(() => {
    const job = store.job(id)
    check(job.status === 'proposed', '任务已处理，不能重复分发')
    const route = routeRecord(store, job)
    if (!job.agent && (job.space || route?.task?.deferTool))
      check(edits.agent,'请先为这份草稿选择 AI 工具')
    const environment=edits.environment || job.environment || null
    protectCopy(store,environment)
    let task=preparedTask || route?.task
    const base=executionSpace(store,edits.space || job.space,environment,edits.agent || job.agent)
    const policy=policyFor(store,base)
    // A bare CLI approval of an incoming proposal has no explicit local
    // write confirmation. Only the reviewed task flow can supply that grant.
    const incoming=!!(job.event && policy && policy.mode!=='legacy' && !preparedTask)
    const space=taskSpace(base,incoming && base.mode==='work' || (edits.analysisOnly ?? task?.analysisOnly),task || {})
    if (route?.task?.batch) check(route.task.batch.includes(space.id),'仅可选择本批已登记项目。')
    if (job.parent && job.origin==='manual') check(store.job(job.parent).space===space.id,'关联任务仅限原项目，请在其他项目新建空白任务。')
    if (environment) check(!store.one("SELECT 1 FROM managed_sessions WHERE environment=?",environment),
      '这个工作副本属于交互会话，请在原会话中继续')
    const agent = edits.agent || ((!job.space || job.space === space.id) && job.agent) || space.agent
    check(store.agents.includes(agent), '请先选择可用的 Agent')
    const prompt = clean(edits.prompt ?? job.prompt, 6001)
    check(prompt && prompt.length <= 6000 && redact(prompt) === prompt, '请检查任务长度和敏感信息')
    check(!environment || agent===space.agent,'该环境已绑定其他 Agent')
    if (space.transfer) checkTransferIdle(store,space.transfer.source)
    const instance=Object.hasOwn(edits,'instance')?edits.instance:route?.instance
    requireHarness(store,space,agent,instance,prompt,{commands:space.commands,independent:space.transfer?.authors || space.transfer?.agent})
    if (!preparedTask && (instance || task?.decision || incoming)) {
      const result=recommendHarness(store,space,prompt,{manual:instance || agent+':command',
        commands:space.commands,independent:space.transfer?.authors || space.transfer?.agent,batch:task?.batch})
      if (result) {
        const decision=choiceRecord(result.advice,agent,instance,'manual',task?.decision)
        if (!instance) decision.summary='本机批准使用命令配置，账号和服务由原程序管理'
        task={...task,selection:'manual',decision}
      }
    }
    const plan = planOf(store, space, agent, prompt, previewItems,true,instance)
    // A proposal from another client may have arrived without a target. Keep
    // the original recommendation intact when the reviewer asks for advice.
    if (route && (followup || instance!==route.instance || task)) store.run('UPDATE job_routes SET recommendation=? WHERE job=?',
      JSON.stringify({ ...route.recommendation, withdrawn:route.withdrawn, followup:followup || route.followup,instance:instance || undefined,
        task:task && {...task,analysisOnly:!!space.projectMode,write:space.mode==='work',deferTool:false} }), id)
    const reason = route ? routeReason(followup ?? route.followup ?? route.recommendation, space.id, agent, task?.decision)
      : (job.space !== space.id || job.agent !== agent ? '已手动更改执行目标' : job.reason)
    const time = now()
    store.run("UPDATE jobs SET status='queued',agent=?,space=?,prompt=?,updated=?,plan=?,reason=?,environment=? WHERE id=?",
      agent, space.id, prompt, time, plan, reason, environment, id)
    // Reserve the Runner UUID at approval. Restoring a backup of this
    // queued task must still address the very same execution on the node.
    if (space.runner) reserveRunner(store,id)
    if (job.prompt !== prompt) store.run('UPDATE job_routes SET prompt_edited=1 WHERE job=?', id)
    enqueueRecord(store, 'job', id, time)
    store.run('UPDATE events SET seen=1 WHERE job=?', id)
    store.markDirty(job.space)
    store.markDirty(space.id)
    return store.job(id)
  })
}
export function reserveRunner(store,id) {
  const runId=randomUUID()
  store.run('INSERT INTO runner_keys(job,run_id,seal) VALUES(?,?,?)',id,runId,lookupSeal(store.job(id),runId))
}

export function retry(store, id, correction = '') {
  return store.tx(() => {
    const job = store.job(id)
    check(!missionJob(job),'请在超级任务中重试步骤，以保留版本和交接记录')
    check(!managed(job),'交互会话请在原会话继续，不可重试旧轮次')
    const held = job.space && blockingJob(store, job.environment ? forJob(store,job) : store.requireSpace(job.space), { unverifiedOnly:true })
    check(!held, '任务 #' + held?.id + ' 仍占用相关资源，请先核实现场')
    check(['failed', 'cancelled', 'interrupted', 'succeeded'].includes(job.status), '请先等待任务结束')
    const item = store.one('SELECT * FROM plan_items WHERE job=?',id)
    const prompt=job.prompt+(clean(correction)?'\n补充要求：'+clean(correction,1000):'')
    // Opening diagnostics or a retry again must not create another copy of
    // an unchanged recovery draft. A follow-up is a different user action.
    if (!item && job.origin!=='planner') {
      const pending=store.one(`SELECT j.id,j.status FROM jobs j JOIN job_routes r ON r.job=j.id
        WHERE j.parent=? AND j.origin='manual' AND j.status IN ('proposed','queued','running','unverified')
        AND json_extract(r.recommendation,'$.kind')='retry' AND j.prompt=? ORDER BY j.id DESC LIMIT 1`,id,prompt)
      if (pending) {
        check(pending.status==='proposed','该任务已在重试中，请先查看任务 #'+pending.id+'。')
        return store.job(pending.id)
      }
    }
    const route=routeRecord(store,job)
    const next = submit(store, {
      space: job.space, agent: job.agent, parent: id, origin: item ? 'planner' : 'manual',
      instance:route?.instance,task:route?.task && {...route.task,selection:'manual',relation:route.task.transfer?'transfer':undefined},prompt,
    })
    if (job.environment) store.run('UPDATE jobs SET environment=? WHERE id=?',job.environment,next.id)
    if (item) {
      store.run('UPDATE plan_items SET job=? WHERE job=?',next.id,id)
      store.run('UPDATE plan_items SET after_job=? WHERE plan=? AND after_job=?',next.id,item.plan,id)
      store.run('UPDATE plans SET updated=? WHERE id=?',now(),item.plan)
    }
    return store.job(next.id)
  })
}
export function cancel(store, id) {
  return store.tx(() => {
    const job = store.job(id)
    if (managed(job)) withdrawTurn(store,jobTurn(store,job.id),'cancelled')
    if (job.status === 'running' || (job.status==='unverified' && approvedDestination(job.plan)?.runner)) {
      const time = now()
      store.run('UPDATE jobs SET stop=1,updated=? WHERE id=? AND stop=0', time, id)
      store.run(`INSERT INTO job_dispatch(job,connection,cancel_requested) VALUES(?,'unknown',?)
        ON CONFLICT(job) DO UPDATE SET cancel_requested=coalesce(cancel_requested,excluded.cancel_requested)`,
      id, job.stop ? job.updated : time)
    } else {
      check(['queued', 'proposed'].includes(job.status), '任务已结束')
      const time = now()
      store.run("UPDATE jobs SET status='cancelled',updated=? WHERE id=?", time, id)
      if (job.status === 'queued') {
        store.run('UPDATE runner_keys SET lookup=NULL,seal=NULL WHERE job=?',id)
        finishRun(store,id,'cancelled',time)
        finishRecord(store, 'job', id, time, null, job.updated)
        store.run(`INSERT INTO job_dispatch(job,cancel_requested,connection,outcome,released,basis)
          VALUES(?,?,'not_sent','not_sent',?,'not_sent')`, id, time, time)
      }
      store.run('UPDATE events SET seen=1 WHERE job=?', id)
      finishTurn(store,job,'cancelled')
    }
    store.markDirty(job.space)
    return store.job(id)
  })
}
// An invalidated approval must not remain dispatchable. Preserve only the
// non-sensitive facts needed to explain it, never the prompt, account
// reference, raw command, provider settings or a reusable plan.
export function approvalSummary(plan) {
  if (!plan) return null
  const {instance,version,model,provider,method}=plan.tool || {}
  return {instance,version,model,provider,method,mode:plan.mode,
    personal:!!plan.personal && !plan.transfer,commands:!!plan.commands,transfer:plan.transfer?.source}
}
function withdrawApproval(store,job,reason) {
  if (!job.plan) return
  const raw=store.one('SELECT recommendation FROM job_routes WHERE job=?',job.id)
  if (!raw) return
  const record=JSON.parse(raw.recommendation)
  const d=record.task?.decision
  if (!d) return
  const plan=JSON.parse(job.plan)
  const entry={space:job.space,selected:d.selected,selection:d.mode,recommended:d.recommended,policy:d.policy,
    approved:executionRecord(store,'job',job.id)?.queued,withdrawn:now(),reason:line(redact(reason),300),
    authorization:approvalSummary(plan)}
  record.withdrawn=[...(record.withdrawn || []),entry]
  store.run('UPDATE job_routes SET recommendation=? WHERE job=?',JSON.stringify(record),job.id)
}

function review(store, job, reason = '配置或任务资料发生变化，请复核') {
  if (managed(job) || missionJob(job)) {
    if (job.status==='running') {
      settle(store,job.id,'failed','',reason,null,'not_sent')
    } else {
      cancel(store,job.id)
      store.run('UPDATE jobs SET error=? WHERE id=?',reason,job.id)
      if (managed(job)) finishTurn(store,job,'failed','',reason)
    }
    return
  }
  withdrawApproval(store,job,reason)
  endCopy(store,job,'review')
  finishRun(store,job.id,'proposed',now())
  // The vault only exports titles with an active or executed approval.
  store.run("UPDATE jobs SET status='proposed',plan=NULL,started=NULL,reason=?,updated=? WHERE id=?", reason, now(), job.id)
  store.run('UPDATE job_routes SET reviews=reviews+1 WHERE job=?', job.id)
  store.run("DELETE FROM execution_records WHERE kind='job' AND ref=?", job.id)
  store.run('DELETE FROM job_dispatch WHERE job=?', job.id)
  store.run('DELETE FROM runner_keys WHERE job=?',job.id)
  store.emit({ key:'changed:' + job.id + ':' + now(), kind:'proposal', job:job.id, space:job.space,
    title:'配置变化，请重新确认任务 #' + job.id, body:reason })
  store.markDirty(job.space)
}

const preparing = record => record?.connection === 'preparing' && record.dispatched == null

export function reviewTarget(store, job, reason) {
  store.tx(() => {
    const current = store.job(job.id)
    if (current.status !== 'running' || !preparing(dispatchRecord(store, job.id)) ||
      (job.runId && job.runId !== currentRun(store,job.id))) return
    if (current.stop) settle(store, job.id, 'cancelled', '', '', null, 'not_sent')
    else review(store, job, reason)
  })
}

const sourceRefs = sources => sources.map(({id,scope,ref})=>({id,scope,ref}))
const lookupSeal = (job,runId,lookup=null) => digest([job.id,job.plan,job.prompt,job.agent,job.space,runId,lookup])
export function reservedRunnerId(store,job) {
  const key = store.one('SELECT * FROM runner_keys WHERE job=?',job.id)
  return key && key.seal===lookupSeal(job,key.run_id,key.lookup) ? key.run_id : null
}

// A backup taken after claim but before permit may predate the remote
// registration. Keep just its immutable request hashes and reference IDs.
// This permits a read-only lookup without re-reading a changed vault.
function saveLookup(store,job,space,runId,{payload,sources}) {
  const target = contract(store.config,space,job.agent)
  const input=managed(job)?turnInput(store,job):buildPrompt(job,space,payload)
  const request = requestFor({...job,runId},target,input,jobLimit(store,job),runnerSession(store,job,space))
  request.fingerprint = fingerprint({node:space.runner,instance:space.runnerId},request)
  const lookup = JSON.stringify({request,sources:sourceRefs(sources)})
  store.run('UPDATE runner_keys SET lookup=?,seal=? WHERE job=?',lookup,lookupSeal(job,runId,lookup),job.id)
}

export function runnerLookup(store,id,runId) {
  const job = store.job(id)
  const place = approvedDestination(job.plan)
  const key = store.one('SELECT lookup,seal FROM runner_keys WHERE job=? AND run_id=?',id,runId)
  requireRunner(place?.runner && key?.lookup && lookupSeal(job,runId,key.lookup)===key.seal &&
    currentRun(store,id)===runId,'inconsistent')
  const {request,sources} = JSON.parse(key.lookup)
  requireRunner(request.runId===runId && request.approval===digest(job.plan) &&
    fingerprint({node:place.runner,instance:place.runnerId},request)===request.fingerprint,'inconsistent')
  return {job:{...job,runId},place,request,sources}
}

export function claim(store) {
  return store.tx(() => {
    if (store.get('paused')) return
    const live = store.one("SELECT (SELECT count(*) FROM jobs WHERE status='running') + (SELECT count(*) FROM plans WHERE status='running') AS n").n
    if (live >= store.config.parallel) return
    const next = nextAvailable(store)
    const job = next && store.job(next.id)
    if (!job) return
    let space
    try { check(dispatchAllowed(store,job),'缺少步骤登记'); space=forJob(store,job) }
    catch { return review(store,job,'执行环境身份或配置已变化，请核实原工作副本') }
    const approvedRunner = approvedDestination(job.plan)?.runner
    const reserved = approvedRunner && reservedRunnerId(store,job)
    if (approvedRunner && !reserved) {
      // A mixed backup can splice another UUID onto this approval. Never
      // create a fresh run for it, even if the queue itself looks valid.
      holdRunner(store,job.id,new RunnerError('inconsistent').message,'unknown')
      return
    }
    let context=managed(job)?{sources:[]}:null
    if (space.runner && !managed(job)) {
      try { context = contextFor(store,space,job.prompt) }
      catch { return review(store,job) }
    }
    if (!!space.runner!==!!reserved || !authorizedPlan(store,job,space,context?.payload?.items)) return review(store,job)
    const started = now()
    if (reserved) {
      try { saveLookup(store,{...job,started},space,reserved,context) }
      catch (e) {
        if (e instanceof RunnerError) return review(store,job,e.message)
        throw e
      }
    }
    store.run("UPDATE jobs SET status='running',started=?,updated=? WHERE id=?", started, started, job.id)
    store.run("INSERT INTO job_dispatch(job,connection) VALUES(?,'preparing')", job.id)
    startRecord(store, 'job', job.id, job.updated, started, jobLimit(store,{...job,started}))
    const runId = startRun(store,job,managed(job)?'session':protocolFor(store.config,job.agent,space),started,reserved)
    if (job.environment) store.run('UPDATE step_attempts SET run_id=? WHERE job=?',runId,job.id)
    setTurnRun(store,job,runId)
    reserveCopy(store,job,runId)
    store.markDirty(job.space)
    return { ...store.job(job.id), runId }
  })
}
// Commit before handing over the input. A crash immediately after this
// transaction leaves an intentional conservative hold, even before spawn.
export function beginDispatch(store, job, sources, containerId = null, prepared, { simulated = false, runner } = {}) {
  return store.tx(() => {
    const current = store.job(job.id)
    check(current.status === 'running' && !current.stop, '任务已取消或中断')
    const space = forJob(store,current)
    check(!!space.runner===!!runner,'Runner 需要独立的派发登记')
    check(preparing(dispatchRecord(store, job.id)), '任务已派发')
    if (job.runId) check(currentRun(store,job.id) === job.runId,'执行尝试已失效')
    try { check(dispatchAllowed(store,current),'缺少步骤登记') }
    catch (e) { review(store,current,e.message); return false }
    const currentPlan = authorizedPlan(store, current, space)
    if (!currentPlan || current.plan !== job.plan || current.prompt !== job.prompt ||
        current.space !== job.space || current.agent !== job.agent ||
        (prepared !== undefined && prepared !== currentPlan)) {
      review(store, current)
      return false
    }
    if (space.container && !containerId && !simulated) {
      review(store, current, '未核对容器身份，未发送任务，请检查目标')
      return false
    }
    if (containerId) {
      check(space.container && typeof containerId === 'string' && /^[0-9a-f]{64}$/.test(containerId), '容器身份无效')
      if (!acceptsContainer(space,containerId)) {
        review(store, job, '容器身份发生变化，未发送任务，请重新核对目标')
        return false
      }
      if (!space.containerId) {
        // A name-only registration authorizes first use by name. Persist the
        // actual ID before sending so later jobs cannot follow a replacement.
        store.run('UPDATE spaces SET containerId=?,touched=? WHERE id=?', containerId, now(), space.id)
      }
    }
    // A resolved ID or a newly registered mount can expose an overlap that
    // wasn't known when this job was claimed.
    const holder = blockingJob(store, current.environment?space:store.requireSpace(current.space), { except:job.id })
    if (holder) {
      review(store, current, '任务 #' + holder.id + ' 已占用相关目录或共享资源，未发送任务')
      return false
    }
    if (runner) {
      const binding = lastBinding(store,space)
      const {targetBinding}=JSON.parse(current.plan)
      requireRunner((!binding || binding===runner.report.binding) &&
        (!targetBinding || targetBinding===runner.report.binding),'changed')
    }
    return recordDelivery(store,job,space,sources,containerId,runner)
  })
}

// Restoring a queued backup can reveal an already admitted execution.
// No new payload is permitted. Even a concurrent cancel or config change
// must preserve its receipt, so cancellation addresses that execution.
export function foundRunner(store,job,sources,runner) {
  const current = store.job(job.id)
  const original = approvedDestination(job.plan)
  const dispatch = dispatchRecord(store,job.id)
  const recovering = current.status==='unverified' && dispatch?.connection==='lost' && !dispatch.dispatched && !dispatch.released
  requireRunner(original?.runner && (recovering || (current.status==='running' && preparing(dispatch))) &&
    currentRun(store,job.id)===job.runId &&
    current.plan===job.plan && current.prompt===job.prompt && current.agent===job.agent &&
    current.space===job.space,'inconsistent')
  const {targetBinding} = JSON.parse(job.plan)
  requireRunner(!targetBinding || targetBinding===runner.report.binding,'inconsistent')
  return recordDelivery(store,job,original,sources,original.containerId || null,runner,true,recovering)
}

function recordDelivery(store,job,space,sources,containerId,runner,existing=false,recovering=false) {
  const time = now()
  check(store.run(`UPDATE job_dispatch SET dispatched=?,connection=?,container_id=?
    WHERE job=? AND connection=? AND dispatched IS NULL AND released IS NULL`,time,recovering?'lost':'sent',
    containerId,job.id,recovering?'lost':'preparing').changes,'任务已派发')
  if (runner) {
    const prior = runnerLookup(store,job.id,job.runId)
    requireRunner(prior.request.fingerprint===runner.fingerprint && digest(prior.sources)===digest(sourceRefs(sources)),'inconsistent')
    store.run(`INSERT INTO runner_runs(job,run_id,ssh,node,instance,fingerprint,ticket,approval,report,phase,link,confirmed)
      VALUES(?,?,?,?,?,?,?,?,?,'pending','pending',?)`,job.id,job.runId,space.ssh,space.runner,space.runnerId,
      runner.fingerprint,runner.ticket,'',JSON.stringify(runner.report),time)
    bindRunner(store,job)
    store.run('UPDATE runner_keys SET lookup=NULL,seal=NULL WHERE job=?',job.id)
  }
  copyPhase(store,job,'running')
  saveInputs(store,job.id,sources,recovering)
  recordDispatch(store,job.id,time,existing)
  return true
}

export function bindRunner(store,job) {
  const row = store.one('SELECT * FROM runner_runs WHERE job=?',job.id)
  store.run('UPDATE runner_runs SET approval=? WHERE job=?',localBinding(job,row),job.id)
}

// Check the same receipt before polling, acknowledging or settling. Earlier
// 0.7 snapshots acquire the phase binding on their next valid observation.
export function matchesRunner(store,job,place,row,dispatch) {
  return place?.runner===row.node && place.runnerId===row.instance && place.ssh===row.ssh &&
    (localBinding(job,row)===row.approval || localBinding(job,row,true)===row.approval) &&
    store.one('SELECT 1 FROM runner_keys WHERE job=? AND run_id=?',job.id,row.run_id) &&
    dispatch?.dispatched && (dispatch.containerId ?? '')===place.containerId
}

export function saveInputs(store, id, sources, recovering=false) {
  store.tx(() => {
    const refs = sourceRefs(sources)
    check(store.run('UPDATE jobs SET inputs=? WHERE id=? AND status=?',JSON.stringify(refs),id,recovering?'unverified':'running').changes,
      '任务没有在执行')
    for (const s of refs) if (s.id) store.run('UPDATE notes SET hits=hits+1 WHERE id=?', s.id)
  })
}
export function dispatchRecord(store, id) {
  return store.one(`SELECT dispatched,cancel_requested AS cancelRequested,disconnected,connection,
    outcome,released,basis,reason,container_id AS containerId FROM job_dispatch WHERE job=?`, id) ?? null
}

// Admission was explicitly refused before any payload. Keep the approval,
// free the local slot and allow an unrelated queue entry to proceed.
export function waitForRunner(store,job) {
  const current = store.job(job.id)
  if (current.status!=='running' || currentRun(store,job.id)!==job.runId || !preparing(dispatchRecord(store,job.id))) return
  if (current.stop) return settle(store,job.id,'cancelled','','',null,'not_sent')
  endCopy(store,job,'waiting')
  runnerTransition(store,job.id,'queued','Runner 名额或目录已占用，等待重新检查')
  const {queued} = store.one("SELECT queued FROM execution_records WHERE kind='job' AND ref=?",job.id)
  store.run("UPDATE jobs SET status='queued',started=NULL,updated=? WHERE id=?",queued,job.id)
  store.run('DELETE FROM job_dispatch WHERE job=?',job.id)
  enqueueRecord(store,'job',job.id,queued)
  store.markDirty(job.space)
}

// A lost observation channel is not a terminal execution. Keep its open
// run and resources, but release the local scheduler slot. One warning per
// attempt, separately keyed from the eventual delivery notification.
export function holdRunner(store,id,reason,link='lost') {
  const job = store.job(id)
  if (!['running','unverified','queued'].includes(job.status)) return job
  const stamp = now()
  store.run('UPDATE runner_runs SET reason=?,link=? WHERE job=? AND (reason<>? OR link<>?)',reason,link,id,reason,link)
  if (job.status==='unverified' && job.error===reason) return job
  store.run(`INSERT INTO job_dispatch(job,connection,disconnected) VALUES(?,'lost',?)
    ON CONFLICT(job) DO UPDATE SET connection='lost',disconnected=coalesce(disconnected,excluded.disconnected),outcome='unknown'`,id,stamp)
  store.run("UPDATE jobs SET status='unverified',error=?,updated=? WHERE id=?",reason,stamp,id)
  runnerTransition(store,id,'unverified',reason)
  finishTurn(store,job,'unverified')
  endCopy(store,job,'unverified')
  store.emit({source:'agent',key:'runner-hold:'+id,kind:'error',space:job.space,job:id,
    title:'任务 #'+id+' 等待核实 Runner 停止，资源仍受保护',body:reason})
  store.markDirty(job.space)
  return store.job(id)
}

export function reconnectRunner(store,id) {
  if (store.job(id).status!=='unverified') return
  store.run("UPDATE jobs SET status='running',error='',updated=? WHERE id=?",now(),id)
  store.run("UPDATE job_dispatch SET connection='sent',disconnected=NULL WHERE job=?",id)
  copyPhase(store,store.job(id),'running')
  runnerTransition(store,id,'running','已重新连接原 Runner，继续跟随同一次执行')
  store.markDirty(store.job(id).space)
}

// A local process ending is not proof that an ssh or docker target has exited.
// Only the trusted execution adapter can provide evidence, never task output.
export function settle(store, id, status, output = '', error = '', issue = null, evidence = null) {
  return store.tx(() => {
    const job = store.job(id)
    const receipt = store.one('SELECT * FROM runner_runs WHERE job=?',id)
    const place = approvedDestination(job.plan)
    const runner = receipt || place?.runner || store.one('SELECT 1 FROM runner_keys WHERE job=?',id)
    const before = dispatchRecord(store,id)
    const confirmed = evidence==='runner_exit' && !!receipt?.proof && receipt.link==='closed' &&
      receipt.phase==='stopped' && receipt.cursor===receipt.high && receipt.run_id===currentRun(store,id) &&
      matchesRunner(store,job,place,receipt,before) && !before.released
    if (job.status !== 'running' && !(job.status==='unverified' && confirmed)) return job
    const remote = place?.kind !== 'local'
    const time = now()
    const complete = runner ? confirmed : status === 'succeeded' || evidence === 'target_exit' || (!remote && evidence === 'local_exit')
    // Missing metadata is never evidence of a preflight. Preserve a record
    // for the local reviewer even if an older client omitted the row.
    if (!before) store.run("INSERT INTO job_dispatch(job,connection,cancel_requested) VALUES(?,'unknown',?)",
      id, job.stop ? job.updated : null)
    const notSent = !receipt && evidence === 'not_sent' && preparing(before) &&
      (!runner || (['cancelled','interrupted','failed'].includes(status) && !!place?.runner &&
        reservedRunnerId(store,job)===currentRun(store,id)))
    if (runner && notSent) store.run('UPDATE runner_keys SET lookup=NULL,seal=NULL WHERE job=?',id)
    if (runner && !confirmed && !notSent) return holdRunner(store,id,new RunnerError('unknown').message)
    if (confirmed) {
      const proof = validateProof(JSON.parse(receipt.proof),place?.containerId)
      if (proof.issue==='declined') check(managed(job) && job.agent==='codex' && status==='cancelled' &&
        store.one(`SELECT 1 FROM session_requests WHERE run_id=? AND decision='deny'
          AND delivery IN ('written','resolved') AND json_extract(detail,'$.onDeny')='interrupt'`,receipt.run_id),
        '无法核实引起中断的权限拒绝')
      check(proof.outcome===status && (status!=='cancelled' || receipt.cancel_ack || proof.issue==='declined') &&
        (status!=='succeeded' || output.trim()),'Runner 停止依据与结算状态不一致')
    }
    const hold = (remote || evidence === 'unknown' || evidence === 'not_sent') && !complete && !notSent
    if (job.stop && !complete && (!hold || status !== 'interrupted')) status = 'cancelled'
    const connection = notSent ? 'not_sent' : complete ? 'closed' : status === 'interrupted' ? 'interrupted' :
      issue === 'timeout' ? 'timeout' : job.stop ? 'cancelled' : hold ? 'lost' : 'closed'
    if (status === 'interrupted') issue = 'interrupted'
    if (hold) status = 'unverified'
    const state = {
      succeeded:['结果已返回，待核对', 'success'], failed:['执行失败', 'error'],
      interrupted:['中断，请检查现场', 'error'], cancelled:['已取消', 'info'],
      unverified:['执行状态待核实，资源仍受保护', 'error'],
    }[status]
    check(state, '结束状态无效')
    const { text, note } = status === 'succeeded' && !managed(job) ?
      (missionJob(job)?{text:clean(redact(output),48000)}:extractCandidate(clean(redact(output),48000))) : { text:'' }
    const message = hold ? ({
      cancelled:'已请求取消，本机连接已结束',timeout:'执行超时，本机连接已结束',
      interrupted:'后台曾中断',lost:'连接异常结束',
    })[connection] + (remote ? '，当时未收到目标退出状态。' : '，无法确认本机进程组已停止。') : line(redact(error), 1000)
    const outcome = hold ? 'unknown' : notSent ? 'not_sent' : status
    const basis = hold ? null : notSent ? 'not_sent' : confirmed ? 'runner_exit' : remote ? 'target_exit' : 'local_exit'
    store.run(`UPDATE job_dispatch SET connection=?, disconnected=?, outcome=?, released=?, basis=? WHERE job=?`,
      connection, time, outcome, hold ? null : time, basis, id)
    store.run('UPDATE jobs SET status=?,result=?,error=?,updated=? WHERE id=?', status, text, message, time, id)
    finishRecord(store, 'job', id, hold ? null : time, issue)
    endCopy(store,job,hold?'unverified':notSent?'not_sent':'stopped')
    finishRun(store,id,status,time,issue)
    finishTurn(store,job,status,output,message)
    if (confirmed) store.run("UPDATE events SET seen=1 WHERE source='agent' AND key=?",'runner-hold:'+id)
    if (status==='succeeded' && !managed(job) && !missionJob(job) && before?.dispatched && !store.demo)
      finishEvidence(store,job,text,time)
    if (note) proposeNote(store, { ...note, scope:job.space, job:id, origin:job.agent })
    if (!missionJob(job) && !(managed(job) && store.one('SELECT 1 FROM step_attempts WHERE job=?',id))) store.emit({ source:'agent', key:'end:' + id, kind:state[1], space:job.space, job:id,
      title:managed(job)?'交互会话 · '+(status==='succeeded'?'本轮完成':state[0]):job.space + ' · #' + id + ' ' + state[0],
      body:managed(job)?'请打开原会话查看。':message || (remote ? '结果已保存在本机，请打开任务详情查看。' : line(text, 180)) })
    store.markDirty(job.space)
    return store.job(id)
  })
}

// Local CLI and workbench only. The acknowledgement releases this reservation,
// not the files, and never starts another attempt of the same job.
export function verify(store, id, { stopped, reason = '' }) {
  check(process.env.SUPER_POKEMON_WORKER !== '1', '执行进程无权核实任务，请在本机工作台或终端操作')
  check(stopped === true, '请明确确认目标进程已经停止，解除占用不会回滚文件')
  check(typeof reason === 'string' && reason.length <= 240 && reason === redact(reason), '核实依据应在 240 字以内，请移除凭据')
  return store.tx(() => {
    const job = store.job(id)
    check(job.status === 'unverified', '只能解除待核实任务的占用')
    const time = now()
    const record = dispatchRecord(store, id)
    check(record && !record.released, '未找到待核实的占用记录')
    store.run(`UPDATE job_dispatch SET released=?,basis='verified',reason=?,outcome='stopped' WHERE job=?`,
      time, line(reason, 240) || '本机用户确认目标进程已停止', id)
    store.run('UPDATE jobs SET status=?,updated=? WHERE id=?', job.stop ? 'cancelled' : 'interrupted', time, id)
    store.run("UPDATE runner_runs SET link='verified' WHERE job=?",id)
    store.run('UPDATE runner_keys SET lookup=NULL,seal=NULL WHERE job=?',id)
    // Keep local execution duration separate from time spent awaiting review.
    store.run("UPDATE execution_records SET finished=? WHERE kind='job' AND ref=?", record.disconnected, id)
    endCopy(store,job,'stopped')
    verifyRun(store,id,job.stop ? 'cancelled' : 'interrupted',time)
    finishTurn(store,job,job.stop?'cancelled':'interrupted')
    store.run('UPDATE events SET seen=1 WHERE job=?', id)
    store.emit({ key:'verified:' + id, job:id, space:job.space, seen:true,
      title:'任务 #' + id + ' 已由本机用户核实并解除占用', body:'文件变更未回滚。' })
    store.markDirty(job.space)
    return store.job(id)
  })
}
export function feedback(store, id, value) {
  return store.tx(() => {
    const job = store.job(id)
    check(!managed(job),'交互消息不参与工作区反馈')
    check(!missionJob(job),'请在超级任务中核实步骤与成果')
    check(job.status === 'succeeded' && ['useful', 'revise'].includes(value), '只可评价成功返回的任务')
    if (job.feedback === value) return job
    const delta = Number(value === 'useful') - Number(job.feedback === 'useful')
    for (const ref of JSON.parse(job.inputs)) {
      if (ref.id) store.run('UPDATE notes SET useful=max(0,useful+?) WHERE id=?', delta, ref.id)
    }
    store.run('UPDATE jobs SET feedback=?,updated=? WHERE id=?', value, now(), id)
    store.run('UPDATE events SET seen=1 WHERE job=?', id)
    store.markDirty(job.space)
    return store.job(id)
  })
}
export function recover(store) {
  store.tx(() => {
    // An incomplete hold must stay locked, but a local user can still
    // verify it. Leave all missing timestamps and identities unknown.
    store.run(`INSERT INTO job_dispatch(job,connection)
      SELECT id,'unknown' FROM jobs WHERE status='unverified'
      AND NOT EXISTS (SELECT 1 FROM job_dispatch WHERE job=jobs.id)`)
    // Local agents run in detached process groups too. When the daemon
    // crashed, it never observed the group exit and cannot safely unlock it.
    for (const job of store.many("SELECT id,stop,plan FROM jobs WHERE status='running'")) {
      const record = dispatchRecord(store, job.id)
      const pending = preparing(record)
      const receipt = store.one('SELECT run_id FROM runner_runs WHERE job=?',job.id)
      if (receipt || approvedDestination(job.plan)?.runner || store.one('SELECT 1 FROM runner_keys WHERE job=?',job.id)) {
        const intact = receipt && receipt.run_id===currentRun(store,job.id) && record?.dispatched
        holdRunner(store,job.id,new RunnerError(intact?'interrupted':!receipt && pending?'lookup':'inconsistent').message)
        continue
      }
      const reason = pending ? (job.stop ? '任务已取消，未发送任务' : '目标检查期间值守进程中断，未发送任务') :
        '值守进程曾中断。请核对实际变更，不会自动重放。'
      settle(store, job.id, 'interrupted', '', reason, null, pending ? 'not_sent' : 'unknown')
    }
  })
}
