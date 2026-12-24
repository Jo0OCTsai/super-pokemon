import { randomUUID } from 'node:crypto'
import { agentActivity } from './agent-events.mjs'
import { check, now } from './common.mjs'

export const activityLimits = Object.freeze({ retained:512, closed:200, days:30, batch:256, interval:200, page:100 })
const runFields = 'run_id AS runId, job AS jobId, agent, protocol, started, finished, status, seq, simulated'
const eventFields = 'seq, timestamp, type, status, summary, tool_call_id AS toolCallId, duration_ms AS durationMs, metadata, remote_seq AS remoteSeq'

// Sequence numbers are allocated by the control plane, in the same transaction
// as the rows they describe. A retried write cannot create a second delivery.
function append(store,runId,rows,verified = false) {
  if (!rows.length) return
  const run = store.one('UPDATE execution_runs SET seq=seq+? WHERE run_id=? AND '+
    (verified ? "status='unverified'" : 'finished IS NULL')+' RETURNING seq,job,simulated',rows.length,runId)
  if (!run) return // No writes from an obsolete worker after recovery.
  const insert = store.db.prepare('INSERT INTO execution_events(run_id,seq,timestamp,type,status,summary,tool_call_id,duration_ms,metadata,remote_seq) VALUES(?,?,?,?,?,?,?,?,?,?)')
  let seq = run.seq - rows.length, edit = 0
  for (const row of rows) {
    insert.run(runId,++seq,row.timestamp,row.type,row.status,row.summary,row.toolCallId ?? null,
      row.durationMs ?? null,row.metadata ? JSON.stringify(row.metadata) : null,row.remoteSeq ?? null)
    if (row.type==='file_changed' || row.type==='tool_completed' && row.status==='completed' &&
      ['edit','write'].includes(row.metadata?.action)) edit=Math.max(edit,row.timestamp)
  }
  // A short monitor window must not make a pending change look verified.
  // Only keep the last indication on the job. No file names or event copy.
  if (edit && !run.simulated && !store.demo) store.run(`INSERT INTO progress_edits(job,reported)
    SELECT id,? FROM jobs WHERE id=? AND origin<>'mission.step'
    ON CONFLICT(job) DO UPDATE SET reported=max(reported,excluded.reported)`,edit,run.job)
  if (seq > activityLimits.retained) {
    store.run('DELETE FROM execution_events WHERE run_id=? AND seq<=?',runId,seq-activityLimits.retained)
  }
}

export function startRun(store,job,protocol,started,reserved) {
  const runId = reserved || randomUUID()
  if (reserved && store.run("UPDATE execution_runs SET status='running' WHERE job=? AND run_id=? AND status='queued' AND finished IS NULL",
    job.id,runId).changes) return runId
  store.run("INSERT INTO execution_runs(run_id,job,agent,protocol,started,status,simulated) VALUES(?,?,?,?,?,'running',?)",
    runId,job.id,job.agent,protocol,started,Number(!!store.demo))
  append(store,runId,[{timestamp:started,type:'run_started',status:'running',summary:'领取任务，开始检查执行环境'}])
  return runId
}

// Only the authenticated Runner consumer calls this, inside its cursor
// transaction. Project observations again at the local trust boundary.
export function appendRemote(store,runId,events,gap) {
  const rows = []
  if (gap) rows.push({timestamp:now(),type:'runner_gap',status:'warning',
    summary:'Runner 活动已超出保留窗口，缺少远端 #'+gap.from+' 至 #'+gap.to})
  for (const {seq,event} of events) {
    const safe = agentActivity(event) ?? {type:'warning',status:'warning',summary:'已跳过不支持的 Runner 活动'}
    rows.push({...safe,timestamp:now(),remoteSeq:seq})
  }
  append(store,runId,rows)
}

// A restored cursor alone is insufficient if its local event transaction
// is missing. Only a bounded prefix or a whole closed attempt may be pruned.
export function remoteActivityIntact(store,row) {
  const run = store.one('SELECT seq FROM execution_runs WHERE job=? AND run_id=?',row.job,row.run_id)
  if (!run) return !!row.proof
  const {n,lo,hi,remote,first,last} = store.one(`SELECT count(*) n,min(seq) lo,max(seq) hi,
    count(remote_seq) remote,min(remote_seq) first,max(remote_seq) last FROM execution_events WHERE run_id=?`,row.run_id)
  if (n!==Math.min(run.seq,activityLimits.retained) || hi!==run.seq || lo!==hi-n+1) return false
  if (remote>row.cursor-row.gaps || last>row.cursor || (lo===1 && remote!==row.cursor-row.gaps)) return false
  return !remote || (first>=1 && (row.gaps>0 || (last===row.cursor && last-first+1===remote)))
}

export function runnerTransition(store,jobId,status,summary) {
  const runId = currentRun(store,jobId)
  if (!runId) return
  if (store.run('UPDATE execution_runs SET status=? WHERE run_id=? AND status<>?',status,runId,status).changes) {
    append(store,runId,[{timestamp:now(),type:status==='unverified'?'run_unverified':
      status==='queued'?'runner_waiting':'runner_reconnected',status,summary}])
  }
}

export function currentRun(store,jobId) {
  return store.one('SELECT run_id AS runId FROM execution_runs WHERE job=? AND finished IS NULL',jobId)?.runId
}

export function recordDispatch(store,jobId,timestamp,existing=false) {
  const runId = currentRun(store,jobId)
  if (runId) append(store,runId,[{timestamp,status:'info',type:existing?'runner_found':'input_permitted',
    summary:existing?'已找回 Runner 原执行，仅查询进度':'目标复核通过，放行任务输入'}])
}

export function finishRun(store,jobId,status,timestamp,issue) {
  const runId = currentRun(store,jobId)
  if (!runId) return // Pre-v4 tasks have no activity to reconstruct.
  const summary = {
    succeeded:'任务完成，待验收', failed:issue === 'timeout' ? '执行超时' : '执行失败，请查看错误提示',
    cancelled:'任务已取消', interrupted:'执行中断，请检查现场', proposed:'未发出任务，已退回确认',
    unverified:'未确认目标停止，相关资源仍受保护',
  }[status]
  const type = status === 'unverified' ? 'run_unverified' : 'run_completed'
  append(store,runId,[{timestamp,type,status,summary}])
  store.run('UPDATE execution_runs SET status=?,finished=? WHERE run_id=?',status,timestamp,runId)
  if (status !== 'unverified') trimClosed(store)
}
export function verifyRun(store,jobId,status,timestamp) {
  const runId = store.one("SELECT run_id AS runId FROM execution_runs WHERE job=? AND status='unverified'",jobId)?.runId
  if (!runId) return
  append(store,runId,[{timestamp,type:'run_verified',status,summary:'本机用户已核实停止，解除占用'}],true)
  store.run('UPDATE execution_runs SET status=?,finished=coalesce(finished,?) WHERE run_id=?',status,timestamp,runId)
  trimClosed(store)
}

// Enforce the count bound even if jobs finish faster than the periodic TTL
// sweep. Each transition adds at most one eligible attempt.
function trimClosed(store) {
  store.run("DELETE FROM execution_runs WHERE id=(SELECT id FROM execution_runs WHERE finished IS NOT NULL AND status<>'unverified' AND NOT EXISTS (SELECT 1 FROM environments WHERE current_run=execution_runs.run_id) ORDER BY finished DESC,id DESC LIMIT 1 OFFSET ?)",activityLimits.closed)
}

// Never wait on another writer on a stdout callback or a progress timer.
// The final batch instead shares the existing retryable settlement transaction.
function tryWrite(store,write) {
  const previous = store.one('PRAGMA busy_timeout').timeout
  try {
    store.db.exec('PRAGMA busy_timeout=0')
    store.tx(write)
    return true
  } catch (error) {
    if ((error?.errcode & 255) !== 5) throw error
    return false
  } finally { store.db.exec('PRAGMA busy_timeout='+previous) }
}

export function activityBuffer(store,runId) {
  let pending = [], timer, skipped = false, closed = false
  function schedule() {
    if (!timer && !closed) timer = setTimeout(() => {
      timer = null
      try {
        if (tryWrite(store,()=>append(store,runId,batch()))) {
          pending = []
          skipped = false
        } else schedule()
      } catch {
        // A monitor failure must never throw out of the daemon's timer.
        skipped = true
      }
    },activityLimits.interval)
  }
  function batch() {
    if (!skipped) return pending
    return [{timestamp:pending[0]?.timestamp ?? now(),type:'warning',status:'warning',summary:'部分活动未能及时记录，显示最近记录'},...pending]
  }
  return {
    push(input) {
      if (closed) return
      const row = agentActivity(input)
      if (!row) return
      if (pending.length >= activityLimits.batch) {
        pending.splice(0,activityLimits.batch/4)
        skipped = true
      }
      pending.push(row)
      schedule()
    },
    close() {
      closed = true
      clearTimeout(timer)
      const entries = batch()
      return () => append(store,runId,entries)
    },
  }
}

export function pruneActivities(store,time = now()) {
  const cutoff = time-activityLimits.days*86400000
  // Keep open/unverified attempts independently of age. Bound work per tick.
  const victims = store.many("SELECT id FROM execution_runs WHERE finished IS NOT NULL AND status<>'unverified' AND NOT EXISTS (SELECT 1 FROM environments WHERE current_run=execution_runs.run_id) AND finished<? ORDER BY finished,id LIMIT 8",cutoff)
  if (victims.length) tryWrite(store,()=>{
    for (const {id} of victims) store.run("DELETE FROM execution_runs WHERE id=? AND finished IS NOT NULL AND status<>'unverified'",id)
  })
}

function eventOf(row,run) {
  if (row.remoteSeq==null) delete row.remoteSeq
  return {id:run.runId+':'+row.seq,jobId:run.jobId,runId:run.runId,agent:run.agent,...row,
    metadata:row.metadata ? JSON.parse(row.metadata) : null}
}

export function attempts(store,jobId) {
  return store.many('SELECT '+runFields+' FROM execution_runs WHERE job=? ORDER BY id DESC LIMIT ?',jobId,activityLimits.closed+1)
}

export function currentActivity(store,jobId) {
  const run = store.one('SELECT '+runFields+' FROM execution_runs WHERE job=? ORDER BY id DESC LIMIT 1',jobId)
  if (!run) return null
  const row = store.one('SELECT '+eventFields+' FROM execution_events WHERE run_id=? ORDER BY seq DESC LIMIT 1',run.runId)
  const latest = row ? eventOf(row,run) : null
  const active = !run.finished && latest?.type !== 'agent_completed' ? store.many(
    "SELECT s.summary,s.timestamp,s.tool_call_id AS toolCallId,s.metadata FROM execution_events s WHERE s.run_id=? AND s.type='tool_started' "+
    "AND NOT EXISTS (SELECT 1 FROM execution_events e WHERE e.run_id=s.run_id AND e.tool_call_id=s.tool_call_id AND e.type='tool_completed') "+
    'ORDER BY s.seq DESC',run.runId) : []
  const lastFailure = !run.finished ? store.one(
    "SELECT seq,summary,timestamp FROM execution_events WHERE run_id=? AND status='failed' ORDER BY seq DESC LIMIT 1",run.runId) : null
  return {runId:run.runId,seq:run.seq,protocol:run.protocol,simulated:!!run.simulated,latest,lastFailure:lastFailure ?? null,
    activeTool:active.length ? {...active[0],metadata:JSON.parse(active[0].metadata)} : null,activeCount:active.length}
}

// With no cursor, return the latest page. after is exclusive, ascending.
// before is exclusive and pages backwards. Every response is chronological.
export function executionEvents(store,{id,runId,after,before,limit = 50}) {
  check(Number.isSafeInteger(limit) && limit > 0 && limit <= activityLimits.page,'事件页大小应为 1 至 '+activityLimits.page)
  check(after == null || before == null,'不能同时指定前后游标')
  for (const value of [after,before]) check(value == null || (Number.isSafeInteger(value) && value >= 0),'事件序号无效')
  check(runId == null || (typeof runId === 'string' && /^[\da-f-]{36}$/.test(runId)),'执行标识无效')
  return store.read(()=>{
    const {status} = store.job(id)
    const run = runId == null
      ? store.one('SELECT '+runFields+' FROM execution_runs WHERE job=? ORDER BY id DESC LIMIT 1',id)
      : check(store.one('SELECT '+runFields+' FROM execution_runs WHERE job=? AND run_id=?',id,runId),'该任务没有这次执行记录')
    if (!run) return {jobId:id,status,runId:null,events:[],hasEarlier:false,hasMore:false,truncated:false,nextSeq:0}
    const firstSeq = store.one('SELECT min(seq) AS n FROM execution_events WHERE run_id=?',run.runId).n
    const issueSeq = store.one("SELECT coalesce(max(seq) FILTER (WHERE type IN ('tool_completed','error','run_unverified')),max(seq)) AS n "+
      "FROM execution_events WHERE run_id=? AND status IN ('failed','warning','unverified','interrupted')",run.runId).n
    const rows = store.many('SELECT '+eventFields+' FROM execution_events WHERE run_id=? AND seq '+
      (after != null ? '> ? ORDER BY seq' : '< ? ORDER BY seq DESC')+' LIMIT ?',run.runId,after ?? before ?? run.seq+1,limit)
    if (after == null) rows.reverse()
    const nextSeq = rows.at(-1)?.seq ?? after ?? 0
    const runner = store.one('SELECT node,instance,phase,link,confirmed,reason,cursor,high,acked,gaps FROM runner_runs WHERE run_id=?',run.runId)
    return {jobId:id,status,runId:run.runId,agent:run.agent,protocol:run.protocol,simulated:!!run.simulated,
      ...(runner ? {runner} : {}),
      runStatus:run.status,firstSeq,lastSeq:run.seq,issueSeq,nextSeq,truncated:firstSeq>1,hasEarlier:rows[0]?.seq>firstSeq,
      hasMore:nextSeq<run.seq,events:rows.map(row=>eventOf(row,run))}
  })
}
