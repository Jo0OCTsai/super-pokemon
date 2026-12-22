import { now } from './common.mjs'
import { sessionVersion } from './session-spec.mjs'
import { count, publicReport, requireRunner, RunnerError, time } from './runner-contract.mjs'

// Only validated observations may pin a later dispatch. The optional v2
// capability result is informational and never grants an invocation.
export function lastBinding(store,space) {
  if (space.environment) return
  const cached = store.one('SELECT instance,report FROM runner_checks WHERE space=?',space.id)
  if (!cached?.report) return
  try {
    requireRunner(publicReport(cached.report,space).instance===cached.instance,'inconsistent')
    return JSON.parse(cached.report).binding
  } catch { throw new RunnerError('inconsistent') }
}

export function recordCheck(store,space,report,error) {
  if (space.environment && !error) return
  const stamp = now()
  store.run(`INSERT INTO runner_checks(space,instance,checked,status,detail,report,retry,confirmed) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(space) DO UPDATE SET instance=excluded.instance,checked=excluded.checked,status=excluded.status,
    detail=excluded.detail,report=coalesce(excluded.report,report),retry=excluded.retry,
    confirmed=coalesce(excluded.confirmed,confirmed)`,
    space.id,space.runnerId,stamp,error?.code ?? 'ready',error?.message ?? '',report?JSON.stringify(report):null,
    error?.code==='capacity'?stamp+5000:null,report?stamp:null)
}
export function rememberInteraction(store,space,report,status) {
  if (space.environment) return
  const interaction={status,checked:now(),binding:report.binding}
  store.run('UPDATE runner_checks SET interaction=? WHERE space=?',JSON.stringify(interaction),space.id)
}
function checkedInteraction(row) {
  if (!row.interaction || !row.report) return null
  try {
    const {binding,checked,status}=JSON.parse(row.interaction)
    if (binding!==JSON.parse(row.report).binding || !time(checked)) return null
    const ok=status==='ready'
    const error=ok?null:new RunnerError(status)
    return {checked,version:ok?sessionVersion:null,available:ok,status:error?.code ?? 'ready',detail:error?.message ?? ''}
  } catch { return null }
}
export function runnerCheck(store,spaceId) {
  const row = store.one(`SELECT c.checked,c.confirmed,c.status,c.report,c.retry,c.instance,c.interaction,
    s.runner,s.runnerId,s.agentVersion,s.mode,s.containerId FROM runner_checks c JOIN spaces s ON s.id=c.space
    WHERE c.space=?`,spaceId)
  if (!row) return null
  const {checked,confirmed,status,report,retry} = row
  try {
    const failure = status==='ready' ? null : new RunnerError(status)
    requireRunner(row.instance===row.runnerId && (failure ? failure.code===status : report) && time(checked) &&
      (confirmed===null || time(confirmed)) && (retry===null || count(retry)),'inconsistent')
    return {checked,confirmed,status,detail:failure?.message ?? '',report:report && publicReport(report,row),retry,interaction:checkedInteraction(row)}
  } catch {
    return {checked:time(checked)?checked:null,confirmed:null,status:'inconsistent',
      detail:new RunnerError('inconsistent').message,report:null,retry:null}
  }
}
