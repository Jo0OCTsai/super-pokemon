import { check, clean, line, now, redact } from './common.mjs'
import { initialRoute, routeReason, routeRecord } from './router.mjs'
import { enqueueRecord, startRecord, finishRecord } from './records.mjs'
import { nextAvailable } from './scheduler.mjs'
import { extractCandidate, proposeNote } from './memory.mjs'

export function planOf(store, space, agent) {
  return JSON.stringify({
    kind: space.kind, target: space.target, root: space.root, mode: space.mode, agent,
    personal: space.personal, policy: space.policy, refs: space.refs, vault: store.config.vault,
    summary: space.summary, override: store.config.agents[agent] ?? null,
  })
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
export function approve(store, id, edits = {}, followup = null) {
  return store.tx(() => {
    const job = store.job(id)
    check(job.status === 'proposed', '任务已处理，不能重复分发')
    const space = store.requireSpace(edits.space || job.space)
    const agent = edits.agent || ((!job.space || job.space === space.id) && job.agent) || space.agent
    check(store.agents.includes(agent), '请先选择可用的 Agent')
    const prompt = clean(edits.prompt ?? job.prompt, 6001)
    check(prompt && prompt.length <= 6000 && redact(prompt) === prompt, '请检查任务长度和敏感信息')
    const plan = planOf(store, space, agent)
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
    if (job.status === 'running') store.run('UPDATE jobs SET stop=1,updated=? WHERE id=?', now(), id)
    else {
      check(['queued', 'proposed'].includes(job.status), '任务已结束')
      const time = now()
      store.run("UPDATE jobs SET status='cancelled',updated=? WHERE id=?", time, id)
      if (job.status === 'queued') finishRecord(store, 'job', id, time, null, job.updated)
      store.run('UPDATE events SET seen=1 WHERE job=?', id)
    }
    store.markDirty(job.space)
    return store.job(id)
  })
}
export function claim(store) {
  return store.tx(() => {
    if (store.get('paused')) return
    const live = store.one("SELECT (SELECT count(*) FROM jobs WHERE status='running') + (SELECT count(*) FROM plans WHERE status='running') AS n").n
    if (live >= store.config.parallel) return
    const busy = store.many("SELECT s.kind,s.root,s.target FROM spaces s JOIN jobs j ON j.space=s.id WHERE j.status='running'")
    const queued = store.many("SELECT j.id,j.space,s.kind,s.root,s.target FROM jobs j JOIN spaces s ON s.id=j.space " +
      "WHERE j.status='queued' ORDER BY j.updated,j.id")
    // Two registrations can refer to a checkout and a subdirectory of that checkout.
    const next = nextAvailable(queued, busy)
    const job = next && store.job(next.id)
    if (!job) return
    const space = store.requireSpace(job.space)
    if (!store.agents.includes(job.agent) || job.plan !== planOf(store, space, job.agent)) {
      store.run("UPDATE jobs SET status='proposed',reason='配置发生变化，请复核',updated=? WHERE id=?", now(), job.id)
      store.run('UPDATE job_routes SET reviews=reviews+1 WHERE job=?', job.id)
      store.run("DELETE FROM execution_records WHERE kind='job' AND ref=?", job.id)
      store.emit({ key: 'changed:' + job.id + ':' + now(), kind: 'proposal', job: job.id, space: job.space,
        title: '配置变化，请重新确认任务 #' + job.id })
      return
    }
    const started = now()
    store.run("UPDATE jobs SET status='running',started=?,updated=? WHERE id=?", started, started, job.id)
    startRecord(store, 'job', job.id, job.updated, started, store.config.timeoutSeconds)
    store.markDirty(job.space)
    return store.job(job.id)
  })
}
export function saveInputs(store, id, sources) {
  store.tx(() => {
    const refs = sources.map(s => ({ id: s.id, scope: s.scope, ref: s.ref }))
    store.run("UPDATE jobs SET inputs=? WHERE id=? AND status='running'", JSON.stringify(refs), id)
    for (const s of refs) if (s.id) store.run('UPDATE notes SET hits=hits+1 WHERE id=?', s.id)
  })
}
export function settle(store, id, status, output = '', error = '', issue = null) {
  return store.tx(() => {
    const job = store.job(id)
    check(job.status === 'running', '任务没有在执行')
    if (job.stop && status !== 'interrupted') status = 'cancelled'
    const state = {
      succeeded: ['完成，待验收', 'success'], failed: ['执行失败', 'error'],
      interrupted: ['中断，请检查现场', 'error'], cancelled: ['已取消', 'info'],
    }[status]
    check(state, '结束状态无效')
    const safe = clean(redact(output), 48000)
    const { text, note } = status === 'succeeded' ? extractCandidate(safe) : { text: safe }
    const message = line(redact(error), 1000)
    const finished = now()
    store.run('UPDATE jobs SET status=?,result=?,error=?,updated=? WHERE id=?', status, text, message, finished, id)
    finishRecord(store, 'job', id, finished, status === 'failed' ? issue : status === 'interrupted' ? 'interrupted' : null)
    if (note) proposeNote(store, { ...note, scope: job.space, job: id, origin: job.agent })
    store.emit({ source: 'agent', key: 'end:' + id, kind: state[1], space: job.space, job: id,
      title: job.space + ' · #' + id + ' ' + state[0], body: message || line(text, 180) })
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
    for (const job of store.many("SELECT id FROM jobs WHERE status='running'")) {
      settle(store, job.id, 'interrupted', '', '值守进程曾中断。请核对本地或远端的实际变更后再重试，不会自动重放。')
    }
  })
}
