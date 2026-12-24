// The period index is deliberately independent of snapshot(), of retention of a
// run's event stream and of the user's current workstation/Runner availability.
import { check, line, redact } from './common.mjs'
import { changeEvent, materialEvent } from './progress-schema.mjs'

export function projectCatalog(db) {
  return db.many(`WITH goals AS (
    SELECT p.value space,max(m.updated) last FROM missions m,
      json_each(CASE WHEN json_valid(m.specification) THEN m.specification END,'$.scope.spaces') p
    GROUP BY p.value),
    checked AS (SELECT j.space,max(c.confirmed) last FROM progress_confirmations c CROSS JOIN jobs j ON j.id=c.job GROUP BY j.space)
    SELECT s.id,s.label,substr(s.summary,1,220) summary,
    s.ssh='' AND s.container='' AND s.runner='' local,
    max(coalesce(g.last,0),coalesce((SELECT max(created) FROM jobs WHERE space=s.id),0),
        coalesce(c.last,0),
        coalesce((SELECT max(updated) FROM jobs WHERE space=s.id AND (status<>'succeeded' OR feedback IS NULL)),0),
        coalesce((SELECT max(touched) FROM sessions WHERE space=s.id),0),
        coalesce((SELECT max(updated) FROM notes WHERE scope=s.id AND status='saved' AND kind='knowledge'),0)
    ) last FROM spaces s LEFT JOIN goals g ON g.space=s.id LEFT JOIN checked c ON c.space=s.id ORDER BY last DESC,s.id`).map(p=>({
    ...p,label:line(redact(p.label)),summary:line(redact(p.summary),190),local:!!p.local && !db.demo,
  }))
}

export function selectProjects(catalog,{spaces,scope=spaces===undefined?'all':'selected'}={}) {
  check(['all','recent','selected'].includes(scope),'项目范围无效')
  check(scope==='selected' || spaces===undefined,'请核对项目范围与选择')
  if (scope==='all') return {projects:catalog,ids:null}
  if (scope==='recent') {
    const projects=catalog.filter(p=>p.last).slice(0,5)
    return {projects,ids:projects.map(p=>p.id)}
  }
  check(Array.isArray(spaces) && spaces.length && spaces.length<=catalog.length,'请至少选择一个已登记项目')
  const selected=new Set(spaces)
  const projects=catalog.filter(p=>selected.has(p.id))
  check(projects.length===spaces.length,'项目已变化，请重新选择范围')
  return {projects,ids:projects.map(p=>p.id)}
}

// updated can be a mere thumbs-up. Never use it as the time of a delivery.
// A newer run or retry outside the window changes *current* state only.
const dates=[
  ['jobs','id','created'],['jobs','id','updated',"status<>'succeeded' OR feedback IS NULL"],
  ...['queued','started','finished'].map(k=>['execution_records','ref',k,"kind='job'"]),
  ['execution_runs','job','started'],['execution_runs','job','finished'],
  ['progress_edits','job','reported'],
  ['execution_events e JOIN execution_runs r ON r.run_id=e.run_id','r.job','e.timestamp'],
  ['session_requests q JOIN session_turns t ON t.id=q.turn','t.job','q.created'],
  ['session_requests q JOIN session_turns t ON t.id=q.turn','t.job','q.decided'],
  ['progress_confirmations','job','confirmed'],['artifacts','job','created'],['artifacts','job','accepted'],
]
const rangeSelect=dates.map(([table,id,t,cond])=>`SELECT ${id} j,${t} t FROM ${table}
  WHERE ${t}>=:start AND ${t}<:end ${cond?'AND ('+cond+')':''}`).join(' UNION ALL ')
const currentSelect=`SELECT id j,updated t FROM jobs WHERE status IN ('proposed','running','queued','unverified','failed','interrupted')
  UNION ALL SELECT id,updated FROM jobs WHERE feedback='revise'
  UNION ALL SELECT job,reported FROM progress_edits
  UNION ALL SELECT job,created FROM artifacts WHERE job IS NOT NULL
  UNION ALL SELECT r.job,e.timestamp FROM
    (SELECT run_id,timestamp FROM execution_events WHERE (${materialEvent}) AND (${changeEvent})) e
    JOIN execution_runs r ON r.run_id=e.run_id`

function retryFamilies(db) {
  const root=new Map(),members=new Map()
  // Follow-ups, M4 transfers and related work also have a parent. The server
  // writes the retry route only for the recovery action.
  const edges=db.many(`SELECT j.id,j.parent FROM jobs j JOIN job_routes r ON j.id=r.job
    JOIN jobs p ON p.id=j.parent AND j.space IS p.space
    WHERE j.parent IS NOT NULL AND j.parent<j.id AND j.origin NOT IN ('session.turn','mission.step')
    AND p.origin NOT IN ('session.turn','mission.step') AND json_valid(r.recommendation)
    AND json_extract(r.recommendation,'$.kind')='retry' ORDER BY j.id`)
  for (const {id,parent} of edges) {
    const base=root.get(parent) || parent
    root.set(id,base)
    if (!members.has(base)) members.set(base,[base])
    members.get(base).push(id)
  }
  return {root,members}
}
const spaceFilter=(ids,column)=>ids?` AND ${column} IN (SELECT value FROM json_each(:spaces))`:''
const params=({ids,range,current})=>({...ids?{spaces:JSON.stringify(ids)}:{},...current?{}:{start:range.start,end:range.end}})

export function activityGroups(db,ctx,defer) {
  const {ids,current}=ctx
  const {root,members}=retryFamilies(db)
  const groups=new Map(),missions=new Map()
  function addMission(id,t) { missions.set(id,Math.max(missions.get(id)||0,t)) }
  // Aggregate by job before joining metadata. Plain returned jobs need no
  // attempt graph, approval or evidence inspection until they reach a page.
  const rows=db.db.prepare(`WITH activity AS (${current?currentSelect:rangeSelect}),
    latest AS (SELECT j,max(t) last FROM activity GROUP BY j)
    SELECT j.id,latest.last atTime,t.session,t.position,a.mission
    ${current?'':`,j.space,j.agent,substr(j.prompt,1,150) title,d.dispatched,r.simulated,
      (j.status='succeeded' AND j.origin NOT IN ('mission.step','session.turn') AND j.environment IS NULL
        AND j.feedback IS NOT 'revise' AND length(trim(j.result))>0 AND c.job IS NULL AND pe.job IS NULL AND NOT EXISTS
        (SELECT 1 FROM execution_events WHERE run_id=r.run_id AND (${materialEvent}))) simple`}
    FROM latest JOIN jobs j ON j.id=latest.j
    LEFT JOIN session_turns t ON t.job=j.id
    LEFT JOIN step_attempts a ON a.job=j.id
    ${current?'':`LEFT JOIN progress_confirmations c ON c.job=j.id LEFT JOIN progress_edits pe ON pe.job=j.id
      LEFT JOIN job_dispatch d ON d.job=j.id
      LEFT JOIN execution_runs r ON r.id=(SELECT id FROM execution_runs WHERE job=j.id ORDER BY id DESC LIMIT 1)`}
    WHERE (j.origin<>'mission.step' OR a.mission IS NOT NULL)
      AND (j.origin<>'session.turn' OR t.session IS NOT NULL OR a.mission IS NOT NULL)
    ${spaceFilter(ids,'j.space')}`).iterate(params(ctx))
  for (const row of rows) {
    const {id,atTime,session,position,mission}=row
    if (mission) {addMission(mission,atTime);continue}
    const base=session || root.get(id) || id
    if (row.simple && !session && !members.has(base) && defer(row)) continue
    const key=(session?'session:':'job:')+base
    if (!groups.has(key)) groups.set(key,{key,kind:session?'session':'job',id:base,at:0,history:[]})
    const g=groups.get(key)
    g.at=Math.max(g.at,atTime)
    g.history.push({job:id,position,at:atTime})
  }
  const turns=db.db.prepare(`SELECT t.job,t.position FROM session_turns t JOIN jobs j ON j.id=t.job
    WHERE t.session=? ORDER BY CASE j.status WHEN 'unverified' THEN 0 WHEN 'running' THEN 1
    WHEN 'queued' THEN 2 ELSE 3 END,t.position DESC LIMIT 1`)
  const owned=db.db.prepare('SELECT mission FROM step_attempts WHERE session=? LIMIT 1')
  for (const [key,g] of groups) {
    if (g.kind==='session') {
      const a=owned.get(g.id)
      if (a) {addMission(a.mission,g.at);groups.delete(key);continue}
      Object.assign(g,turns.get(g.id))
    } else {
      const family=members.get(g.id)
      g.job=family?.at(-1) || g.id
      if (family) g.attempts=family.length
    }
  }
  const goals=current?db.many("SELECT id,updated t FROM missions WHERE status NOT IN ('completed','cancelled','archived')"):
    db.many(`SELECT mission id,max(created) t FROM mission_events WHERE created>=:start AND created<:end GROUP BY mission
      UNION ALL SELECT id,updated FROM missions WHERE updated>=:start AND updated<:end
      UNION ALL SELECT id,created FROM missions WHERE created>=:start AND created<:end
      UNION ALL SELECT id,accepted FROM missions WHERE accepted>=:start AND accepted<:end`,{start:ctx.range.start,end:ctx.range.end})
  for (const {id,t} of goals) addMission(id,t)
  return {groups,missions}
}

// Queries fetch a single current execution per logical work item and short
// presentation fields. No transcript, account, native identifier or plan.
export function jobSummaries(db,groups) {
  if (!groups.size) return []
  const jobIds=JSON.stringify([...groups.values()].map(g=>g.job))
  return db.many(`SELECT j.id,j.space,j.agent,substr(j.prompt,1,150) title,j.origin,j.status,j.created,j.updated,j.stop,
    length(trim(j.result))>0 answered,j.feedback,j.environment,j.parent,j.event,
    d.dispatched,d.released,d.basis,d.outcome,d.connection,er.queued,coalesce(er.started,j.started) started,er.finished,er.issue,
    r.run_id runId,r.simulated,r.finished runEnd,r.status runStatus,r.started runStart,r.id runNumber,
    rr.link,rr.proof IS NOT NULL proof,rr.run_id runnerRun,
    c.confirmed,c.seal,pe.reported,je.recorded,CASE WHEN json_valid(je.claims) THEN json_array_length(je.claims) END claims,
    ms.id session,substr(ms.title,1,120) sessionTitle,ms.lifecycle,ms.offline,ms.simulated demoTurn,t.stage,t.position,t.run_id turnRun,
    (SELECT min(expires) FROM session_requests q WHERE q.turn=t.id AND q.run_id=t.run_id AND q.status='pending' AND q.expires>:now) pending,
    (SELECT max(timestamp) FROM execution_events WHERE run_id=r.run_id) lastEvent,
    (SELECT id FROM artifacts a WHERE a.job=j.id AND a.environment=j.environment ORDER BY a.created DESC,a.rowid DESC LIMIT 1) artifact
    FROM jobs j LEFT JOIN execution_records er ON er.kind='job' AND er.ref=j.id
    LEFT JOIN job_dispatch d ON d.job=j.id LEFT JOIN runner_runs rr ON rr.job=j.id
    LEFT JOIN execution_runs r ON r.id=(SELECT id FROM execution_runs WHERE job=j.id ORDER BY id DESC LIMIT 1)
    LEFT JOIN progress_confirmations c ON c.job=j.id LEFT JOIN progress_edits pe ON pe.job=j.id
    LEFT JOIN job_evidence je ON je.job=j.id
    LEFT JOIN session_turns t ON t.job=j.id LEFT JOIN managed_sessions ms ON ms.id=t.session AND ms.space=j.space
    WHERE j.id IN (SELECT value FROM json_each(:jobs))`,{jobs:jobIds,now:Date.now()})
}

export function otherRecords(db,ctx) {
  const {current,ids}=ctx
  const where=t=>current?'':` AND ${t}>=:start AND ${t}<:end`
  const proposals=db.many(`SELECT e.id,e.space,e.created atTime FROM mission_proposals p JOIN events e ON e.id=p.event
    WHERE p.decided IS NULL${where('e.created')}${spaceFilter(ids,'e.space')}`,params(ctx))
  // A standalone collection is a result, not another completed task. Ignore
  // archives already tracked by a workflow, even if that workflow was revised.
  const artifacts=db.many(`SELECT r.id,r.environment,e.space,r.created,r.accepted FROM artifacts r JOIN environments e ON r.environment=e.id
    WHERE r.job IS NULL AND NOT EXISTS (SELECT 1 FROM step_attempts WHERE artifact=r.id OR environment=r.environment)
    AND r.rowid=(SELECT rowid FROM artifacts WHERE environment=r.environment ORDER BY created DESC,rowid DESC LIMIT 1)
    ${current?'':'AND ((r.created>=:start AND r.created<:end) OR (r.accepted>=:start AND r.accepted<:end))'}
    ${spaceFilter(ids,'e.space')}`,params(ctx))
  if (current) return {proposals,artifacts,observations:[],notes:[]}
  const observations=db.many(`SELECT s.space,max(s.touched) atTime,count(*) n FROM sessions s JOIN spaces p ON p.id=s.space
    WHERE 1${where('s.touched')}${spaceFilter(ids,'s.space')} GROUP BY s.space`,params(ctx))
  const notes=db.many(`SELECT n.id,n.scope space,n.updated atTime,j.id job FROM notes n JOIN spaces p ON p.id=n.scope
    LEFT JOIN jobs j ON j.id=n.job AND j.space=n.scope WHERE n.status='saved' AND n.kind='knowledge' AND n.scope<>'personal'
    ${where('n.updated')}${spaceFilter(ids,'n.scope')}`,params(ctx))
  return {proposals,artifacts,observations,notes}
}
