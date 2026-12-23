// The same data plane runs locally and on a trusted Runner. Every external
// mutation has an intent in SQLite before it touches Git, Docker or files.
import { protectCopy } from './mission-ledger.mjs'
import { randomUUID } from 'node:crypto'
import { check, line, now, redact, configAt } from './common.mjs'
import { agentGrant, templates } from './environment-policy.mjs'
import { disk } from './environment-worker.mjs'
import { requireFreeSource } from './scheduler.mjs'
import { checkWorkRoot } from './environment-paths.mjs'
import { stamp, resourceLock } from './environment-fs.mjs'
import { artifactRow, environmentRow, executionReference, results, saveArtifact, markAccepted, updateEnvironment,
  operation, notice, write, usablePhases, quickCheck } from './environment-ledger.mjs'

export function diskInput(db,e) {
  return {home:db.home,id:e.id,plan:e.plan,resources:e.resources}
}
export const archiveInput=(db,a)=>({home:db.home,id:a.environment,artifactId:a.id,summary:a.summary,runId:a.run_id,
  copyId:db.one('SELECT physical FROM environments WHERE id=?',a.environment).physical})

export function failure(db,id,kind,token,error,phase='unknown') {
  const detail=error.code==='ENOSPC'?'磁盘空间不足，请核实已有资源':error.code?.startsWith?.('E')?
    '资源访问失败，请核对权限与实际身份（'+error.code+'）':line(redact(error.message),280)
  write(db,()=>{
    operation(db,id,kind,token,'failed',detail)
    const e=updateEnvironment(db,id,{phase,error:detail,...(kind==='cleanup'?{cleanup:'failed'}:{})})
    notice(db,e,'error',kind+':'+token,detail.includes('空间不足')?'磁盘空间不足，已暂停操作':
      kind==='cleanup'?'环境回收失败，请核实现场':kind==='create'?'执行环境创建失败':'执行环境需要核实')
  })
  return new Error(detail)
}
export function ensureIdle(db,e,{allowSession=false,allowQueue=false}={}) {
  let active
  if (db.policy) {
    active=db.one("SELECT 1 FROM runs WHERE json_extract(request,'$.target.environment')=? AND finished IS NULL",e.id)
    check(!active,'节点仍有活动或待核实执行，禁止管理资源')
    if (e.current_run) {
      const run=db.one('SELECT fingerprint FROM runs WHERE id=?',e.current_run)
      check(run && db.lookup(e.current_run,run.fingerprint)?.finished,'节点没有可靠停止证据')
    }
  } else {
    active=db.one("SELECT 1 FROM jobs WHERE environment=? AND (status IN ('running','unverified') OR (?=0 AND status='queued'))",e.id,Number(allowQueue))
    check(!active,'仍有执行、排队或待核实任务，请等待停止依据')
    if (!allowSession) check(!db.one("SELECT 1 FROM managed_sessions WHERE environment=? AND lifecycle<>'archived'",e.id),
      '仍有会话引用这个工作副本，请先归档')
    if (e.current_run) check(db.one("SELECT 1 FROM jobs j JOIN execution_runs r ON r.job=j.id JOIN job_dispatch d ON d.job=j.id "+
      "WHERE r.run_id=? AND j.environment=? AND d.released IS NOT NULL AND d.basis IS NOT NULL",e.current_run,e.id),
      '缺少可靠的停止依据')
  }
}
export async function prepareEnvironment(db,id) {
  const release=resourceLock(db.home,'operation:'+id)
  let e
  try {
    e=environmentRow(db,id)
    check(e.phase==='requested','创建意图已处理，请核实原登记')
    e=updateEnvironment(db,id,{phase:'preparing'})
    if (e.plan.simulated) {
      await (await import('./environment-demo.mjs')).prepareDemo(db,e)
    } else {
      checkWorkRoot(db,e.plan.storage.root,e.plan.source.root)
      const copy=await disk('createCopy',diskInput(db,e))
      e=updateEnvironment(db,id,{resources:copy,physical:copy.copyId,bytes:e.plan.source.bytes})
      const snapshot=await disk('prepareSnapshot',diskInput(db,e))
      e=updateEnvironment(db,id,{resources:{...copy,...snapshot}})
      if (e.plan.mode==='docker') await (await import('./managed-docker.mjs')).createManaged(db,e)
    }
    return write(db,()=>{
      operation(db,id,'create',e.intent,'done')
      return updateEnvironment(db,id,{phase:e.plan.mode==='docker'?'stopped':'ready',error:''})
    })
  } catch (error) {
    if (e?.phase!=='requested' && e) throw failure(db,id,'create',e.intent,error,'failed')
    throw error
  } finally { release() }
}
export async function inspectEnvironment(db,id,{measure=false,discard=false}={}) {
  const e=environmentRow(db,id)
  if (e.plan.simulated) return (await import('./environment-demo.mjs')).inspectDemo(db,e)
  const actual=await disk('inspectChanges',{...diskInput(db,e),measure,discard})
  if (e.plan.mode==='docker' && e.resources.containerId && !e.resources.removed) {
    const {inspectManaged}=await import('./managed-docker.mjs')
    actual.container=await inspectManaged(db,e)
  }
  return actual
}
function removed(e,scope,discard=false) {
  const resources={...e.resources,[scope==='copy'?'copyRemoved':scope==='profile'?'profileRemoved':'removed']:true}
  if (scope==='copy' && discard) resources.discarded=true
  const isCopy=!!resources.copyRemoved
  return {resources,phase:isCopy?'cleaned':'stopped',cleanup:isCopy?'cleaned':'none',
    bytes:isCopy?0:e.bytes,error:''}
}

// Only explicit recovery can reconcile a deletion with a lost response.
// Never issue a second destructive command during discovery.
async function reconcileCleanup(db,e,token) {
  ensureIdle(db,e)
  const pending=db.one("SELECT * FROM environment_operations WHERE environment=? AND kind='cleanup' ORDER BY rowid DESC LIMIT 1",e.id)
  check(pending && ['pending','failed'].includes(pending.status),'缺少原回收意图，需要人工核实')
  const {scope,identity,discard}=JSON.parse(pending.parameters)
  check(['container','profile','copy'].includes(scope) && identity &&
    identity===(scope==='container'?e.resources.containerId:scope==='profile'?e.resources.profileId:e.physical),
    '回收对象与登记不一致，已保留现场')
  const result=e.plan.simulated ? {removed:false} : scope==='container' ?
    await (await import('./managed-docker.mjs')).reconcileContainerRemoval(db,e) :
    await disk('reconcileRemoval',{...diskInput(db,e),scope})
  return write(db,()=>{
    const current=environmentRow(db,e.id)
    ensureIdle(db,current)
    check(current.revision===e.revision,'环境在核实期间有变化')
    const retained={phase:e.resources.copyRemoved?'cleaned':e.resources.incomplete?'failed':e.plan.mode==='docker'?'stopped':results(db,e.id).length?'awaiting_review':'ready',
      cleanup:e.resources.copyRemoved?'cleaned':'none',error:'原资源仍存在，未重放删除。请重新核对后再决定是否回收。'}
    operation(db,e.id,'cleanup',pending.token,result.removed?'done':'failed',scope+(result.removed?' · 已核实资源不再存在':' · 资源仍在，未重复删除'))
    operation(db,e.id,'recover',token,'done','核对回收结果')
    return updateEnvironment(db,e.id,result.removed?removed(e,scope,discard):retained)
  })
}
export async function recoverEnvironment(db,id) {
  const release=resourceLock(db.home,'operation:'+id)
  let token
  try {
    let e=environmentRow(db,id)
    ensureIdle(db,e,{allowSession:true,allowQueue:true})
    check(e.cleanup!=='cleaned','环境已经回收，不能重建冒充原副本')
    token=randomUUID()
    operation(db,id,'recover',token)
    if (['cleaning','failed'].includes(e.cleanup)) return await reconcileCleanup(db,e,token)
    if (!e.plan.simulated) {
      if (!e.resources.copyId) {
        check(!e.physical && !e.current_run && !results(db,id).length &&
          !db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind IN ('docker_create','execute','admit')",id) &&
          !db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='create' AND status='done'",id),
        '存在执行登记却缺少原副本身份，不能推断资源已消失')
        const resources=await disk('recoverCopy',diskInput(db,e))
        if (resources.neverCreated) return write(db,()=>{
          const reason='创建中断，核实未生成工作副本或容器。未执行删除。'
          operation(db,id,'create',e.intent,'failed',reason)
          operation(db,id,'recover',token,'done',reason)
          return updateEnvironment(db,id,{phase:'cleaned',cleanup:'cleaned',resources,bytes:0,error:reason})
        })
        e=updateEnvironment(db,id,{resources,physical:resources.copyId})
      }
      if (e.resources.incomplete) {
        await disk('validateCopy',diskInput(db,e))
        const reason='已核实原副本归属，但创建中断且内容与基线不符。已保留现场，禁止执行，请人工备份并明确放弃后回收。'
        operation(db,id,'create',e.intent,'failed',reason)
        operation(db,id,'recover',token,'done',reason)
        return updateEnvironment(db,id,{phase:'failed',error:reason})
      }
      if (!e.resources.baseline) {
        const snapshot=await disk('prepareSnapshot',diskInput(db,e))
        e=updateEnvironment(db,id,{resources:{...e.resources,...snapshot}})
      }
      if (e.plan.mode==='docker' && !e.resources.removed) {
        const provider=await import('./managed-docker.mjs')
        await provider.recoverManaged(db,e)
        e=environmentRow(db,id)
      }
      await disk('validateCopy',diskInput(db,e))
    }
    if (e.current_run) {
      updateEnvironment(db,id,{phase:'collecting',error:''})
    } else {
      const phase=results(db,id).length?'awaiting_review':e.plan.mode==='docker'?'stopped':'ready'
      updateEnvironment(db,id,{phase,error:'',cleanup:'none'})
    }
    operation(db,id,'recover',token,'done')
    operation(db,id,'create',e.intent,'done','已核实原环境')
    return environmentRow(db,id)
  } catch (error) {
    if (token) throw failure(db,id,'recover',token,error)
    throw error
  } finally { release() }
}

function reference(db,e,runId) {
  if (!runId) return {}
  if (db.policy) {
    const request=JSON.parse(db.one('SELECT request FROM runs WHERE id=?',runId).request)
    return {session:request.session?.sessionId,turn:request.session?.turnId,job:request.job}
  }
  return executionReference(db,e.id,runId)
}
export async function collectEnvironment(db,id,{manual=false,key}={}) {
  const release=resourceLock(db.home,'operation:'+id)
  let token
  try {
    let e=environmentRow(db,id)
    ensureIdle(db,e,{allowSession:true,allowQueue:!manual})
    const runId=e.current_run
    check(e.cleanup==='none' && (manual ? (usablePhases.includes(e.phase) || e.phase==='collection_failed' ||
      (e.phase==='collecting' && !runId)) : (runId && e.phase==='collecting')),'没有待收集的执行，请先核实原副本')
    check(e.resources.baseline,'基线尚未完成登记，请先核实环境')
    const previousOp=!runId && db.one("SELECT token FROM environment_operations WHERE environment=? AND kind='collect' AND status='pending' ORDER BY rowid DESC LIMIT 1",id)
    token=runId || previousOp?.token || key || randomUUID()
    check(typeof token==='string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(token) && redact(token)===token,'无效的成果收集标识')
    const op=write(db,()=>{
      const fresh=environmentRow(db,id)
      ensureIdle(db,fresh,{allowSession:true,allowQueue:!manual})
      check(e.revision===fresh.revision,'环境已更新')
      const entry=operation(db,id,'collect',token)
      if (entry.status!=='done') updateEnvironment(db,id,{phase:'collecting'})
      return entry
    })
    if (op.status==='done') return artifactRow(db,op.id)
    if (e.plan.mode==='docker' && !e.plan.simulated && !e.resources.removed && e.resources.containerId) {
      await (await import('./managed-docker.mjs')).stopManaged(db,e)
      e=updateEnvironment(db,id,{phase:'collecting'})
    }
    const previous=results(db,id)[0]
    const ref=reference(db,e,runId)
    const input={...diskInput(db,e),artifactId:op.id,runId,previous:previous?{tree:previous.summary.tree,id:previous.id}:null}
    const summary=e.plan.simulated ? await (await import('./environment-demo.mjs')).collectDemo(db,e,input,ref) :
      await disk('collectFiles',input)
    return write(db,()=>{
      const current=environmentRow(db,id)
      check(current.current_run===runId && current.phase==='collecting','成果不属于当前执行')
      const row=saveArtifact(db,id,{artifactId:op.id,runId,summary,...ref})
      operation(db,id,'collect',token,'done')
      updateEnvironment(db,id,{phase:'awaiting_review',bytes:summary.bytes,current_run:null,used:now(),error:''})
      return row
    })
  } catch (error) {
    if (token) throw failure(db,id,'collect',token,error,'collection_failed')
    throw error
  } finally { release() }
}

export async function acceptArtifact(db,id) {
  const a=artifactRow(db,id)
  const e=environmentRow(db,a.environment)
  if (!e.plan.simulated) await disk('verifyArchive',archiveInput(db,a))
  return markAccepted(db,id)
}
const automatic=Symbol('原策略到期')
export function reviewTime(db,e) {
  const accepted=e.plan.autoCleanup && db.one('SELECT max(accepted) at FROM artifacts WHERE environment=?',e.id)?.at
  return Math.max(e.used || e.created,accepted || 0)+e.plan.days*86400000
}
function automaticGuard(db,e) {
  const p=e.plan
  check(!db.policy && !db.demo && p.transport==='local' && p.owner===db.environmentInstance &&
    p.instance===p.owner && p.mode==='docker' && p.autoCleanup && p.template?.autoCleanup &&
    p.days>=p.template.days && e.cleanup==='none' && usablePhases.includes(e.phase) &&
    !e.retained && !e.current_run && !e.resources.running && !e.resources.externalRemoval && !e.error && reviewTime(db,e)<=now(),
    '未满足自动回收授权或保留时间')
  const config=configAt(db.home)
  const t=templates(config.environmentTemplates).find(t=>t.id===p.template.id)
  check(t?.autoCleanup && stamp(t)===stamp(p.template) &&
    stamp(p.adapter)===stamp(agentGrant(config,e.agent,p.mode)) && (config.workingCopyRoot ?? db.home+'-work')===p.storage.root,
    '模板或保留策略已变化，必须手动核实')
  ensureIdle(db,e)
  check(!db.one("SELECT 1 FROM jobs WHERE environment=? AND status='proposed'",e.id) &&
    !db.one('SELECT 1 FROM artifacts WHERE environment=? AND accepted IS NULL',e.id) &&
    db.one('SELECT 1 FROM artifacts WHERE environment=? AND accepted IS NOT NULL',e.id),
    '自动回收要求所有成果已验收且没有待处理任务')
  quickCheck(db.home,e)
}
// Explicit two-level opt-in. Profiles are deliberately outside this policy.
// Each scope still goes through the full inspection, preview and recheck.
export async function expireEnvironment(db,id) {
  let e=environmentRow(db,id)
  automaticGuard(db,e)
  for (const scope of (e.resources.removed?['copy']:['container','copy'])) {
    const fields={scope,[automatic]:true}
    const preview=await cleanupEnvironment(db,id,{...fields,dryRun:true})
    await cleanupEnvironment(db,id,{...fields,confirm:preview.stamp})
    e=environmentRow(db,id)
  }
  notice(db,e,'success','expired','已按授权回收闲置资源，保留归档和专用历史')
  return e
}
function cleanupGuard(db,e,scope,discard) {
  protectCopy(db,e.id)
  check(['copy','container','profile'].includes(scope),'请选择单独的回收范围')
  ensureIdle(db,e)
  check(!e.current_run,'仍有未结算成果，请完成核实和收集')
  check(!e.retained,'环境已保留，请先解除保留')
  check((e.cleanup==='none' && (usablePhases.includes(e.phase) || e.phase==='failed' || e.phase==='collection_failed')) ||
    (scope==='profile' && e.cleanup==='cleaned' && e.phase==='cleaned'),'请先核实原环境和中断的清理操作')
  check(scope==='copy' || !discard,'仅删除工作副本时可选择放弃未归档修改')
  const docker=e.plan.mode==='docker'
  if (scope==='container') check(docker && e.resources.containerId && !e.resources.removed,'没有可回收的托管容器')
  if (scope==='profile') check(docker && e.resources.removed && e.resources.profileId && !e.resources.profileRemoved,
    '请先回收容器，原生历史需单独确认清理')
  if (scope==='copy') {
    if (e.plan.mode==='worktree') requireFreeSource(db,e.plan)
    check(e.cleanup!=='cleaned','工作副本已经回收')
    check(!e.resources.incomplete || discard,'创建不完整，请先人工检查，回收需要明确放弃变更')
    check(!docker || e.resources.removed || (!e.resources.containerId &&
      !db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='docker_create'",e.id)),
      '请先单独核实并回收容器，再删除工作副本')
    if (!discard) check(!db.one('SELECT 1 FROM artifacts WHERE environment=? AND accepted IS NULL',e.id),
      '仍有待验收成果，请先验收或明确放弃未交付变更')
  }
}
async function cleanupPlan(db,e,options={}) {
  const {scope='copy',discard=false}=options
  if (options[automatic]) automaticGuard(db,e)
  check(typeof discard==='boolean','需明确是否放弃未归档的变更')
  cleanupGuard(db,e,scope,discard)
  const saved=results(db,e.id)
  const latest=saved[0]
  let actual=null
  if (scope==='copy' || options[automatic]) {
    actual=await inspectEnvironment(db,e.id,{discard})
    if (scope==='container') check(actual.container && !actual.container.running,'容器未核实停止')
    const preserved=latest?.summary.complete && latest.summary.state===actual.state
    check(discard || (!actual.changed && !latest) || preserved,'副本有未归档的修改，请重新收集并验收，或明确选择放弃')
    if (!discard && !e.plan.simulated) {
      for (const a of saved) await disk('verifyArchive',archiveInput(db,a))
    }
  } else if (!e.plan.simulated && scope==='container') {
    const provider=await import('./managed-docker.mjs')
    const container=await provider.inspectManaged(db,e)
    check(!container.running,'容器仍在运行，请先停止并核实')
  } else if (!e.plan.simulated && scope==='profile') actual=await disk('inspectProfile',diskInput(db,e))
  const plan={id:e.id,scope,discard,identity:scope==='container'?e.resources.containerId:scope==='profile'?e.resources.profileId:e.physical,
    state:actual?.state ?? null,bytes:scope==='container'?null:actual?.bytes ?? null,archives:saved.length,
    awaiting:saved.filter(a=>!a.accepted).length,unchanged:!actual?.changed,...(options[automatic]?{automatic:true}:{})}
  return {...plan,stamp:stamp([e.intent,e.revision,plan,saved.map(a=>[a.id,a.accepted])])}
}
export async function cleanupEnvironment(db,id,options={}) {
  const release=resourceLock(db.home,'operation:'+id)
  let token
  try {
    let e=environmentRow(db,id)
    const prior=options.confirm && db.one("SELECT parameters FROM environment_operations WHERE environment=? AND kind='cleanup' AND token=? AND status='done'",id,options.confirm)
    if (prior) {
      const result=JSON.parse(prior.parameters)
      check(result.scope===(options.scope ?? 'copy') && result.discard===(options.discard ?? false),
        '原回收回执的操作范围不同，不能复用')
      return {id,duplicate:true,scope:result.scope,cleanup:e.cleanup}
    }
    const preview=await cleanupPlan(db,e,options)
    if (options.dryRun===true) return preview
    check(options.confirm===preview.stamp,'回收需确认最新预览指纹，未删除任何资源')
    const {scope,discard,state}=preview
    e=write(db,()=>{
      const latest=environmentRow(db,id)
      check(latest.revision===e.revision,'环境在预览后有变化')
      cleanupGuard(db,latest,scope,discard)
      if (options[automatic]) automaticGuard(db,latest)
      token=preview.stamp
      operation(db,id,'cleanup',token,'pending',scope+(discard?' · 已明确放弃未归档内容':''),
        {scope,discard,identity:preview.identity,state,automatic:options[automatic]===true})
      return updateEnvironment(db,id,{phase:'cleaning',cleanup:'cleaning'})
    })
    if (!e.plan.simulated) {
      if (scope==='copy') await disk('removeCopy',{...diskInput(db,e),expected:state,discard})
      else if (scope==='profile') await disk('removeProfile',{...diskInput(db,e),expected:state})
      else await (await import('./managed-docker.mjs')).removeManaged(db,e)
    }
    return write(db,()=>{
      operation(db,id,'cleanup',token,'done',scope+(discard?' · 已明确放弃未归档内容':''))
      const final=updateEnvironment(db,id,removed(e,scope,discard))
      return {id,scope,cleanup:final.cleanup,archives:preview.archives}
    })
  } catch (error) {
    if (token) throw failure(db,id,'cleanup',token,error,'cleanup_failed')
    throw error
  } finally { release() }
}
