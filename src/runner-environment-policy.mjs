// A target may opt into copies without permitting execution in its source.
// Only the service can synthesize an executable target from a sealed record.
import { isAbsolute,resolve } from 'node:path'
import { contains, foldedPath, now } from './common.mjs'
import { copyModes, templates, reportRules, nodeGrants, agentGrant } from './environment-policy.mjs'
import { environmentRow, copyLocation, operation, checkOrigin, quickCheck, usablePhases, updateEnvironment, write } from './environment-ledger.mjs'
import { resourceLock, stamp } from './environment-fs.mjs'
import { diskInput,ensureIdle } from './environment-provider.mjs'
import { disk } from './environment-worker.mjs'
import { managedRuntime, startManaged, stopManaged } from './managed-docker.mjs'
import { record, requireRunner, RunnerError } from './runner-contract.mjs'

const requirePolicy=test=>requireRunner(test,'policy')
const separate=(a,b)=>!contains(foldedPath(a),foldedPath(b)) && !contains(foldedPath(b),foldedPath(a))
export function validateNodePolicy(home,policy) {
  const cfg=policy.environments
  let available=[]
  if (cfg!==undefined) {
    requirePolicy(record(cfg) && Object.keys(cfg).every(k=>['root','max','days','templates','reports'].includes(k)) &&
      typeof cfg.root==='string' && isAbsolute(cfg.root) && resolve(cfg.root)===cfg.root &&
      !/[\p{Cc}",]/u.test(cfg.root) && separate(home,cfg.root) &&
      Number.isInteger(cfg.max) && cfg.max>=1 && cfg.max<=128 &&
      Number.isInteger(cfg.days) && cfg.days>=1 && cfg.days<=365)
    try {
      available=templates(cfg.templates)
      const paths=reportRules(cfg.reports)
      requirePolicy(available.every(t=>!t.autoCleanup && t.reports.every(path=>paths.includes(path))))
    } catch { throw new RunnerError('policy') }
  }
  for (const r of policy.targets) {
    if (cfg && !r.container) requirePolicy(separate(r.root,cfg.root))
    if (r.copies===undefined) {
      requirePolicy(['templates','transfer','receive','verify','cleanup','discard','direct'].every(key=>r[key]===undefined))
      continue
    }
    requirePolicy(cfg && !r.container && separate(r.root,home) && Array.isArray(r.copies) && r.copies.length &&
      new Set(r.copies).size===r.copies.length && r.copies.every(mode=>copyModes.includes(mode)) &&
      ['transfer','receive','verify','cleanup','discard','direct'].every(key=>r[key]===undefined || typeof r[key]==='boolean') &&
      (!r.receive || r.transfer) && (!r.verify || (Object.hasOwn(policy.agents ?? {},r.agent) && !r.sessions)) &&
      (!r.discard || r.cleanup) && (r.uid===undefined || r.uid===process.getuid()))
    if (r.copies.includes('docker')) {
      requirePolicy(Array.isArray(r.templates) && r.templates.length && new Set(r.templates).size===r.templates.length &&
        r.templates.every(id=>available.some(t=>t.id===id && t.agents[r.agent]===r.version)))
    } else requirePolicy(!r.templates)
  }
}

export function sourceRule(db,source) {
  const rule=db.policy.targets.find(t=>t.copies && t.root===source.root && t.agent===source.agent &&
    t.mode===source.mode && t.output===source.output && t.version===source.version)
  return requireRunner(rule,'policy')
}
export function ruleFor(db,e) {
  const p=e.plan
  const r=sourceRule(db,{root:p.source.root,agent:e.agent,version:p.version,mode:p.agentMode,output:p.output})
  const cfg=db.policy.environments
  requirePolicy(p.instance===db.policy.instance && p.node===db.policy.node && !p.simulated &&
    p.transport==='runner' && r.copies.includes(p.mode) && p.storage.root===cfg.root && p.days<=cfg.days &&
    p.reports.every(path=>cfg.reports?.includes(path)) && p.resource===(r.resource || '') &&
    (!p.template || (r.templates?.includes(p.template.id) &&
      templates(cfg.templates).some(t=>stamp(t)===stamp(p.template)))))
  // Allow revocation immediately. Later policy expansion does not confer
  // new rights on already-created environments.
  const granted=nodeGrants(r)
  for (const key of Object.keys(granted)) granted[key] &&= p.grants?.[key]===true
  return {...r,...granted}
}

export function executionPolicy(db,target,runId) {
  if (!target.environment) return db.policy
  const e=environmentRow(db,target.environment)
  const p=e.plan
  const rule=ruleFor(db,e)
  const actual=copyLocation(e)
  const receipt=e.resources.receipt
  requireRunner(receipt ? target.receipt===stamp(receipt) && target.verification===!!receipt.verification &&
    (!receipt.shared || rule.receive && rule.transfer) && (!receipt.verification || rule.verify && !p.template?.credentials.length) :
    !target.receipt && !db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='receive'",e.id),'handoff')
  requireRunner(stamp(p.adapter)===stamp(agentGrant(db.policy,e.agent,p.mode,true)),'command')
  requireRunner(e.intent===target.intent && e.cleanup==='none' && !e.resources.removed &&
    e.agent===target.agent && p.version===target.version && p.agentMode===target.mode && p.output===target.output &&
    actual.root===target.root && actual.container===target.container && actual.containerId===target.containerId,'environment')
  if (runId) requireRunner(e.current_run===runId && e.phase==='running','inconsistent')
  else requireRunner(!e.current_run && usablePhases.includes(e.phase),'capacity')
  try { checkOrigin(e);quickCheck(db.home,e) } catch { throw new RunnerError('environment') }
  const managed=p.mode==='docker'?managedRuntime(db,e):undefined
  return {agents:db.policy.agents,permitEnvironment:e.id,managed,targets:[
    {...rule,...actual,direct:true,resource:rule.resource,uid:p.template?.uid ?? rule.uid},
  ]}
}

// Hold the operation lock during the entire two-frame admission, including
// probes. A dead connection never launches a process and cannot drop the
// stop/inspection requirement of a partially started managed container.
export async function prepareAdmission(db,request,policy,signal) {
  const {target,runId,session}=request
  if (!target.environment) return
  const id=target.environment
  let release
  try { release=resourceLock(db.home,'operation:'+id) }
  catch { throw new RunnerError('capacity') }
  let admitted=false
  async function finish() {
    try {
      if (!admitted) return
      let current=environmentRow(db,id)
      if (current.current_run===runId) {
        operation(db,id,'admit',runId,'done')
        return
      }
      requireRunner(!current.current_run,'inconsistent')
      if (current.resources.running) current=await stopManaged(db,current)
      operation(db,id,'admit',runId,'failed')
      updateEnvironment(db,id,{phase:current.phase==='starting'?'unknown':
        current.plan.mode==='docker'?'stopped':'ready'})
    } catch {
      if (!environmentRow(db,id).current_run) updateEnvironment(db,id,{phase:'unknown',error:'派发中断，请核实原容器'})
    } finally { release() }
  }
  try {
    const e=write(db,()=>{
      executionPolicy(db,target)
      const row=environmentRow(db,id)
      ensureIdle(db,row,{allowSession:true})
      requireRunner(!row.resources.sessionId || row.resources.sessionId===session?.sessionId,'session')
      operation(db,id,'admit',runId)
      return updateEnvironment(db,id,{phase:'checking_agent',used:now()})
    })
    admitted=true
    await disk(e.resources.receipt?'verifyInput':'validateCopy',{...diskInput(db,e),executing:true})
    signal.throwIfAborted()
    if (e.plan.mode==='docker') {
      const started=await startManaged(db,e)
      policy.managed=managedRuntime(db,started)
    }
    signal.throwIfAborted()
    return finish
  } catch (error) {
    await finish()
    if (error instanceof RunnerError) throw error
    throw new RunnerError('environment')
  }
}
