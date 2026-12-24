import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { check, now, line, redact, privateDir } from './common.mjs'
import { exists, identity, managedPaths, stamp, readSafe } from './environment-fs.mjs'
import { templates, agentSource, agentGrant } from './environment-policy.mjs'
import { uuid, location } from './targets.mjs'

export const usablePhases=['ready','stopped','awaiting_review']
export const openPhases=[...usablePhases,'running','collecting','checking_agent','starting','stopping']
export const write=(db,fn)=>db.db.isTransaction ? fn() : db.tx(fn)
export const all=(db,sql,...args)=>db.many ? db.many(sql,...args) : db.all(sql,...args)
// Operations can hold the source or its declared shared resources before
// a job exists and after the last job has stopped. Keep these reservations
// distinct from live jobs. They neither consume slots nor fabricate a run.
export function lifecycleHolds(db) {
  return all(db,`SELECT id,space,phase,physical FROM environments WHERE
    phase IN ('requested','preparing','checking_image','creating_container','checking_agent','starting',
      'stopping','checking','cleaning','cleanup_failed','unknown') OR
    (phase IN ('failed','collecting','collection_failed') AND json_extract(resources,'$.running')=1)`)
}

export const trusted=()=>check(process.env.SUPER_POKEMON_WORKER!=='1','执行进程无权管理环境与成果，请在本机工作台或终端操作')
const columns=new Set(['resources','physical','phase','retained','cleanup','error','used','bytes','current_run'])

export function notice(db,e,kind,token,title) {
  db.emit?.({source:'environment',space:e.space,kind,key:e.id+':'+token,title,
    body:'请在「执行环境」中核对现场与成果。'})
}
function ledgerSeal(db,row) {
  const {seal,...data}=row
  const results=all(db,'SELECT id,seal,accepted FROM artifacts WHERE environment=? ORDER BY rowid',row.id)
  const receipts=all(db,'SELECT id,kind,token,status,detail,parameters,created,updated FROM environment_operations WHERE environment=? ORDER BY rowid',row.id)
  return stamp([data,results,receipts])
}
function checkpoint(db,id) {
  const row=db.one('SELECT * FROM environments WHERE id=?',id)
  const seal=ledgerSeal(db,row)
  db.run('UPDATE environments SET seal=? WHERE id=?',seal,id)
  if (db.policy) check(db.run('UPDATE registry.environments SET seal=?,revision=? WHERE id=? AND intent=?',
    seal,row.revision,id,row.intent).changes===1,'Runner 双库的环境登记不一致')
}
export function environmentRow(db,id) {
  const row=check(uuid(id) && db.one('SELECT * FROM environments WHERE id=?',id),'没有该执行环境，请核对原登记')
  const plan=JSON.parse(row.plan)
  const resources=JSON.parse(row.resources)
  check(row.intent===stamp(plan) && row.seal===ledgerSeal(db,row) && plan.instance===row.instance &&
    plan.agent===row.agent && plan.space===row.space,'环境登记与资源摘要不一致，请保留现场核实')
  if (db.policy) {
    check(plan.transport==='runner' && !plan.simulated && plan.node===db.policy.node && uuid(plan.owner),
      '节点授权与环境所有者不一致，不能接管原资源')
    const claim=db.one('SELECT * FROM registry.environments WHERE id=?',id)
    check(row.instance===db.policy.instance && claim?.intent===row.intent && claim.revision===row.revision &&
      claim.seal===row.seal,'Runner 双库的环境登记不一致')
  } else {
    check(uuid(plan.owner) && plan.owner===db.environmentInstance && !!plan.simulated===!!db.demo &&
      (plan.transport==='runner' || (plan.transport==='local' && row.instance===plan.owner)),
    '控制端实例与环境所有者不一致，请保留原资源并检查备份')
  }
  return {...row,plan,resources}
}
export function updateEnvironment(db,id,changes) {
  return write(db,()=>{
    environmentRow(db,id)
    const keys=Object.keys(changes)
    check(keys.length && keys.every(k=>columns.has(k)),'环境状态字段无效')
    db.run('UPDATE environments SET '+keys.map(k=>k+'=?').join(',')+',updated=?,revision=revision+1 WHERE id=?',
      ...keys.map(k=>k==='resources'?JSON.stringify(changes[k]):changes[k]),now(),id)
    checkpoint(db,id)
    return environmentRow(db,id)
  })
}
export function operation(db,id,kind,token,status='pending',detail='',parameters={}) {
  return write(db,()=>{
    environmentRow(db,id)
    const time=now()
    const result=db.run('INSERT INTO environment_operations(id,environment,kind,token,status,detail,parameters,created,updated) VALUES(?,?,?,?,?,?,?,?,?) '+
      'ON CONFLICT(environment,kind,token) DO UPDATE SET status=excluded.status,detail=excluded.detail,updated=excluded.updated '+
      "WHERE environment_operations.status<>'done'",randomUUID(),id,kind,token,status,line(redact(detail),240),JSON.stringify(parameters),time,time)
    if (result.changes) checkpoint(db,id)
    return db.one('SELECT * FROM environment_operations WHERE environment=? AND kind=? AND token=?',id,kind,token)
  })
}
export function registerEnvironment(db,{id,key,plan}) {
  const intent=stamp(plan)
  return write(db,()=>{
    const prior=db.one('SELECT * FROM environments WHERE creation_key=? OR id=?',key,id)
    if (prior) {
      check(prior.intent===intent && prior.creation_key===key && prior.id===id,'创建标识已绑定其他环境或授权范围')
      return {existing:true,row:environmentRow(db,id)}
    }
    const time=now()
    if (db.policy) db.run('INSERT INTO registry.environments VALUES(?,?,0,?)',id,intent,'')
    db.run("INSERT INTO environments(id,creation_key,intent,space,agent,instance,plan,phase,created,updated) VALUES(?,?,?,?,?,?,?,'requested',?,?)",
      id,key,intent,plan.space,plan.agent,plan.instance,JSON.stringify(plan),time,time)
    checkpoint(db,id)
    operation(db,id,'create',intent)
    return {existing:false,row:environmentRow(db,id)}
  })
}
export function artifactRow(db,id) {
  const row=check(uuid(id) && db.one('SELECT * FROM artifacts WHERE id=?',id),'找不到这份成果')
  const {accepted,seal,...data}=row
  check(stamp(data)===seal,'成果元数据校验失败，请核实原始副本')
  return {...row,summary:JSON.parse(row.summary)}
}
export function results(db,id) {
  return all(db,'SELECT id FROM artifacts WHERE environment=? ORDER BY rowid DESC',id).map(r=>artifactRow(db,r.id))
}
export function saveArtifact(db,id,{artifactId,job=null,runId=null,session=null,turn=null,summary,created=now(),accepted=null}) {
  return write(db,()=>{
    const e=environmentRow(db,id)
    const prior=db.one('SELECT id FROM artifacts WHERE id=? OR (environment=? AND run_id=?)',artifactId,id,runId)
    if (prior) {
      const old=artifactRow(db,prior.id)
      check(prior.id===artifactId && old.environment===id && old.run_id===runId &&
        old.session===session && old.turn===turn && old.job===job && stamp(summary)===stamp(old.summary),'成果已登记且内容发生冲突')
      return old
    }
    const data={id:artifactId,environment:id,job,run_id:runId,session,turn,agent:e.agent,summary:JSON.stringify(summary),created}
    db.run('INSERT INTO artifacts(id,environment,job,run_id,session,turn,agent,summary,created,accepted,seal) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      ...Object.values(data),accepted,stamp(data))
    checkpoint(db,id)
    if (!accepted && !(!db.policy && job && db.one('SELECT 1 FROM step_attempts WHERE job=?',job))) notice(db,e,'success','artifact:'+artifactId,'新成果等待验收')
    return artifactRow(db,artifactId)
  })
}
export function markAccepted(db,artifactId,at=now()) {
  return write(db,()=>{
    const a=artifactRow(db,artifactId)
    environmentRow(db,a.environment)
    if (a.accepted) return a
    check(a.summary.complete,'收集范围不完整，不能验收为可交付成果')
    db.run('UPDATE artifacts SET accepted=? WHERE id=? AND accepted IS NULL',at,a.id)
    checkpoint(db,a.environment)
    operation(db,a.environment,'accept',a.id,'done')
    return artifactRow(db,a.id)
  })
}

export function copyLocation(e) {
  const {plan,resources:r}=e
  const docker=plan.mode==='docker'
  const container=docker?r.containerId:''
  check(r.work && r.copyId && !r.incomplete && (!docker || /^[a-f0-9]{64}$/.test(container)),'没有核实工作副本或容器身份')
  return {root:docker?plan.template.workdir:r.work,container,containerId:container,resource:''}
}
export function quickCheck(home,e) {
  if (e.plan.simulated) return
  const {parent,storage,work}=managedPaths(home,e.id,e.plan)
  const {resources:r}=e
  check(r.work===work && identity(storage)===r.storageId && identity(parent)===r.parentId &&
    privateDir(storage)===storage && privateDir(parent)===parent && identity(work)===r.copyId,
  '工作副本已丢失或被替换，请核实原环境')
  const receipt=JSON.parse(readSafe(join(parent,'owner.json'),16384))
  check(receipt.id===e.id && receipt.intent===e.intent && receipt.copyId===r.copyId &&
    receipt.parentId===r.parentId && receipt.storageId===r.storageId && receipt.work===work,
  '工作副本所有者与原始登记不符，请核实原环境')
  if (r.repo) {
    check(identity(r.repo.dir)===r.repo.adminId && identity(r.repo.common)===r.repo.commonId &&
      stamp(receipt.repo)===stamp(r.repo) &&
      readSafe(join(work,'.git'),8192).toString()==='gitdir: '+r.repo.dir+'\n' &&
      readSafe(join(r.repo.dir,'gitdir'),8192).toString().trimEnd()===join(work,'.git') &&
      readSafe(join(r.repo.dir,'locked'),256).toString().trimEnd()==='super-pokemon:'+e.id,
    '工作树元数据身份、指针或锁已变化')
  }
  if (r.profileId && !r.profileRemoved) check(identity(join(parent,'profile'))===r.profileId,'原生历史目录身份已变化')
}

export function checkOrigin(e) {
  if (e.plan.simulated) return
  const {source}=e.plan
  const {repo}=source
  check(identity(source.root)===source.sourceId && (repo?
    identity(repo.dir)===repo.adminId && identity(repo.common)===repo.commonId:
    !exists(join(source.root,'.git'))),'来源仓库或物理目录已变化，请核实原环境')
}
// Matching a saved authorization is read-only, even for an offline node.
// Acquisition still rechecks the actual resources before any launch.
export function authorizedSource(db,source,e,agent) {
  const space=agentSource(source,e.agent,e.plan.agentMode)
  const {plan}=e
  if (!db.demo) check(stamp(plan.adapter)===stamp(agentGrant(db.config,e.agent,plan.mode,!!space.runner)),
    '自定义 Agent 程序、参数或环境变量范围已变化，请核实原配置')
  check(e.space===space.id && (!agent || e.agent===agent) && plan.source.root===space.root &&
    (space.runnerId || db.environmentInstance)===e.instance && plan.agentMode===space.mode &&
    plan.output===space.output && plan.version===(space.agentVersion || '') &&
    plan.owner===db.environmentInstance && (plan.node===(space.runner || 'local') || db.demo && plan.simulated && plan.node==='demo-lab') &&
    plan.resource===(space.resource || '') && plan.transport===space.transport && !!plan.simulated===!!db.demo && !space.container &&
    e.cleanup==='none' && openPhases.includes(e.phase),'执行环境不可用、目标或权限已改变，请核实原环境')
  return space
}
export function executionSpace(db,spaceId,id,agent) {
  const source=db.requireSpace(spaceId)
  if (!id) return source
  const e=environmentRow(db,id)
  const space=authorizedSource(db,source,e,agent)
  const {plan}=e
  check(!e.resources.removed,'容器已经回收，不能在新容器中冒充原环境')
  check(!db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='session_clear'",id),
    '此副本绑定的会话已清理，请查看已保存的成果或回收原资源')
  if (!space.runner) {
    if (plan.template && !db.demo) {
      const current=templates(db.config.environmentTemplates).find(t=>t.id===plan.template.id)
      check(current && stamp(current)===stamp(plan.template),'容器模板或权限已变化，请核实原环境')
    }
    checkOrigin(e)
    quickCheck(db.home,e)
  }
  return {...space,...location({...space,...copyLocation(e)}),environment:id,intent:e.intent,
    environmentMode:plan.mode,physical:e.physical,agent:e.agent,
    ...(e.resources.receipt?{receipt:stamp(e.resources.receipt),verification:!!e.resources.receipt.verification}:{})}
}
export const bindingOf=space=>space.environment?{environment:space.environment,intent:space.intent,physical:space.physical,
  ...(space.receipt?{receipt:space.receipt,verification:space.verification}:{})}:{}
// A task may narrow the project's permission. It cannot expand it, or
// override the policy of a copy, managed session or remote environment.
export function taskSpace(space,analysisOnly,{transfer,commands}={}) {
  if (!analysisOnly && !transfer && !commands) return space
  check(space.kind==='local' && !space.environment && !space.runner && !space.workflow,'仅本机原目录可以单独限制分析模式')
  return {...space,...(analysisOnly || transfer?{mode:'plan',projectMode:space.mode}:{}),
    ...(transfer?{transfer}:{}),...(commands?{commands:true}:{})}
}
export function forJob(db,job) {
  const space=executionSpace(db,job.space,job.environment,job.agent)
  if (job.origin==='mission.step') return {...space,workflow:true}
  if (job.origin==='session.turn' || !job.plan) return space
  const plan=JSON.parse(job.plan)
  return taskSpace(space,!!plan?.projectMode,plan || {})
}
export function reserveCopy(db,job,runId) {
  if (!job.environment) return
  const e=environmentRow(db,job.environment)
  check(usablePhases.includes(e.phase) && !e.current_run && e.cleanup==='none','该工作副本已被占用')
  updateEnvironment(db,e.id,{current_run:runId,phase:'checking_agent',used:now(),error:''})
  const turn=db.one('SELECT session,id AS turn FROM session_turns WHERE job=?',job.id)
  operation(db,e.id,'execute',runId,'pending','',{job:job.id,session:turn?.session ?? null,turn:turn?.turn ?? null})
}
// Archive identities survive clearing local message and interaction history.
export function executionReference(db,id,runId) {
  const op=db.one("SELECT parameters FROM environment_operations WHERE environment=? AND kind='execute' AND token=?",id,runId)
  const ref=JSON.parse(check(op,'缺少执行与成果的关联依据').parameters)
  check(Number.isSafeInteger(ref.job) && ref.job>0 &&
    (ref.session===null && ref.turn===null || uuid(ref.session) && uuid(ref.turn)),'执行与会话关联依据异常')
  return ref
}
export function copyPhase(db,job,phase) {
  if (!job.environment) return
  const e=environmentRow(db,job.environment)
  check(!job.runId || job.runId===e.current_run,'执行环境已绑定其他尝试')
  updateEnvironment(db,e.id,{phase,used:now()})
}
export function endCopy(db,job,kind) {
  if (!job.environment) return
  const e=environmentRow(db,job.environment)
  const run=e.current_run
  if (!run || !db.one('SELECT 1 FROM execution_runs WHERE job=? AND run_id=?',job.id,run)) return
  const failedBoot=e.plan.mode==='docker' && e.plan.transport==='local' && (e.phase==='starting' || e.resources.running)
  const unknown=kind==='unverified'
  const collect=kind==='stopped' || (kind==='not_sent' && e.resources.running && e.plan.transport==='local')
  operation(db,e.id,'execute',run,unknown?'unknown':kind==='waiting'?'pending':'done')
  if (collect) operation(db,e.id,'collect',run)
  updateEnvironment(db,e.id,{current_run:unknown || collect ? run : null,used:now(),
    phase:unknown?'unknown':collect?'collecting':failedBoot?'unknown':'ready'})
}
