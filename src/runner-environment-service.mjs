// Versioned, single-frame, closed vocabulary. Apart from the already granted
// source identifier and report selections, no controller path reaches disk.
import { bound, now } from './common.mjs'
import { uuid } from './targets.mjs'
import { digest, fields, count, hash, limits as wireLimits, environmentVersion, requireRunner, RunnerError } from './runner-contract.mjs'
import { environmentRow, registerEnvironment, artifactRow, updateEnvironment, usablePhases } from './environment-ledger.mjs'
import { templates, nodeGrants } from './environment-policy.mjs'
import { ruleFor,sourceRule } from './runner-environment-policy.mjs'
import { nodePreview, retain, supportedCopies } from './environments.mjs'
import { archiveInput, prepareEnvironment, inspectEnvironment, collectEnvironment, acceptArtifact,
  cleanupEnvironment, recoverEnvironment, ensureIdle } from './environment-provider.mjs'
import { artifactBytes, artifactDiff, artifactManifest } from './artifact-store.mjs'
import { stopIdle, confirmNoContainer } from './managed-docker.mjs'
import { disk } from './environment-worker.mjs'
import { sha,stamp } from './environment-fs.mjs'

const pageSize=12
function grant(db,source) {
  requireRunner(fields(source,['space','owner','root','agent','mode','version','output']) && uuid(source.owner),'policy')
  bound('工作区',source.space)
  const rule=sourceRule(db,source)
  const cfg=db.policy.environments
  return {rule,cfg,available:templates(cfg.templates).filter(t=>rule.templates?.includes(t.id))}
}
function capabilities(db,source) {
  const {rule,cfg,available}=grant(db,source)
  return {remote:true,modes:supportedCopies(rule.root,rule.copies,available),templates:available,reports:cfg.reports ?? [],days:cfg.days,max:cfg.max,
    ...nodeGrants(rule),direct:rule.direct!==false,resource:rule.resource || ''}
}
async function preview(db,source,options) {
  const {rule,cfg,available}=grant(db,source)
  requireRunner(fields(options,['mode','base','template','reports','days']) && rule.copies.includes(options.mode) &&
    typeof options.base==='string' && options.base.length<=240 &&
    (options.template===null || typeof options.template==='string') &&
    (options.days===null || count(options.days)) && (options.reports===null || Array.isArray(options.reports)),'policy')
  const space={id:source.space,root:rule.root,mode:rule.mode,output:rule.output,agentVersion:rule.version,resource:rule.resource}
  const limits={reports:cfg.reports ?? [],days:cfg.days}
  return nodePreview(db,space,{...options,agent:rule.agent},{available,root:cfg.root,limits,owner:source.owner,grants:nodeGrants(rule)})
}
function state(db,id,offset=0) {
  return db.tx(()=>{
    const e=environmentRow(db,id)
    const {intent,instance,phase,cleanup,physical,retained,resources,bytes,used,current_run,revision}=e
    const rows=db.all('SELECT id FROM artifacts WHERE environment=? ORDER BY rowid LIMIT ? OFFSET ?',id,pageSize+1,offset)
    const artifacts=rows.slice(0,pageSize).map(r=>{
      const {id,job,run_id,session,turn,created,accepted,summary,agent,environment}=artifactRow(db,r.id)
      return {id,environment,agent,job,run_id,session,turn,created,accepted,summary}
    })
    // No patch, manifest, report contents, stdout, arbitrary file names or
    // raw process diagnostics in the control-plane synchronization.
    return {id,intent,instance,phase,cleanup,physical,retained,resources,bytes,used,current_run,revision,
      error:e.error?'节点环境需要核实，请检查原节点登记与资源':'',
      offset,more:rows.length>pageSize,artifacts}
  })
}
function managed(db,params,additional=[]) {
  requireRunner(fields(params,['id','intent','owner',...additional]) && uuid(params.id) &&
    uuid(params.owner) && hash(params.intent),'environment')
  const e=db.tx(()=>environmentRow(db,params.id))
  requireRunner(e.intent===params.intent && e.plan.owner===params.owner,'identity')
  const rule=ruleFor(db,e)
  return {e,rule}
}
// Fence an undelivered create so a delayed SSH client cannot resurrect
// it. Only the same owner, policy source and exact intent can reconcile it.
// Both negative receipts are permanent and checked by every later create.
function withdrawal(db,id) {
  const a=db.one('SELECT * FROM environment_withdrawals WHERE id=?',id)
  const b=db.one('SELECT seal FROM registry.environment_withdrawals WHERE id=?',id)
  if (!a && !b) return null
  requireRunner(a && b?.seal===stamp([db.policy.instance,a]),'inconsistent')
  return a
}
async function reconcileCreate(db,p,checkPolicy) {
  requireRunner(fields(p,['id','intent','source','mode','proof','engine']) && uuid(p.id) && hash(p.intent) &&
    hash(p.proof) && (p.mode==='docker'?hash(p.engine):p.engine===null),'policy')
  const {source,id,intent,mode}=p
  const {rule,cfg}=grant(db,source)
  requireRunner(rule.copies.includes(mode),'policy')
  const request=digest(p),owner=source.owner
  const lookup=()=>{
    const prior=withdrawal(db,id)
    if (db.one('SELECT id FROM environments WHERE id=?',id)) {
      requireRunner(!prior,'inconsistent')
      const e=environmentRow(db,id)
      requireRunner(e.plan.owner===owner && e.intent===intent,'identity')
      ruleFor(db,e)
      return {id,intent,withdrawn:false}
    }
    requireRunner(!db.one('SELECT 1 FROM registry.environments WHERE id=?',id) &&
      !db.one("SELECT 1 FROM runs WHERE json_extract(request,'$.target.environment')=?",id),'inconsistent')
    if (!prior) return
    requireRunner(prior.request===request && prior.owner===owner && prior.intent===intent,'conflict')
    return {id,intent,withdrawn:true}
  }
  const result=db.tx(lookup)
  if (result) return result
  await disk('checkMissingCopy',{home:db.home,id,root:rule.root,storage:cfg.root,mode,proof:p.proof})
  if (mode==='docker') await confirmNoContainer(id,p.engine)
  return db.tx(()=>{
    checkPolicy()
    const existing=lookup()
    if (existing) return existing
    requireRunner(db.one('SELECT count(*) n FROM environment_withdrawals').n<wireLimits.runs,'storage')
    const row={id,intent,owner,request,created:now()}
    db.run('INSERT INTO environment_withdrawals VALUES(?,?,?,?,?)',id,intent,owner,request,row.created)
    db.run('INSERT INTO registry.environment_withdrawals VALUES(?,?)',id,stamp([db.policy.instance,row]))
    return {id,intent,withdrawn:true}
  })
}

async function create(db,params,checkPolicy) {
  requireRunner(fields(params,['id','intent','source','options']) && uuid(params.id) && hash(params.intent),'policy')
  const {source,options,id,intent}=params
  grant(db,source)
  const existing=()=>{
    requireRunner(!withdrawal(db,id),'withdrawn')
    const row=db.one('SELECT id FROM environments WHERE id=?',id)
    if (!row) {
      requireRunner(!db.one('SELECT 1 FROM registry.environments WHERE id=?',id),'inconsistent')
      return false
    }
    const e=environmentRow(db,id)
    requireRunner(e.intent===intent && e.plan.owner===source.owner,'conflict')
    ruleFor(db,e)
    return true
  }
  if (db.tx(existing)) return state(db,id)
  const {plan}=await preview(db,source,options)
  requireRunner(stamp(plan)===intent,'changed')
  const created=db.tx(()=>{
    checkPolicy()
    if (existing()) return false
    requireRunner(db.one("SELECT count(*) n FROM environments WHERE cleanup<>'cleaned'").n<db.policy.environments.max,'capacity')
    db.requireFreeSource(plan)
    registerEnvironment(db,{id,key:id,plan})
    return true
  })
  if (created) await prepareEnvironment(db,id)
  return state(db,id)
}

function transfer(db,p) {
  const {e,rule}=managed(db,p,['artifact','part','view','offset','file','report'])
  requireRunner(rule.transfer && uuid(p.artifact) && ['cumulative','turn','index','committed'].includes(p.view) &&
    count(p.offset) && (p.report===null || count(p.report)) && (p.file===null || count(p.file)),'archive')
  const a=artifactRow(db,p.artifact)
  requireRunner(a.environment===e.id && a.summary.views[p.view],'archive')
  const input=archiveInput(db,a)
  const opts={view:p.view,file:p.file,report:p.report}
  if (p.part==='diff') return artifactDiff(input,opts)
  if (p.part==='manifest') {
    const list=artifactManifest(input,p.view)
    const files=[]
    let size=0
    for (const file of list.slice(p.offset,p.offset+200)) {
      size+=Buffer.byteLength(JSON.stringify(file))
      if (size>192*1024) break
      files.push(file)
    }
    requireRunner(p.offset<=list.length && (p.offset===list.length || files.length),'archive')
    return {files,total:list.length,offset:p.offset}
  }
  requireRunner(p.part==='chunk','archive')
  const data=artifactBytes(input,opts)
  requireRunner(p.offset<=data.length,'archive')
  const bytes=data.subarray(p.offset,p.offset+192*1024)
  return {offset:p.offset,bytes:bytes.toString('base64'),size:data.length,sha256:sha(bytes)}
}

async function perform(db,method,p,checkPolicy) {
  checkPolicy()
  if (method==='capabilities') return capabilities(db,p)
  if (method==='preview') {
    requireRunner(fields(p,['source','options']))
    return preview(db,p.source,p.options)
  }
  if (method==='create') return create(db,p,checkPolicy)
  if (method==='reconcileCreate') return reconcileCreate(db,p,checkPolicy)
  if (method==='transfer') return transfer(db,p)
  if (method==='sync') {
    const {e}=managed(db,p,['offset'])
    requireRunner(count(p.offset))
    return state(db,e.id,p.offset)
  }
  if (method==='accept') {
    const {e}=managed(db,p,['artifact','summary'])
    const row=artifactRow(db,p.artifact)
    requireRunner(row.environment===e.id && digest(row.summary)===p.summary,'archive')
    const accepted=await acceptArtifact(db,row.id)
    return {id:row.id,accepted:accepted.accepted}
  }
  if (method==='cleanup') {
    const {e,rule}=managed(db,p,['scope','discard','dryRun','confirm','archive'])
    requireRunner(rule.cleanup && (!p.discard || rule.discard) && typeof p.discard==='boolean' &&
      typeof p.dryRun==='boolean' && (p.dryRun ? p.confirm===null : hash(p.confirm)) &&
      (e.resources.sessionId ?? null)===p.archive,'policy')
    return cleanupEnvironment(db,e.id,p)
  }
  if (method==='retain') {
    const {e}=managed(db,p,['retain'])
    requireRunner(typeof p.retain==='boolean')
    retain(db,e,p.retain)
    return {id:e.id,retained:p.retain}
  }
  if (method==='collect') {
    const {e}=managed(db,p,['key'])
    requireRunner(uuid(p.key))
    const row=await collectEnvironment(db,e.id,{manual:true,key:p.key})
    return {artifact:row.id}
  }
  const {e}=managed(db,p)
  if (method==='inspect') {
    const result=await inspectEnvironment(db,e.id,{measure:true})
    if (!e.current_run && usablePhases.includes(e.phase)) db.tx(()=>{
      if (environmentRow(db,e.id).revision===e.revision) updateEnvironment(db,e.id,{bytes:result.bytes})
    })
    return result
  }
  if (method==='stop') return stopIdle(db,e)
  if (method==='recover') {
    ensureIdle(db,e,{allowSession:true})
    await recoverEnvironment(db,e.id)
    return {id:e.id}
  }
  throw new RunnerError('environments')
}

export async function serveEnvironment(db,message,checkPolicy) {
  requireRunner(fields(message,['version','method','params']) && message.version===environmentVersion &&
    typeof message.method==='string','environments')
  const {method,params}=message
  try {
    const result=await perform(db,method,params,checkPolicy)
    return {type:'environment',version:environmentVersion,request:digest(message),result}
  } catch (error) {
    if (error instanceof RunnerError) throw error
    if (error.code==='ERR_SQLITE_ERROR' || error.code==='ENOSPC') throw new RunnerError('storage')
    if (/未归档|待验收|已保留|放弃/.test(error.message)) throw new RunnerError('preserve')
    if (/双库|登记与资源/.test(error.message)) throw new RunnerError('inconsistent')
    throw new RunnerError(['transfer','accept'].includes(method)?'archive':'environment')
  }
}

// If a supervisor ended between storing a stop proof and collecting files,
// the listener can finish that one operation. It never starts another run.
export function nodeCollector(db,checkPolicy) {
  const active=new Map()
  const tick=()=>{
    try {
      const rows=db.all("SELECT id FROM environments WHERE phase='collecting' AND current_run IS NOT NULL ORDER BY updated LIMIT 128")
      if (rows.length) checkPolicy()
      for (const {id} of rows) {
        if (active.has(id) || active.size>=2) continue
        try { ruleFor(db,environmentRow(db,id)) }
        catch { continue } // A broken row must not block an unrelated copy.
        active.set(id,collectEnvironment(db,id).catch(()=>{}).finally(()=>active.delete(id)))
      }
    } catch { /* an inconsistent ledger never authorizes new file work */ }
  }
  const timer=setInterval(tick,2000)
  tick()
  return async()=>{clearInterval(timer);await Promise.allSettled(active.values())}
}
