import { missionCopy, protectCopy } from './mission-ledger.mjs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { check, contains, configAt, now, redact, which } from './common.mjs'
import { compatibleVersion, sessionEligibility } from './session-spec.mjs'
import { destination, uuid } from './targets.mjs'
import { disk } from './environment-worker.mjs'
import { requireFreeSource } from './scheduler.mjs'
import { checkWorkRoot } from './environment-paths.mjs'
import { stamp, inventoryNames, exportBytes, identity, privateChild, exists, resourceLock } from './environment-fs.mjs'
import { templates, choices, copyModes, agentSource, agentGrant } from './environment-policy.mjs'
import { executionSpace, authorizedSource, trusted, environmentRow, artifactRow, results, registerEnvironment, updateEnvironment,
  usablePhases, write, operation, notice, all, quickCheck } from './environment-ledger.mjs'
import { archiveInput, ensureIdle, acceptArtifact, collectEnvironment, prepareEnvironment, inspectEnvironment,
  recoverEnvironment, cleanupEnvironment, diskInput, expireEnvironment, reviewTime } from './environment-provider.mjs'
import { artifactDiff, artifactBytes, artifactManifest } from './artifact-store.mjs'

export function environmentTemplates(store) {
  trusted()
  return templates(store.demo ? [{id:'node24',name:'Node.js 24 · 演示',image:'demo/node:24',imageId:'sha256:'+'a'.repeat(64),
    uid:1000,agents:{codex:'0.179.0',claude:'2.1.282',pi:'0.87.0',dsh:'0.2.1-rc.3'},reports:['reports/tests.json']}] :
    store.config.environmentTemplates)
}
export function capability(space) {
  if (!space || space.container) return {modes:[],reason:'已有容器只支持原目录执行，请登记来源宿主工作区'}
  if (space.ssh && !space.runner) return {modes:[],reason:'SSH 直连保留原执行方式，远端管理需要已授权的 Runner'}
  return {modes:copyModes,remote:!!space.runner}
}
// Cheap presence checks for the picker. The hashed preview and creation
// independently re-inspect repository, executable, image and node identities.
export function supportedCopies(root,modes,available,simulated=false) {
  if (simulated) return modes
  if (!which('git')) return []
  const marker=exists(join(root,'.git'))
  return modes.filter(m=>m==='worktree' ? marker?.isDirectory() || marker?.isFile() :
    m!=='docker' || available.length>0 && !!which('docker'))
}
export async function capabilitiesFor(store,{space:id,agent}) {
  trusted()
  const primary=store.requireSpace(id)
  const space=agentSource(primary,agent)
  const caps=capability(space)
  if (!caps.modes.length) return {...caps,templates:[],sessionTemplates:{}}
  if (!store.demo) store.config=configAt(store.home)
  const options=caps.remote ? await (await import('./runner-environment-client.mjs')).remoteCapabilities(store,space) :
    {...caps,templates:environmentTemplates(store)}
  if (!caps.remote) {
    options.modes=supportedCopies(space.root,copyModes,options.templates,!!store.demo)
    if (!options.modes.length) options.reason='独立副本和成果归档需要节点安装 Git'
  }
  const managed={...space,container:'managed',environmentMode:'docker'}
  const sessionTemplates={}
  if (options.modes.includes('docker') && options.sessions!==false) {
    for (const agent of store.agents) {
      if (Object.hasOwn(store.config.agents,agent) ||
        !sessionEligibility(store.config,managed,agent,!!store.demo).available) continue
      sessionTemplates[agent]=options.templates.filter(t=>compatibleVersion({bin:agent},t.agents[agent])).map(t=>t.id)
    }
  }
  if (caps.remote && primary.agent!==space.agent) options.direct=false
  return {...options,sessionTemplates}
}

export async function nodePreview(db,space,data,{available,root,limits={},owner,grants}) {
  const opts=choices(data,available,limits)
  const {mode,base,template,reports,days,autoCleanup}=opts
  const adapter=agentGrant(db.policy ?? db.config,data.agent,mode,!!db.policy)
  checkWorkRoot(db,root ?? db.home+'-work',space.root)
  const {source,storage,free}=await disk('inspectSource',{home:db.home,root:space.root,mode,storage:root,base,refs:template?.credentials})
  const engine=template?await (await import('./managed-docker.mjs')).checkEngine(template):null
  const plan={space:space.id,agent:data.agent,agentMode:space.mode,version:space.agentVersion || '',output:space.output,
    transport:db.policy?'runner':'local',instance:db.policy?.instance ?? db.environmentInstance,
    mode,source,storage,template,engine,days,reports,autoCleanup,adapter,simulated:false,
    ...(grants?{grants}:{}),owner:owner ?? db.environmentInstance,node:db.policy?.node || 'local',resource:space.resource || ''}
  return {plan,stamp:stamp(plan),free}
}
export async function previewEnvironment(store,data) {
  trusted()
  if (!store.demo) store.config=configAt(store.home)
  const space=agentSource(store.requireSpace(data.space),data.agent,data.access)
  const agent=data.agent || space.agent
  const options={...data,agent}
  const caps=capability(space)
  check(caps.modes.includes(data.mode),caps.reason || '不支持这个环境组合')
  check(store.agents.includes(agent) && (!space.runner || space.agent===agent),'请使用此工作区授权的 Agent')
  if (store.demo) return (await import('./environment-demo.mjs')).previewDemo(store,space,options,environmentTemplates(store))
  if (space.runner) return (await import('./runner-environment-client.mjs')).remotePreview(store,space,options)
  return nodePreview(store,space,options,{available:environmentTemplates(store),root:store.config.workingCopyRoot})
}
export async function createEnvironment(store,data,{id,beforeRegister}={}) {
  trusted()
  const key=data.key || randomUUID()
  check(typeof key==='string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(key) && redact(key)===key,'环境创建标识无效')
  const prior=store.one('SELECT id,intent FROM environments WHERE creation_key=?',key)
  if (prior) {
    check(prior.intent===data.stamp,'创建标识已绑定其他授权')
    return {...environmentDetail(store,prior.id),duplicate:true}
  }
  const {plan,stamp:expected}=await previewEnvironment(store,data)
  check(expected===data.stamp && expected===stamp(plan),'请先预览并确认本次基线、来源和权限，环境配置已改变或缺少预览')
  const {existing,row}=store.tx(()=>{
    const prior=store.one('SELECT id FROM environments WHERE creation_key=?',key)
    beforeRegister?.()
    const space=agentSource(store.requireSpace(data.space),plan.agent,plan.agentMode)
    check((space.agentVersion || '')===plan.version,'Runner 版本已变化，请重新预览')
    check(space.root===plan.source.root && space.mode===plan.agentMode && space.output===plan.output &&
      (space.runner ? space.runnerId===plan.instance && space.runner===plan.node : plan.transport==='local'),'工作区目标已变化，请重新核对')
    if (!prior) requireFreeSource(store,plan)
    return registerEnvironment(store,{id:prior?.id || id || randomUUID(),key,plan})
  })
  if (!existing) {
    if (plan.transport==='runner') await (await import('./runner-environment-client.mjs')).remoteCreate(store,row)
    else await prepareEnvironment(store,row.id)
  }
  return environmentDetail(store,row.id)
}
function environmentView(store,e) {
  const {plan,resources:r}=e
  const ref=store.one('SELECT id,lifecycle FROM managed_sessions WHERE environment=?',e.id)
  const usage=store.one("SELECT count(*) n FROM jobs WHERE environment=? AND status IN ('queued','running','unverified')",e.id).n
  const pending=r.discarded?0:store.one('SELECT count(*) n FROM artifacts WHERE environment=? AND accepted IS NULL',e.id).n
  const cleared=!!store.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='session_clear'",e.id)
  const latest=store.one('SELECT id FROM artifacts WHERE environment=? ORDER BY rowid DESC LIMIT 1',e.id)
  const when=reviewTime(store,e)
  const sessionOpen=ref && ref.lifecycle!=='archived'
  const sessionAllowed=plan.output!=='text' && plan.grants?.sessions!==false && (!plan.template ||
    !Object.hasOwn(store.config.agents,e.agent) && compatibleVersion({bin:e.agent},plan.template.agents[e.agent]))
  const remote=plan.transport==='runner'
  const profileKept=!!r.profileId && !r.profileRemoved
  const copyPresent=!!r.copyId && !r.copyRemoved
  const mission=missionCopy(store,e.id)
  let available=!mission && e.cleanup==='none' && usablePhases.includes(e.phase) && !r.incomplete && !r.removed && !ref && !cleared && !e.current_run && !usage
  if (available) {
    try { authorizedSource(store,store.requireSpace(e.space),e) }
    catch { available=false }
  }
  return {id:e.id,creationKey:uuid(e.creation_key)?e.creation_key:undefined,space:e.space,agent:e.agent,mode:plan.mode,phase:e.phase,cleanup:e.cleanup,remote,instance:e.instance,
    node:remote?plan.node:'local',baseline:plan.source.revision || plan.source.snapshot,
    template:plan.template?.name,neverCreated:!!r.neverCreated,externalRemoval:!!r.externalRemoval,retained:!!e.retained,error:e.error,created:e.created,updated:e.updated,
    used:e.used,bytes:e.bytes,days:plan.days,reviewAfter:when,autoCleanup:plan.autoCleanup,
    pending,sessionAllowed,discarded:!!r.discarded,sessionCleared:cleared,latest:latest?.id,session:ref?.id,lifecycle:ref?.lifecycle,busy:!!usage,simulated:!!plan.simulated,
    available,mission:mission?.mission,copyPresent,profileKept,
    candidate:!mission && plan.grants?.cleanup!==false && !e.retained && !pending && !usage && !e.current_run && !sessionOpen &&
      ((copyPresent && e.cleanup==='none' && usablePhases.includes(e.phase)) ||
        (profileKept && r.removed && e.cleanup==='cleaned' && e.phase==='cleaned'))}
}
function listEntry(store,row) {
  try { return environmentView(store,environmentRow(store,row.id)) }
  catch {
    // A broken receipt cannot grant access or break unrelated dashboards.
    // Do not project unverified names, paths or controller actions.
    return {id:uuid(row.id)?row.id:'',phase:'unknown',invalid:true,available:false,pending:0,
      error:'环境登记与校验记录不一致，请核对数据库与备份'}
  }
}
export function environmentList(store) {
  trusted()
  return store.read(()=>store.many('SELECT id FROM environments ORDER BY updated DESC,rowid DESC').map(row=>listEntry(store,row)))
}

// Only completely released entries may move off the frequent native UI
// frame. A profile surviving its copy, a live reference or pending review
// must remain visible. Each displayed entry still verifies the full seal.
const historical=`phase='cleaned' AND cleanup='cleaned' AND NOT retained AND current_run IS NULL AND
  CASE WHEN json_valid(resources) THEN
    (json_extract(resources,'$.copyRemoved') IS 1 OR json_extract(resources,'$.neverCreated') IS 1)
    AND (json_extract(resources,'$.profileId') IS NULL OR json_extract(resources,'$.profileRemoved') IS 1)
    AND (json_extract(resources,'$.containerId') IS NULL OR json_extract(resources,'$.removed') IS 1)
    AND (json_extract(resources,'$.discarded') IS 1 OR NOT EXISTS (
      SELECT 1 FROM artifacts WHERE environment=environments.id AND accepted IS NULL))
    ELSE 0 END
  AND NOT EXISTS (SELECT 1 FROM jobs WHERE environment=environments.id AND status IN ('running','unverified','queued'))
  AND NOT EXISTS (SELECT 1 FROM managed_sessions WHERE environment=environments.id AND lifecycle<>'archived')`
const pageSize=24
function historyPage(store,before) {
  const limit=before?' AND (updated,rowid)<(?,?)':''
  const rows=store.many('SELECT id,updated,rowid AS ordinal FROM environments WHERE '+historical+limit+
    ' ORDER BY updated DESC,rowid DESC LIMIT ?',...(before?[before.updated,before.ordinal]:[]),pageSize+1)
  const more=rows.length>pageSize
  if (more) rows.pop()
  const last=rows.at(-1)
  return {rows,before:more?{updated:last.updated,ordinal:last.ordinal}:null}
}
export function environmentBoard(store) {
  trusted()
  return store.read(()=>{
    const {rows,before}=historyPage(store)
    const open=store.many('SELECT id,updated,rowid AS ordinal FROM environments WHERE NOT ('+historical+')')
    const visible=[...rows,...open].sort((a,b)=>b.updated-a.updated || b.ordinal-a.ordinal)
    const total=before?store.one('SELECT count(*) AS n FROM environments').n:visible.length
    return {environments:visible.map(row=>listEntry(store,row)),environmentHistory:{before,total}}
  })
}
export function environmentHistory(store,cursor) {
  trusted()
  check(Number.isSafeInteger(cursor?.updated) && Number.isSafeInteger(cursor?.ordinal) &&
    cursor.updated>0 && cursor.ordinal>0,'无效的环境历史位置')
  return store.read(()=>{
    const {rows,before}=historyPage(store,cursor)
    return {rows:rows.map(row=>listEntry(store,row)),before}
  })
}
export function environmentDetail(store,id) {
  trusted()
  return store.read(()=>{
    const e=environmentRow(store,id)
    const operations=store.many('SELECT * FROM environment_operations WHERE environment=? ORDER BY created DESC,rowid DESC LIMIT 100',id)
    const jobs=store.many('SELECT id,status,feedback,origin,created FROM jobs WHERE environment=? ORDER BY id DESC LIMIT 100',id)
    const view=environmentView(store,e)
    if (view.available && view.sessionAllowed) {
      try {
        const space=executionSpace(store,e.space,id,e.agent)
        view.sessionAllowed=sessionEligibility(store.config,space,e.agent,!!store.demo).available
      } catch { view.sessionAllowed=false }
    }
    return {...view,intent:e.intent,physical:e.physical,plan:e.plan,resources:e.resources,currentRun:e.current_run,
      operations,jobs,artifacts:results(store,id)}
  })
}
export function artifactList(store,id) {
  trusted()
  return store.read(()=>{
    const rows=id?results(store,id):store.many('SELECT id FROM artifacts ORDER BY created DESC,rowid DESC').map(r=>artifactRow(store,r.id))
    // Many turns can refer to the same environment. Check its complete
    // ledger once per read transaction, never across transactions.
    const origins=new Map()
    return rows.map(a=>{
      if (!origins.has(a.environment)) origins.set(a.environment,environmentRow(store,a.environment))
      return artifactView(origins.get(a.environment),a)
    })
  })
}
function artifactView(e,a) {
  const {plan:p}=e
  return {...a,space:e.space,mode:p.mode,instance:e.instance,remote:p.transport==='runner',
    repository:p.source.repo?.commonId || p.source.sourceId,baseline:p.source.revision || p.source.snapshot,
    discarded:!!e.resources.discarded && !a.accepted,simulated:p.simulated,node:p.transport==='runner'?p.node:'local'}
}
export async function artifactAction(store,action,data) {
  trusted()
  const row=artifactRow(store,data.id)
  const e=environmentRow(store,row.environment)
  const input=archiveInput(store,row)
  const artifact=artifactView(e,row)
  if (action==='artifactSummary') return artifact
  if (action==='artifactAccept') {
    if (artifact.remote) return (await import('./runner-environment-client.mjs')).remoteAction(store,e,'accept',{artifactId:row.id})
    return acceptArtifact(store,data.id)
  }
  const remote=artifact.remote && await import('./runner-environment-client.mjs')
  if (remote) check(data.transfer===true,'成果仅在原节点，请显式授权本次读取或导出')
  const view=data.view || 'cumulative'
  check(['cumulative','turn','index','committed'].includes(view) && row.summary.views[view],'没有选择的差异版本')
  if (action==='artifactExport') {
    const folder=data.directory?realpathSync.native(data.directory):privateChild(store.home,'exports',true)
    const physical=identity(folder)
    check(!data.directory || (!store.demo && !store.spaces().some(s=>s.kind==='local' && contains(s.root,folder)) &&
      !contains(store.home,folder) && !contains(store.config.workingCopyRoot ?? store.home+'-work',folder) &&
      !store.many("SELECT DISTINCT json_extract(plan,'$.storage.root') AS path FROM environments WHERE instance=?",
        store.environmentInstance).some(r=>contains(r.path,folder))),
    '请在工作区、副本与数据目录之外选择导出目录')
    const opts={view,report:data.report}
    check(opts.report==null || (Number.isSafeInteger(opts.report) && opts.report>=0 &&
      opts.report<row.summary.reports.length),'没有该报告')
    const name=row.id+'-'+(data.report==null?view+'.patch':'file-'+data.report+'.bin')
    const token=randomUUID()
    operation(store,e.id,'export',token,'pending',row.id,{artifact:row.id,view,report:data.report ?? null,destination:stamp([physical,name])})
    try {
      const bytes=remote?await remote.remoteExport(store,e,row,opts):artifactBytes(input,opts)
      const result=exportBytes(folder,name,bytes,physical)
      operation(store,e.id,'export',token,'done',row.id)
      return result
    } catch (error) {
      operation(store,e.id,'export',token,'failed','导出未确认，请核实文件与摘要')
      throw error
    }
  }
  if (remote) return remote.remoteRead(store,e,row,action,data,artifact)
  if (action==='artifactDiff') return artifactDiff(input,data)
  const files=artifactManifest(input,view)
  const offset=data.offset ?? 0
  check(Number.isSafeInteger(offset) && offset>=0,'文件范围无效')
  return {...artifact,view,files:files.slice(offset,offset+200),offset,total:files.length}
}

export async function environmentAction(store,action,data) {
  trusted()
  const {id}=data
  const e=environmentRow(store,id)
  if (['environmentCleanup','environmentCollect'].includes(action) && !e.current_run) protectCopy(store,id)
  if (action==='environmentDetail') return environmentDetail(store,id)
  if (e.plan.simulated && action==='environmentFault') {
    check(store.demo && !e.current_run && e.cleanup==='none','仅演示可模拟异常')
    return updateEnvironment(store,id,{phase:'unknown',error:'演示 · 连接中断，请核实原副本'})
  }
  if (action==='environmentCleanup' || action==='environmentStop') ensureIdle(store,e,{allowSession:action==='environmentStop'})
  if (e.plan.transport==='runner') return (await import('./runner-environment-client.mjs')).remoteAction(store,e,action,data)
  if (action==='environmentInspect') {
    try {
      const info=await inspectEnvironment(store,id,{measure:true})
      if (!e.current_run && store.one('SELECT revision FROM environments WHERE id=?',id)?.revision===e.revision)
        updateEnvironment(store,id,{bytes:info.bytes})
      return info
    } catch (error) {
      if (!e.current_run && usablePhases.includes(e.phase)) write(store,()=>{
        if (environmentRow(store,id).revision!==e.revision) return
        updateEnvironment(store,id,{phase:'unknown',error:error.message})
        notice(store,e,'error','inspect:'+e.revision,'工作副本或容器需要核实')
      })
      throw error
    }
  }
  if (action==='environmentRetain') return retain(store,e,data.retain)
  if (action==='environmentRecover') return recoverEnvironment(store,id)
  if (action==='environmentCollect') return collectEnvironment(store,id,{manual:true,key:data.key})
  if (action==='environmentCleanup') return cleanupEnvironment(store,id,data)
  if (action==='environmentStop') return (await import('./managed-docker.mjs')).stopIdle(store,e)
  throw new Error('未知环境操作')
}
export function retain(db,e,flag=true) {
  return write(db,()=>{
    check(typeof flag==='boolean' && e.cleanup==='none','请选择可保留的环境')
    const current=environmentRow(db,e.id)
    check(current.cleanup==='none','环境正在回收')
    if (!!current.retained===flag) return current
    operation(db,e.id,flag?'retain':'release',randomUUID(),'done')
    return updateEnvironment(db,e.id,{retained:Number(flag)})
  })
}
export async function orphans(store) {
  trusted()
  if (store.demo) return []
  const node=store.policy
  const root=node?node.environments?.root:store.config.workingCopyRoot ?? store.home+'-work'
  const instance=node?.instance ?? store.environmentInstance
  const known=new Map(),issues=[],containers=new Map()
  const roots=new Set(root?[root]:[])
  for (const row of all(store,'SELECT id FROM environments WHERE instance=?',instance)) {
    try {
      const e=environmentRow(store,row.id)
      known.set(row.id,e)
      roots.add(e.plan.storage.root)
      if (e.resources.containerId && !e.resources.removed) containers.set(e.resources.containerId,e)
      if (e.cleanup==='cleaned') {
        if (e.resources.work && exists(e.resources.work)) issues.push({id:e.id,issue:'unexpected_copy'})
        if (e.resources.profileId && !e.resources.profileRemoved)
          (await import('./managed-docker.mjs')).checkProfile(store,e)
      } else if (e.physical) {
        quickCheck(store.home,e)
        if (e.plan.mode==='worktree' && !e.current_run) await disk('validateCopy',diskInput(store,e))
      } else issues.push({id:e.id,issue:'unfinished'})
    } catch {
      issues.push({id:row.id,issue:'missing_or_replaced'})
    }
  }
  for (const path of roots) {
    if (!exists(path)) continue
    for (const id of inventoryNames(path).filter(uuid))
      if (known.get(id)?.plan.storage.root!==path) issues.push({id,issue:'unregistered'})
  }
  const archives=join(store.home,'artifacts')
  if (exists(archives)) for (const id of inventoryNames(archives).filter(uuid))
    if (!known.has(id)) issues.push({id,issue:'unregistered_archive'})
  for (const [id,e] of known) {
    if (e.phase==='collecting' || !e.resources.objectsId) continue
    try {
      const saved=results(store,id).map(a=>({artifactId:a.id,summary:a.summary,runId:a.run_id}))
      const items=await disk('auditArchives',{home:store.home,id,objectsId:e.resources.objectsId,copyId:e.physical,saved})
      if (environmentRow(store,id).revision===e.revision) issues.push(...items)
    } catch { issues.push({id,issue:'archive_changed'}) }
  }
  const configured=node?node.environments?.templates:store.config.environmentTemplates
  if (containers.size || configured?.length) {
    try {
      const provider=await import('./managed-docker.mjs')
      const {engine,list}=await provider.containerInventory(instance)
      for (const id of list) if (!containers.has(id)) issues.push({containerId:id,issue:'unregistered_container'})
      for (const [id,e] of containers) {
        if (stamp(engine)!==stamp(e.plan.engine)) issues.push({id:e.id,issue:'engine_changed'})
        else if (!list.includes(id)) issues.push({id:e.id,issue:'missing_container'})
        else if (!e.current_run) {
          try { await provider.inspectManaged(store,e) }
          catch { issues.push({id:e.id,issue:'container_changed'}) }
        }
      }
    } catch {issues.push({issue:'engine_unavailable'})}
  }
  return issues
}

// Called on claim and before entering an Agent protocol. The small checks
// inside the dispatch transaction still repeat the identity comparison.
export async function prepareExecution(store,job,signal) {
  if (!job.environment || store.demo) return
  const e=environmentRow(store,job.environment)
  if (e.plan.transport==='runner') return
  const a=store.one('SELECT * FROM step_attempts WHERE job=? AND continued=1',job.id)
  if (a) {
    const {continuationProof}=await import('./mission-recovery.mjs')
    const proof=continuationProof(store,a)
    const actual=await disk('inspectChanges',diskInput(store,e))
    check(proof.state===actual.state && stamp(proof)===a.input_seal,'原生会话的已验收副本已变化，请重新核实')
  } else await disk(e.resources.receipt?'verifyInput':'validateCopy',{...diskInput(store,e),executing:true})
  signal.throwIfAborted()
  if (e.plan.mode==='docker') await (await import('./managed-docker.mjs')).startManaged(store,e)
  signal.throwIfAborted()
}

// Settlement and collection have independent durable states. A restart
// may repeat collection with the same ID. It must never repeat execution.
export class EnvironmentMonitor {
  active=new Map()
  due=new Map()
  backoff=new Map()
  constructor(db) { this.db=db }
  lastReview=0
  tick(blocked=false) {
    const db=this.db
    if (!blocked && !db.demo && now()-this.lastReview>60000) {
      this.lastReview=now()
      this.maintenance()
    }
    const rows=db.many("SELECT id FROM environments WHERE phase='collecting' AND current_run IS NOT NULL")
    for (const {id} of rows) {
      if (this.active.size>=2) break
      if (this.active.has(id) || this.due.get(id)>now()) continue
      const task=this.collect(id).then(pending=>{
        this.backoff.delete(id)
        if (pending) this.due.set(id,now()+2000)
        else this.due.delete(id)
      },()=>{
        const delay=Math.min((this.backoff.get(id) || 1500)*2,60000)
        this.backoff.set(id,delay)
        this.due.set(id,now()+delay)
      }).finally(()=>this.active.delete(id))
      this.active.set(id,task)
    }
  }
  maintenance() {
    const db=this.db
    // The OS lock, not the wall clock, decides whether a crashed operation
    // still has a live owner. Stale external side effects require review.
    const unfinished=db.many(`SELECT id FROM environments WHERE updated<? AND phase IN
      ('requested','preparing','checking_image','creating_container','checking_agent','starting','checking','stopping','cleaning','collecting')
      AND NOT (phase='collecting' AND current_run IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM jobs WHERE environment=environments.id AND status IN ('running','unverified'))`,now()-10000)
    for (const {id} of unfinished) {
      let release
      try {
        release=resourceLock(db.home,'operation:'+id)
        db.tx(()=>{
          const e=environmentRow(db,id)
          if (e.updated>=now()-10000 || this.active.has(id) || usablePhases.includes(e.phase) || e.phase==='cleaned') return
          ensureIdle(db,e,{allowSession:true,allowQueue:true})
          updateEnvironment(db,id,{phase:'unknown',error:'上次操作没有完整回执，已保留原资源，请核实环境'})
          notice(db,e,'error','unfinished:'+e.revision,'环境操作中断，需要核实')
        })
      } catch { /* still busy, or an unverified ledger */ }
      finally { release?.() }
    }
    for (const {id} of db.many(`SELECT id FROM environments WHERE cleanup='none' AND retained=0 AND
      current_run IS NULL AND coalesce(used,created)<=? AND phase IN ('ready','stopped','awaiting_review')`,now()-86400000)) {
      let e
      try { e=environmentRow(db,id) } catch {continue}
      if (this.active.has(id) || reviewTime(db,e)>now()) continue
      if (!e.plan.autoCleanup) {
        notice(db,e,'info','review:'+reviewTime(db,e),'闲置环境已到复核时间，仍保留现场')
        continue
      }
      if (this.active.size>=2) break
      if (this.due.get(id)>now()) continue
      const task=expireEnvironment(db,id).catch(()=>{
        this.due.set(id,now()+3600000)
        notice(db,e,'info','deferred:'+reviewTime(db,e),'环境暂不满足回收条件，已保留')
      }).finally(()=>this.active.delete(id))
      this.active.set(id,task)
    }
  }
  async collect(id) {
    const e=environmentRow(this.db,id)
    if (e.plan.transport==='runner') {
      const {syncRemote}=await import('./runner-environment-client.mjs')
      return (await syncRemote(this.db,e)).phase==='collecting'
    } else await collectEnvironment(this.db,id)
  }
  async close() { await Promise.allSettled(this.active.values()) }
}
