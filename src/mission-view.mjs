import { proposalList, decideProposal } from './mission-proposals.mjs'
import { check } from './common.mjs'
import { stamp } from './environment-fs.mjs'
import { trusted } from './environment-ledger.mjs'
import { attentionSteps, missionRow, sealedReport, versionRow, stepRows, attemptRow, granted, terminal } from './mission-ledger.mjs'
import { compareResults } from './mission-comparison.mjs'
import { attemptDetails, missionReport } from './mission-report.mjs'
import { createMission, missionAction, planMission, saveWorkflow } from './missions.mjs'
import { handoffAction, handoffRow, incoming } from './handoffs.mjs'
import { templateNames, templateWorkflow } from './workflow-templates.mjs'
import { differences } from './workflows.mjs'
import { verificationRules } from './workflow-targets.mjs'
import { suggestionFor } from './mission-recovery.mjs'
import { controlDemo, demoOptions } from './mission-demo.mjs'
import { failureKind } from './mission-quality.mjs'

const attention=attentionSteps.map(s=>"'"+s+"'").join(',')
const rows='id,title,status,reason,revision,started,deadline,created,updated,generation,accepted,reworks,simulated'
export function listMissions(db,{before,limit=60,archive=false}={}) {
  check(Number.isInteger(limit) && limit>0 && limit<=100,'每页最多 100 项')
  return db.many('SELECT rowid AS cursor,'+rows+',substr(goal,1,180) AS excerpt,'+
    '(SELECT count(*) FROM workflow_steps WHERE mission=m.id AND revision=m.revision) AS total,'+
    "(SELECT count(*) FROM workflow_steps WHERE mission=m.id AND revision=m.revision AND status='succeeded') AS done,"+
    "(SELECT count(*) FROM workflow_steps WHERE mission=m.id AND revision=m.revision AND status='running') AS running,"+
    '(SELECT count(*) FROM workflow_steps WHERE mission=m.id AND revision=m.revision AND status IN ('+attention+')) AS waiting,'+
    '(SELECT max(seq) FROM mission_events WHERE mission=m.id) AS event FROM missions m WHERE '+
    (archive?'':"m.status<>'archived' AND ")+'rowid<? ORDER BY rowid DESC LIMIT ?',before ?? Number.MAX_SAFE_INTEGER,limit)
}
export function missionBoard(db) {
  const items=listMissions(db)
  let rules=[],issue=''
  try { rules=verificationRules(db) } catch (err) { issue=err.message }
  const pending=db.many("SELECT id,title,status,reason,revision,updated FROM missions WHERE status IN ('awaiting_review','awaiting_acceptance') "+
    "OR (status IN ('paused','running','cancelling','draft') AND ((status<>'running' AND reason<>'') OR EXISTS "+
    '(SELECT 1 FROM workflow_steps WHERE mission=missions.id AND revision=missions.revision AND status IN ('+attention+')))) '+
    'ORDER BY updated DESC LIMIT 100')
  for (const m of pending) m.needs=db.many(
    'SELECT status,step,reason FROM workflow_steps WHERE mission=? AND revision=? AND status IN ('+attention+') ORDER BY position',
    m.id,m.revision)
  const latestEvent=db.one('SELECT coalesce(max(seq),0) AS seq FROM mission_events').seq
  const lastDecision=db.one('SELECT coalesce(max(id),0) AS id FROM authorization_records').id
  return {items,pending,requests:proposalList(db),rules,issue,latestEvent,lastDecision,templates:templateNames}
}
// Project only the columns a history page needs. In particular, listing a
// handoff never reads the selected text, the archive, or a remote file.
const historyViews=new Map([
  ['events',['mission_events','seq','seq,step,kind,detail,created']],
  ['versions',['workflow_revisions','revision','seal,created']],
  ['attempts',['step_attempts','rowid','id,step,kind,ordinal,created,finished,status,stale,job,session,environment,artifact,reason']],
  ['grants',['authorization_records','id','id,kind,subject,scope,granted,revoked']],
  ['operations',['effect_queue','rowid','id,attempt,kind,status,retries,due,created,claimed,finished,reason']],
  ['handoffs',['handoffs','rowid','id,kind,upstream,downstream,artifact,status,reason,created,updated,seal']],
])
export function missionLog(db,{id,view='events',before=Number.MAX_SAFE_INTEGER,limit=32}) {
  const [table,key,columns]=check(historyViews.get(view),'请选择 events、versions、attempts、grants、operations 或 handoffs')
  check(Number.isSafeInteger(limit) && limit>0 && limit<=100 && Number.isSafeInteger(before) && before>0,'请核对历史游标，每页最多 100 项')
  return db.read(()=>{
    missionRow(db,id)
    const rows=db.many('SELECT '+key+' AS cursor,revision,'+columns+' FROM '+table+
      ' WHERE mission=? AND '+key+'<? ORDER BY '+key+' DESC LIMIT ?',id,before,limit+1)
    const items=rows.slice(0,limit)
    return {id,view,items,next:rows.length>limit?items.at(-1).cursor:null}
  })
}
export function missionDetail(db,id,revision) {
  return db.read(()=>{
    const m=missionRow(db,id)
    const number=revision ?? m.revision
    check(revision==null || Number.isSafeInteger(number) && number>0 && number<=m.revision,'找不到计划版本')
    const historical=number!==m.revision
    const v=number?versionRow(db,m,number):null
    const previous=number>1?versionRow(db,m,number-1):null
    const current={id,revision:number}
    const steps=stepRows(db,current).map(c=>{
      const attempt=c.attempt?attemptRow(db,c.attempt):null
      const activity=attempt?.job?db.one('SELECT status,started,updated,stop FROM jobs WHERE id=?',attempt.job):null
      return {...c,confirm:historical?null:v.seal+'.'+m.generation+'.'+c.generation,allowed:granted(db,current,'execute',c.step,v.seal),
        rework:m.revision===number && !terminal(m.status)?suggestionFor(db,m,v,c):undefined,
        failure:['failed','blocked','unverified'].includes(c.status)?failureKind(c.reason):null,
        current:attempt && {...attemptDetails(db,attempt),activity,handoffs:incoming(db,attempt.id)}}
    })
    const history=db.many("SELECT id,revision,step,status,kind,ordinal,created,finished,stale,job,session,environment,artifact,reason FROM step_attempts "+
      "WHERE mission=? ORDER BY created DESC,rowid DESC LIMIT 128",id)
    const events=db.many('SELECT * FROM mission_events WHERE mission=? ORDER BY seq DESC LIMIT 64',id)
    const authorizations=db.many('SELECT * FROM authorization_records WHERE mission=? AND revision=? ORDER BY id DESC LIMIT 256',id,number)
    const revisions=db.many('SELECT revision,seal,created FROM workflow_revisions WHERE mission=? ORDER BY revision DESC LIMIT 64',id)
    const effects=db.many('SELECT * FROM effect_queue WHERE mission=? AND revision=? ORDER BY created DESC LIMIT 128',id,number)
    const discards=db.many("SELECT q.id,q.reason,q.finished,q.revision,a.step,a.environment FROM effect_queue q "+
      "JOIN step_attempts a ON a.id=q.attempt WHERE q.mission=? AND q.kind='discard' AND q.status='failed' ORDER BY q.finished LIMIT 64",id)
    const planning=db.one('SELECT p.id,p.planner,p.status,p.error,p.stop FROM plans p JOIN mission_plans mp ON mp.plan=p.id '+
      'WHERE mp.mission=? ORDER BY p.id DESC LIMIT 1',id)
    const {specification,creation_hash,creation_key,proposal,report,report_seal,...base}=m
    const source=db.one('SELECT p.event,p.shared,e.source,e.space FROM mission_proposals p JOIN events e ON e.id=p.event WHERE p.mission=?',id)
    const diff=v?differences(previous,v):null
    if (diff) diff.affected=steps.filter(c=>!c.inherited).map(c=>c.step)
    return {...base,historical,viewedRevision:number,title:v?.spec.title ?? m.title,goal:v?.spec.goal ?? m.goal,source,...(db.demo?{demoOptions:demoOptions(db,id)}:{}),confirm:v && !historical?v.seal+'.'+m.generation:null,spec:v?.spec ?? m.spec,plan:v,proposal:!historical && proposal?JSON.parse(proposal):null,planning:historical?null:planning,
      comparison:compareResults(v,steps),reportDigest:report && number===m.revision?stamp(sealedReport(m)):null,steps,history,events,authorizations,revisions,effects,discards,
      diff,terminal:terminal(m.status),closed:!!m.accepted}
  })
}
export function listHandoffs(db,id) {
  return db.many('SELECT id,mission,revision,kind,upstream,downstream,artifact,status,reason,created,updated,generation,seal FROM handoffs '+
    (id?'WHERE mission=? ':'')+'ORDER BY updated DESC,rowid DESC LIMIT 100',...(id?[id]:[]))
}
export function missionApi(db,action,data={}) {
  trusted()
  const {id}=data
  switch (action) {
    case 'missions':return listMissions(db,data)
    case 'missionDecisions':return db.many(
      'SELECT r.id AS grantId,r.mission AS id,r.revision,r.kind,r.subject,r.granted,r.revoked,m.title,m.status '+
      'FROM authorization_records r JOIN missions m ON m.id=r.mission ORDER BY r.id DESC LIMIT 200')
    case 'mission':return missionDetail(db,id,data.revision)
    case 'missionLog':return missionLog(db,data)
    case 'missionDemo':return controlDemo(db,data)
    case 'missionTemplates':return templateNames
    case 'missionTemplate':return templateWorkflow(db,data.template,data.spec,data.artifact)
    case 'missionDismiss':return decideProposal(db,data.event,null)
    case 'missionCreate':return db.tx(()=>{
      const m=createMission(db,data.spec,data.key,data.workflow)
      if (data.event!=null) decideProposal(db,data.event,m,data.share)
      return {id:m.id,status:m.status,generation:m.generation}
    })
    case 'missionPlan':return planMission(db,id,data)
    case 'missionSave':return saveWorkflow(db,id,data)
    case 'missionAction': {
      const m=missionAction(db,id,data.action,data)
      return {id,status:m.status,revision:m.revision,generation:m.generation}
    }
    case 'missionReport':return missionReport(db,id)
    case 'missionAttempt':return db.read(()=>attemptDetails(db,attemptRow(db,id)))
    case 'handoffs':return listHandoffs(db,data.mission)
    case 'handoff':return db.read(()=>handoffRow(db,id))
    case 'handoffAction':return handoffAction(db,id,data.action,data)
    default:throw new Error('未知的协作操作')
  }
}
