import { location } from './targets.mjs'
import { now } from './common.mjs'
import { resourceIndex, waitingReasons } from './scheduler.mjs'
import { executionRecord } from './records.mjs'
import { currentActivity } from './activity.mjs'
import { runnerStatus } from './runner-sync.mjs'

export function daemonOnline(service) {
  return !!service?.owner && now() - service.heartbeat < 15000
}

// Don't derive concurrency from the paged lists in the workbench. The view
// includes plans but never dsh sessions or proposals awaiting confirmation.
const runnerSpaces = store => new Set(store.many("SELECT id FROM spaces WHERE runner<>''").map(s=>s.id))
function liveLoad(store,remote=runnerSpaces(store)) {
  const daemon = store.services().daemon
  const rows = store.many(`
    SELECT 'job' AS kind, j.id, j.space, j.environment, j.agent, j.status, j.stop, substr(j.prompt,1,160) AS title,
      CASE WHEN j.status='queued' THEN j.updated ELSE r.queued END AS queued,
      j.started, r.timeout_seconds AS timeoutSeconds, d.disconnected, d.connection, r.issue
    FROM jobs j LEFT JOIN execution_records r ON r.kind='job' AND r.ref=j.id
    LEFT JOIN job_dispatch d ON d.job=j.id
    WHERE j.status IN ('running','queued','unverified')
    UNION ALL
    SELECT 'plan', p.id, NULL, NULL, p.planner, p.status, p.stop, substr(p.goal,1,160),
      p.created, r.started, r.timeout_seconds, NULL, NULL, r.issue
    FROM plans p LEFT JOIN execution_records r ON r.kind='plan' AND r.ref=p.id
    WHERE p.status IN ('running','queued')
    ORDER BY queued, id`)
  const load = {
    online:daemonOnline(daemon), blocked:store.config.parallel==null || !!daemon?.state.includes('配置异常'),
    paused:store.get('paused',false), limit:store.config.parallel,
    running:rows.filter(r=>r.status==='running').sort((a,b)=>a.started-b.started),
    unverified:rows.filter(r=>r.status==='unverified'),
    queued:rows.filter(r=>r.status==='queued'),
  }
  for (const row of [...load.running,...load.unverified,...load.queued]) {
    if (row.kind!=='job') continue
    if (row.status==='running') row.activity = currentActivity(store,row.id)
    if (!remote.has(row.space)) continue
    const runner = runnerStatus(store,row.id,store.job(row.id))
    if (runner) row.runner = runner
    if (runner && row.status==='unverified') row.activity = currentActivity(store,row.id)
  }
  if (!load.queued.length && !load.unverified.length) return load
  const index = resourceIndex(store)
  for (const row of load.unverified) {
    const place = index.reservations.get(row.id)
    row.destination = place ? location(place) : null
    row.warning = '目标可能仍在写入，相关资源保持占用。核实进程已停止后方可解除，不会回滚文件。'
    row.verify = 'spm verify ' + row.id + ' --stopped'
  }
  for (const row of load.queued) row.reasons = waitingReasons(row, load, index)
  return load
}

export function executionMonitor(store) {
  return store.read(() => {
    const remote = runnerSpaces(store)
    const load = liveLoad(store,remote)
    const recent = store.many(`
      SELECT r.kind, r.ref AS id, j.space, j.environment, coalesce(j.agent,p.planner) AS agent,
        coalesce(j.status,p.status) AS status, substr(coalesce(j.prompt,p.goal),1,160) AS title,
        substr(coalesce(j.error,p.error),1,160) AS error, r.queued, coalesce(j.started,r.started) AS started,
        r.finished, r.timeout_seconds AS timeoutSeconds, r.issue,
        CASE WHEN d.basis='verified' THEN d.released END AS verified
      FROM execution_records r
      LEFT JOIN jobs j ON r.kind='job' AND j.id=r.ref
      LEFT JOIN job_dispatch d ON d.job=j.id
      LEFT JOIN plans p ON r.kind='plan' AND p.id=r.ref
      WHERE r.finished IS NOT NULL
      ORDER BY r.finished DESC, r.ref DESC, r.kind LIMIT 50`)
    for (const row of recent) {
      const runner = row.kind==='job' && remote.has(row.space) && runnerStatus(store,row.id)
      if (runner) row.runner = runner
    }
    const sessionJobs=store.db.prepare(`SELECT t.session AS sessionId,t.stage,t.revision,
      (SELECT count(*) FROM session_requests a WHERE a.turn=t.id AND a.status='pending' AND a.expires>?) AS waiting
      FROM session_turns t WHERE t.job=?`)
    for (const row of [...load.running,...load.queued,...load.unverified,...recent]) {
      if (row.kind==='job') Object.assign(row,sessionJobs.get(now(),row.id))
      if (row.environment) row.environmentPhase=store.one('SELECT phase FROM environments WHERE id=?',row.environment)?.phase
    }
    return { ...load, recent }
  })
}

export function executionDetail(store, kind, item) {
  const record = executionRecord(store, kind, item.id)
  if (item.status === 'queued' || item.status === 'running') {
    const row = liveLoad(store)[item.status].find(r=>r.kind===kind && r.id===item.id)
    if (row) return { queued:row.queued, started:row.started, finished:null,
      timeoutSeconds:row.timeoutSeconds, reasons:row.reasons || [] }
  }
  if (kind === 'job' && item.started && !record?.started) return { ...record, started:item.started }
  return record
}
