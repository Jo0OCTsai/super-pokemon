import { createHash } from 'node:crypto'
import { check, clean, line, now, redact } from './common.mjs'
import { initialRoute, routeReason, routeRecord } from './router.mjs'
import { enqueueRecord, startRecord, finishRecord } from './records.mjs'
import { blockingJob, nextAvailable } from './scheduler.mjs'
import { acceptsContainer, destination, approvedDestination } from './targets.mjs'
import { contextFor, extractCandidate, proposeNote } from './memory.mjs'
import { protocolFor } from './harness.mjs'
import { currentRun, finishRun, recordDispatch, startRun, verifyRun } from './activity.mjs'

function permissions(store, space, agent) {
  return { mode:space.mode, agent, personal:space.personal, policy:space.policy, refs:space.refs,
    vault:store.config.vault, summary:space.summary, override:store.config.agents[agent] ?? null,
    ...(space.output === 'text' ? {output:'text'} : {}) }
}
export function planOf(store, space, agent, prompt, items) {
  const excerpts = items ?? contextFor(store,space,prompt).payload.items
  const input = createHash('sha256').update(JSON.stringify([prompt,excerpts])).digest('hex')
  return JSON.stringify({ version:3, space:space.id, ...destination(space), ...permissions(store,space,agent), input })
}
// Keep the complete prepared plan in memory through preflight. Reconstructing
// it from the *later* configuration would lose the actual command and mode.
export function authorizedPlan(store, job, space, items) {
  if (!store.agents.includes(job.agent) || job.space !== space.id) return
  try {
    const plan = planOf(store,space,job.agent,job.prompt,items)
    if (job.plan === plan) return plan
    // Match v2 choices exactly. Its original approval did not bind excerpts,
    // but the inputs prepared now must still match at the time of delivery.
    if (space.kind !== 'ssh-docker' && !space.resource && !space.containerId &&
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
  const prompt = clean(input.prompt, 6001)
  check(prompt && prompt.length <= 6000, '任务字数应为 1 至 6000')
  check(redact(prompt) === prompt, '任务疑似包含凭据，请移除后再提交')
  return store.tx(() => {
    if (event) {
      const found = store.one('SELECT * FROM jobs WHERE event=?', event)
      if (found) return found
    }
    const route = recommendation ?? initialRoute(store, { ...input, prompt })
    const space = input.space || route.space
    const s = space ? store.requireSpace(space) : null
    const agent = input.agent || (route.space === space && route.agent) || s?.agent || null
    if (agent) check(store.agents.includes(agent), 'Agent 未注册')
    const reason = routeReason(route, space, agent)
    const time = now()
    const jobId = store.run('INSERT INTO jobs(space,agent,prompt,origin,event,status,reason,created,updated,parent) ' +
      "VALUES(?,?,?,?,?,'proposed',?,?,?,?)", space, agent, prompt, origin, event, reason, time, time, parent).lastInsertRowid
    store.run('INSERT INTO job_routes(job,recommendation,initial_space,initial_agent) VALUES(?,?,?,?)',
      jobId, JSON.stringify(route), space, agent)
    if (event) store.run('UPDATE events SET job=? WHERE id=?', jobId, event)
    else if (origin !== 'planner') store.emit({ source: origin, key: 'proposal:' + jobId, kind: 'proposal',
      title: '任务 #' + jobId + ' 待确认', body: prompt, space, job: jobId, seen: origin === 'manual' })
    store.markDirty(space)
    return store.job(jobId)
  })
}

// Only local interactive clients call approve. Incoming event adapters can only propose.
export function approve(store, id, edits = {}, followup = null, previewItems) {
  check(process.env.SUPER_POKEMON_WORKER !== '1', '执行进程无权批准任务，请在本机工作台或终端操作')
  return store.tx(() => {
    const job = store.job(id)
    check(job.status === 'proposed', '任务已处理，不能重复分发')
    const space = store.requireSpace(edits.space || job.space)
    const agent = edits.agent || ((!job.space || job.space === space.id) && job.agent) || space.agent
    check(store.agents.includes(agent), '请先选择可用的 Agent')
    const prompt = clean(edits.prompt ?? job.prompt, 6001)
    check(prompt && prompt.length <= 6000 && redact(prompt) === prompt, '请检查任务长度和敏感信息')
    const plan = planOf(store, space, agent, prompt, previewItems)
    const route = routeRecord(store, job)
    // A proposal from another client may have arrived without a target. Keep
    // the original recommendation intact when the reviewer asks for advice.
    if (followup && route) store.run('UPDATE job_routes SET recommendation=? WHERE job=?',
      JSON.stringify({ ...route.recommendation, followup }), id)
    const reason = route ? routeReason(followup ?? route.followup ?? route.recommendation, space.id, agent)
      : (job.space !== space.id || job.agent !== agent ? '已手动更改执行目标' : job.reason)
    const time = now()
    store.run("UPDATE jobs SET status='queued',agent=?,space=?,prompt=?,updated=?,plan=?,reason=? WHERE id=?",
      agent, space.id, prompt, time, plan, reason, id)
    if (job.prompt !== prompt) store.run('UPDATE job_routes SET prompt_edited=1 WHERE job=?', id)
    enqueueRecord(store, 'job', id, time)
    store.run('UPDATE events SET seen=1 WHERE job=?', id)
    store.markDirty(job.space)
    store.markDirty(space.id)
    return store.job(id)
  })
}
export function retry(store, id, correction = '') {
  return store.tx(() => {
    const job = store.job(id)
    const held = job.space && blockingJob(store, store.requireSpace(job.space), { unverifiedOnly:true })
    check(!held, '任务 #' + held?.id + ' 仍占用相关资源，请先核实现场')
    check(['failed', 'cancelled', 'interrupted', 'succeeded'].includes(job.status), '请先等待任务结束')
    const item = store.one('SELECT * FROM plan_items WHERE job=?',id)
    const next = submit(store, {
      space: job.space, agent: job.agent, parent: id, origin: item ? 'planner' : 'manual',
      prompt: job.prompt + (clean(correction) ? '\n补充要求：' + clean(correction, 1000) : ''),
    })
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
    if (job.status === 'running') {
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
        finishRecord(store, 'job', id, time, null, job.updated)
        store.run(`INSERT INTO job_dispatch(job,cancel_requested,connection,outcome,released,basis)
          VALUES(?,?,'not_sent','not_sent',?,'not_sent')`, id, time, time)
      }
      store.run('UPDATE events SET seen=1 WHERE job=?', id)
    }
    store.markDirty(job.space)
    return store.job(id)
  })
}
function review(store, job, reason = '配置或任务资料发生变化，请复核') {
  finishRun(store,job.id,'proposed',now())
  // The vault only exports titles with an active or executed approval.
  store.run("UPDATE jobs SET status='proposed',plan=NULL,started=NULL,reason=?,updated=? WHERE id=?", reason, now(), job.id)
  store.run('UPDATE job_routes SET reviews=reviews+1 WHERE job=?', job.id)
  store.run("DELETE FROM execution_records WHERE kind='job' AND ref=?", job.id)
  store.run('DELETE FROM job_dispatch WHERE job=?', job.id)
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

export function claim(store) {
  return store.tx(() => {
    if (store.get('paused')) return
    const live = store.one("SELECT (SELECT count(*) FROM jobs WHERE status='running') + (SELECT count(*) FROM plans WHERE status='running') AS n").n
    if (live >= store.config.parallel) return
    const next = nextAvailable(store)
    const job = next && store.job(next.id)
    if (!job) return
    const space = store.requireSpace(job.space)
    if (!authorizedPlan(store, job, space)) return review(store, job)
    const started = now()
    store.run("UPDATE jobs SET status='running',started=?,updated=? WHERE id=?", started, started, job.id)
    store.run("INSERT INTO job_dispatch(job,connection) VALUES(?,'preparing')", job.id)
    startRecord(store, 'job', job.id, job.updated, started, store.config.timeoutSeconds)
    const runId = startRun(store,job,protocolFor(store.config,job.agent,space),started)
    store.markDirty(job.space)
    return { ...store.job(job.id), runId }
  })
}
// Commit before handing over the input. A crash immediately after this
// transaction leaves an intentional conservative hold, even before spawn.
export function beginDispatch(store, job, sources, containerId = null, prepared, { simulated = false } = {}) {
  return store.tx(() => {
    const current = store.job(job.id)
    check(current.status === 'running' && !current.stop, '任务已取消或中断')
    const space = store.requireSpace(current.space)
    check(preparing(dispatchRecord(store, job.id)), '任务已派发')
    if (job.runId) check(currentRun(store,job.id) === job.runId,'执行尝试已失效')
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
    const holder = blockingJob(store, store.requireSpace(current.space), { except:job.id })
    if (holder) {
      review(store, current, '任务 #' + holder.id + ' 已占用相关目录或共享资源，未发送任务')
      return false
    }
    const time = now()
    check(store.run(`UPDATE job_dispatch SET dispatched=?,connection='sent',container_id=?
      WHERE job=? AND connection='preparing'`, time, containerId, job.id).changes, '任务已派发')
    saveInputs(store, job.id, sources)
    recordDispatch(store,job.id,time)
    return true
  })
}

export function saveInputs(store, id, sources) {
  store.tx(() => {
    const refs = sources.map(s => ({ id: s.id, scope: s.scope, ref: s.ref }))
    check(store.run("UPDATE jobs SET inputs=? WHERE id=? AND status='running'", JSON.stringify(refs), id).changes,
      '任务没有在执行')
    for (const s of refs) if (s.id) store.run('UPDATE notes SET hits=hits+1 WHERE id=?', s.id)
  })
}
export function dispatchRecord(store, id) {
  return store.one(`SELECT dispatched,cancel_requested AS cancelRequested,disconnected,connection,
    outcome,released,basis,reason,container_id AS containerId FROM job_dispatch WHERE job=?`, id) ?? null
}

// A local process ending is not proof that an ssh or docker target has exited.
// Only the trusted execution adapter can provide evidence, never task output.
export function settle(store, id, status, output = '', error = '', issue = null, evidence = null) {
  return store.tx(() => {
    const job = store.job(id)
    if (job.status !== 'running') return job // stale callback after recovery or manual verification
    const remote = approvedDestination(job.plan)?.kind !== 'local'
    const time = now()
    const complete = status === 'succeeded' || evidence === 'target_exit' || (!remote && evidence === 'local_exit')
    // Missing metadata is never evidence of a preflight. Preserve a record
    // for the local reviewer even if an older client omitted the row.
    const before = dispatchRecord(store,id)
    if (!before) store.run("INSERT INTO job_dispatch(job,connection,cancel_requested) VALUES(?,'unknown',?)",
      id, job.stop ? job.updated : null)
    const notSent = evidence === 'not_sent' && preparing(before)
    const hold = (remote || evidence === 'unknown' || evidence === 'not_sent') && !complete && !notSent
    if (job.stop && !complete && (!hold || status !== 'interrupted')) status = 'cancelled'
    const connection = notSent ? 'not_sent' : complete ? 'closed' : status === 'interrupted' ? 'interrupted' :
      issue === 'timeout' ? 'timeout' : job.stop ? 'cancelled' : hold ? 'lost' : 'closed'
    if (status === 'interrupted') issue = 'interrupted'
    if (hold) status = 'unverified'
    const state = {
      succeeded:['完成，待验收', 'success'], failed:['执行失败', 'error'],
      interrupted:['中断，请检查现场', 'error'], cancelled:['已取消', 'info'],
      unverified:['执行状态待核实，资源仍受保护', 'error'],
    }[status]
    check(state, '结束状态无效')
    const { text, note } = status === 'succeeded' ? extractCandidate(clean(redact(output), 48000)) : { text:'' }
    const message = hold ? ({
      cancelled:'已请求取消，本机连接已结束',timeout:'执行超时，本机连接已结束',
      interrupted:'后台曾中断',lost:'连接异常结束',
    })[connection] + (remote ? '，当时未收到目标退出状态。' : '，无法确认本机进程组已停止。') : line(redact(error), 1000)
    const outcome = hold ? 'unknown' : notSent ? 'not_sent' : status
    const basis = hold ? null : notSent ? 'not_sent' : remote ? 'target_exit' : 'local_exit'
    store.run(`UPDATE job_dispatch SET connection=?, disconnected=?, outcome=?, released=?, basis=? WHERE job=?`,
      connection, time, outcome, hold ? null : time, basis, id)
    store.run('UPDATE jobs SET status=?,result=?,error=?,updated=? WHERE id=?', status, text, message, time, id)
    finishRecord(store, 'job', id, hold ? null : time, issue)
    finishRun(store,id,status,time,issue)
    if (note) proposeNote(store, { ...note, scope:job.space, job:id, origin:job.agent })
    store.emit({ source:'agent', key:'end:' + id, kind:state[1], space:job.space, job:id,
      title:job.space + ' · #' + id + ' ' + state[0],
      body:message || (remote ? '结果已保存在本机，请打开任务详情查看。' : line(text, 180)) })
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
    // Keep local execution duration separate from time spent awaiting review.
    store.run("UPDATE execution_records SET finished=? WHERE kind='job' AND ref=?", record.disconnected, id)
    verifyRun(store,id,job.stop ? 'cancelled' : 'interrupted',time)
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
    for (const job of store.many("SELECT id,stop FROM jobs WHERE status='running'")) {
      const record = dispatchRecord(store, job.id)
      const pending = preparing(record)
      const reason = pending ? (job.stop ? '任务已取消，未发送任务' : '目标检查期间值守进程中断，未发送任务') :
        '值守进程曾中断。请核对实际变更，不会自动重放。'
      settle(store, job.id, 'interrupted', '', reason, null, pending ? 'not_sent' : 'unknown')
    }
  })
}
