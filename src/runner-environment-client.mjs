// Only authorized metadata is synchronized. Reading any actual result is a
// separate, explicit request. No node path is ever opened on the controller.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { check, now } from './common.mjs'
import { uuid } from './targets.mjs'
import { runnerRpc } from './runner-client.mjs'
import { count,digest,environmentVersion,fields,hash,record,requireRunner,RunnerError,time,validateHello } from './runner-contract.mjs'
import { choices,copyModes,reportRules,templates,nodeGrants,agentSource,agentGrant } from './environment-policy.mjs'
import { environmentRow, executionReference, saveArtifact, artifactRow, markAccepted, operation, updateEnvironment, notice } from './environment-ledger.mjs'
import { ensureIdle } from './environment-provider.mjs'
import { limits,resourceLock,stamp,sha,validPath } from './environment-fs.mjs'

function source(store,space) {
  return {space:space.id,owner:store.environmentInstance,root:space.root,agent:space.agent,
    mode:space.mode,version:space.agentVersion,output:space.output}
}
function original(store,e) {
  const space=store.requireSpace(e.space)
  const p=e.plan
  requireRunner(p.owner===store.environmentInstance && p.transport==='runner' && space.runner===p.node &&
    !space.container && space.runnerId===p.instance && space.root===p.source.root,'identity')
  return space
}
const ref=e=>({id:e.id,intent:e.intent,owner:e.plan.owner})

async function request(store,space,method,params,beforeWrite) {
  const message={version:environmentVersion,method,params}
  let answer
  try { answer=await (store.environmentRpc || runnerRpc)(space,{op:'environment',...message},beforeWrite?{beforeWrite}:undefined) }
  catch (error) {
    if (error.code==='protocol') throw new RunnerError('environments')
    throw error
  }
  validateHello(answer.hello,space)
  const frame=answer.frame
  requireRunner(fields(frame,['type','version','request','result']) && frame.type==='environment' &&
    frame.version===environmentVersion && frame.request===digest(message) && record(frame.result),'environments')
  return frame.result
}
export async function remoteCapabilities(store,space) {
  const caps=await request(store,space,'capabilities',source(store,space))
  requireRunner(fields(caps,['remote','modes','templates','reports','days','max','sessions','transfer','cleanup','discard','direct','resource',
      ...(caps?.receive===true?['receive']:[]),...(caps?.verify===true?['verify']:[])]) &&
    caps.remote===true && Array.isArray(caps.modes) && caps.modes.every(m=>copyModes.includes(m)) &&
    count(caps.max) && count(caps.days) && caps.days<=365 && caps.days>0 &&
    ['sessions','transfer','cleanup','discard','direct'].every(k=>typeof caps[k]==='boolean') &&
    typeof caps.resource==='string','environments')
  return {...caps,templates:templates(caps.templates),reports:reportRules(caps.reports)}
}
function options(p) {
  return {mode:p.mode,base:p.source?.repo?p.source.base:p.base || 'HEAD',
    template:p.template?.id || null,days:p.days,reports:p.reports}
}
export async function remotePreview(store,space,data) {
  const caps=await remoteCapabilities(store,space)
  check(caps.modes.includes(data.mode),'节点未开放这个副本模式')
  check(caps.resource===(space.resource || ''),'请将工作区共享资源标识与 Runner 来源策略保持一致')
  const opts=choices(data,caps.templates,caps)
  const result=await request(store,space,'preview',{source:source(store,space),options:options(opts)})
  const {plan:p}=result
  requireRunner(record(p) && Object.hasOwn(p,'adapter') &&
    stamp(p.adapter)===stamp(agentGrant(store.config,space.agent,opts.mode,true)),'command')
  requireRunner(record(p) && result.stamp===digest(p) && count(result.free) && p.transport==='runner' && p.simulated===false &&
    p.agent===space.agent && p.space===space.id && p.agentMode===space.mode && p.version===space.agentVersion &&
    p.output===space.output && p.resource===(space.resource || '') && p.owner===store.environmentInstance &&
    p.node===space.runner && p.instance===space.runnerId && record(p.source) && p.source.root===space.root &&
    hash(p.source.snapshot) && count(p.source.bytes) && count(p.source.files) && p.mode===opts.mode &&
    (p.source.revision?/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(p.source.revision) && p.source.base===opts.base :
      !p.source.repo && p.mode!=='worktree' && opts.base==='HEAD') && !p.autoCleanup &&
    record(p.grants) && digest(p.grants)===digest(nodeGrants(caps)) && digest(options(p))===digest(options(opts)) && digest(p.template)===digest(opts.template) &&
    typeof p.storage?.root==='string' && p.storage.root.startsWith('/') && !p.storage.root.split('/').includes('..'),'identity')
  return {...result,caps}
}

const phases=['requested','preparing','checking_image','creating_container','ready','stopped','checking_agent',
  'starting','running','stopping','collecting','collection_failed','awaiting_review','cleaning','cleaned',
  'cleanup_failed','unknown','failed']
function checkState(e,s) {
  requireRunner(fields(s,['id','intent','instance','phase','cleanup','physical','retained','resources','bytes','used','current_run',
    'revision','error','offset','more','artifacts']) && s.id===e.id && s.intent===e.intent && s.instance===e.instance &&
    phases.includes(s.phase) && ['none','cleaning','cleaned','failed'].includes(s.cleanup) &&
    [0,1].includes(s.retained) && count(s.revision) && s.revision>=(e.resources.remoteRevision || 0) &&
    (!s.current_run || uuid(s.current_run)) && (s.bytes===null || count(s.bytes)) && (s.used===null || time(s.used)) &&
    Array.isArray(s.artifacts) && s.artifacts.length<=12 && record(s.resources) && count(s.offset) &&
    typeof s.more==='boolean' && (!s.more || s.artifacts.length>0),'inconsistent')
  const r=s.resources
  if (s.physical || e.physical || ['ready','stopped','awaiting_review'].includes(s.phase)) {
    requireRunner(typeof s.physical==='string' && s.physical===r.copyId && (!e.physical || s.physical===e.physical) &&
      r.work===join(e.plan.storage.root,e.id,'work-'+e.id) &&
      (!r.containerId || hash(r.containerId)) && (!e.resources.containerId || r.containerId===e.resources.containerId) &&
      (!e.resources.containerSeal || r.containerSeal===e.resources.containerSeal) &&
      (!e.resources.profileId || r.profileId===e.resources.profileId) &&
      (!e.resources.baseline || r.baseline===e.resources.baseline) &&
      (!e.resources.receipt || r.receipt && digest(e.resources.receipt)===digest(r.receipt)),'inconsistent')
  }
}
function testCounts(t) {
  return t===null || (fields(t,['passed','failed','skipped','todo','total']) &&
    Object.values(t).every(n=>count(n) && n<=10000000) && t.total===t.passed+t.failed+t.skipped+t.todo)
}
const oid=value=>typeof value==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
function verifyResult(e,a) {
  const s=a.summary
  requireRunner(fields(a,['id','environment','agent','job','run_id','session','turn','created','accepted','summary']) && uuid(a.id) &&
    a.environment===e.id && a.agent===e.agent && time(a.created) && (a.accepted===null || time(a.accepted)) &&
    ['run_id','session','turn'].every(k=>a[k]===null || uuid(a[k])) &&
    (a.run_id?count(a.job) && a.job>0:a.job===null) && !!a.session===!!a.turn &&
    fields(s,['state','tree','head','bytes','excluded','warnings','reports','views','complete','previous']) &&
    hash(s.state) && oid(s.tree) && (e.plan.mode==='worktree'?oid(s.head):s.head===null) &&
    (s.previous===null || uuid(s.previous)) && count(s.bytes) && s.bytes<=limits.total && count(s.excluded) && Array.isArray(s.warnings) &&
    s.warnings.every(w=>typeof w==='string' && w.length<=240) &&
    Array.isArray(s.reports) && s.reports.length<=12 && s.reports.every(r=>fields(r,['name','bytes','sha256','tests','binary']) && testCounts(r.tests) && typeof r.binary==='boolean' &&
      e.plan.reports.includes(r.name) && count(r.bytes) && r.bytes<=limits.report && hash(r.sha256)) &&
    record(s.views) && s.views.cumulative && Object.entries(s.views).every(([k,v])=>
      ['cumulative','index','committed','turn'].includes(k) &&
      fields(v,['files','added','removed','binary','bytes','sha256','manifest','truncated']) && hash(v.manifest) &&
      count(v.files) && v.files<=2*limits.paths && typeof v.truncated==='boolean' && count(v.added) && count(v.removed) && count(v.binary) &&
      (hash(v.sha256) ? count(v.bytes) && v.bytes<=limits.patch : v.bytes===null && v.sha256===null && !s.complete)) &&
    typeof s.complete==='boolean' && (!s.complete || !s.excluded),'inconsistent')
}

async function mirror(store,e,first) {
  const space=original(store,e)
  const page=offset=>request(store,space,'sync',{...ref(e),offset})
  const s=first || await page(0)
  checkState(e,s)
  const artifacts=[]
  for (let p=s;;) {
    requireRunner(p.offset===artifacts.length && p.revision===s.revision,'inconsistent')
    artifacts.push(...p.artifacts)
    if (!p.more) break
    requireRunner(artifacts.length<100000,'storage')
    p=await page(artifacts.length)
    checkState(e,p)
  }
  for (const [i,a] of artifacts.entries()) {
    verifyResult(e,a)
    requireRunner(a.summary.previous===(artifacts[i-1]?.id ?? null) &&
      !!a.summary.views.turn===(i>0) && (!a.accepted || a.summary.complete),'inconsistent')
  }
  return store.tx(()=>{
    const current=environmentRow(store,e.id)
    check(current.revision===e.revision,'本机环境记录已变化，请重新核对')
    const known=store.many('SELECT id,accepted FROM artifacts WHERE environment=? ORDER BY rowid',e.id)
    requireRunner(known.every((v,i)=>v.id===artifacts[i]?.id && (!v.accepted || v.accepted===artifacts[i].accepted)),'inconsistent')
    if (current.current_run) {
      ensureIdle(store,current,{allowSession:true,allowQueue:true})
      const delivered=artifacts.some(a=>a.run_id===current.current_run)
      requireRunner(s.current_run===current.current_run || (!s.current_run && delivered),'inconsistent')
      if (delivered) operation(store,e.id,'collect',current.current_run,'done')
    }
    for (const a of artifacts) {
      if (a.run_id) {
        const ref=executionReference(store,e.id,a.run_id)
        requireRunner(ref.job===a.job && ref.session===a.session && ref.turn===a.turn,'inconsistent')
        const j=store.one('SELECT j.environment,j.id,j.agent FROM jobs j JOIN execution_runs r ON r.job=j.id WHERE r.run_id=?',a.run_id)
        const assigned=store.one('SELECT environment,job,run_id FROM artifacts WHERE id=?',a.id)
        requireRunner((assigned && assigned.environment===e.id && assigned.job===a.job && assigned.run_id===a.run_id) ||
          (j && j.id===a.job && j.environment===e.id && j.agent===e.agent),'inconsistent')
      }
      const row=saveArtifact(store,e.id,{artifactId:a.id,runId:a.run_id,job:a.job,session:a.session,
        turn:a.turn,summary:a.summary,created:a.created,accepted:a.accepted})
      if (a.accepted && !row.accepted) markAccepted(store,a.id,a.accepted)
    }
    const resources={...s.resources,remoteRevision:s.revision}
    const phase=s.phase
    return updateEnvironment(store,e.id,{resources,phase,physical:s.physical,cleanup:s.cleanup,current_run:s.current_run,
      used:s.used,bytes:s.bytes,retained:s.retained,error:s.error?'节点资源需要核实，请检查原节点登记和现场':''})
  })
}
export async function remoteCreate(store,e) {
  const space=agentSource(original(store,e),e.agent,e.plan.agentMode)
  try {
    const response=await request(store,space,'create',{id:e.id,intent:e.intent,
      source:source(store,space),options:options(e.plan)})
    return await mirror(store,e,response).then(row=>{
      operation(store,e.id,'create',e.intent,'done')
      return row
    })
  } catch (error) {
    remoteFailure(store,e,'create',e.intent,error)
    throw error
  }
}
function remoteFailure(store,e,kind,key,error) {
  store.tx(()=>{
    const current=environmentRow(store,e.id)
    operation(store,e.id,kind,key,'unknown')
    if (current.revision!==e.revision) return
    updateEnvironment(store,e.id,{phase:'unknown',error:'节点操作回执缺失或不匹配，请核实原环境。'+
      (error instanceof RunnerError?error.message:'')})
    notice(store,e,'error',kind+':'+key,'节点环境需要核实')
  })
}
export async function syncRemote(store,e) {
  try {
    return await mirror(store,e)
  } catch (error) {
    // A stopped run can outlive its control connection. Retry metadata
    // queries only. Changing instance or damaged receipts need a human.
    const retry=error instanceof RunnerError && ['connection','timeout','storage','stale'].includes(error.code)
    store.tx(()=>{
      const current=environmentRow(store,e.id)
      if (current.revision!==e.revision || current.phase!=='collecting' || !current.current_run) return
      const message=retry?'尚未收到节点成果回执，将自动重试查询原登记。':
        '节点身份、策略或成果回执未通过核验。请核实原节点，未重新执行任务。'
      if (current.error===message) return
      updateEnvironment(store,e.id,{phase:retry?'collecting':'unknown',error:message})
      notice(store,e,'error','sync:'+e.current_run,retry?'尚未收到节点成果回执':'节点成果需要核实')
    })
    throw error
  }
}
export async function remoteAction(store,e,action,data) {
  const space=original(store,e)
  const send=(method,fields={})=>request(store,space,method,{...ref(e),...fields})
  if (action==='accept') {
    const row=artifactRow(store,data.artifactId)
    requireRunner(row.environment===e.id,'archive')
    operation(store,e.id,'accept',row.id)
    const ack=await send('accept',{artifact:row.id,summary:stamp(row.summary)})
    requireRunner(ack.id===row.id && time(ack.accepted),'archive')
    return markAccepted(store,row.id,ack.accepted)
  }
  const method=({environmentInspect:'inspect',environmentCollect:'collect',environmentRecover:'recover',
    environmentRetain:'retain',environmentStop:'stop',environmentCleanup:'cleanup'})[action]
  check(method,'未知远程环境操作')
  const release=resourceLock(store.home,'operation:'+e.id)
  const key=method==='cleanup' && data.confirm || randomUUID()
  let changed=false
  try {
    e=environmentRow(store,e.id)
    ensureIdle(store,e,{allowSession:method!=='cleanup',allowQueue:method==='recover'})
    const preview=method==='cleanup' && data.dryRun===true
    const params={}
    if (method==='cleanup') {
      check(preview || hash(data.confirm),'请明确确认回收指纹')
      check(!e.current_run && e.phase!=='unknown','请先核实原节点环境或完成收集')
      const archived=store.one("SELECT id FROM managed_sessions WHERE environment=? AND lifecycle='archived'",e.id) ||
        store.one("SELECT token AS id FROM environment_operations WHERE environment=? AND kind='session_clear' AND status='done'",e.id)
      Object.assign(params,{scope:data.scope || 'copy',discard:data.discard ?? false,dryRun:preview,
        confirm:preview?null:data.confirm,archive:e.resources.sessionId && archived?.id || null})
    } else if (method==='retain') params.retain=data.retain ?? true
    else if (method==='collect') params.key=key
    if (preview) return await send(method,params)
    e=store.tx(()=>{
      const current=environmentRow(store,e.id)
      check(current.revision===e.revision,'环境状态已改变')
      ensureIdle(store,current,{allowSession:method!=='cleanup',allowQueue:method==='recover'})
      operation(store,e.id,method,key)
      return updateEnvironment(store,e.id,{phase:method==='cleanup'?'cleaning':method==='collect'?'collecting':'checking'})
    })
    changed=true
    if (method==='recover') {
      if (!e.physical && !e.resources.copyId && !e.current_run && !e.resources.remoteRevision &&
          !store.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='create' AND status='done'",e.id)) {
        const p=e.plan
        const result=await request(store,space,'reconcileCreate',{id:e.id,intent:e.intent,mode:p.mode,
          source:source(store,{...space,root:p.source.root,agent:p.agent,mode:p.agentMode,agentVersion:p.version,output:p.output}),
          proof:stamp([p.storage,p.source.sourceId,p.source.repo]),engine:p.engine?stamp(p.engine):null})
        requireRunner(fields(result,['id','intent','withdrawn']) && result.id===e.id && result.intent===e.intent &&
          typeof result.withdrawn==='boolean','inconsistent')
        if (result.withdrawn) return store.tx(()=>{
          const current=environmentRow(store,e.id)
          check(current.revision===e.revision && !current.physical && !current.current_run,'环境记录有变化，请重新核对')
          const reason='原节点确认未创建，已撤销该标识。没有删除任何资源。'
          operation(store,e.id,'create',e.intent,'failed',reason)
          operation(store,e.id,'recover',key,'done',reason)
          return updateEnvironment(store,e.id,{phase:'cleaned',cleanup:'cleaned',error:reason,bytes:0,resources:{neverCreated:true}})
        })
      }
      const actual=await send('sync',{offset:0})
      checkState(e,actual)
      if (actual.cleanup==='cleaned' || (actual.phase==='collecting' && actual.current_run)) {
        const row=await mirror(store,e,actual)
        operation(store,e.id,'recover',key,'done')
        operation(store,e.id,'create',e.intent,'done')
        return row
      }
    }
    const result=await send(method,params)
    const updated=await mirror(store,e)
    operation(store,e.id,method,key,'done')
    if (method==='recover') operation(store,e.id,'create',e.intent,'done','已核实节点回执')
    if (method==='collect') return artifactRow(store,result.artifact)
    return ['retain','recover'].includes(method)?updated:result
  } catch (error) {
    if (changed) remoteFailure(store,e,method,key,error)
    throw error
  } finally { release() }
}

function read(store,e,a,part,{view='cumulative',offset=0,file=null,report=null},beforeWrite) {
  return request(store,original(store,e),'transfer',{...ref(e),artifact:a.id,part,view,offset,file,report},beforeWrite)
}
export async function remoteRead(store,e,a,action,data,artifact) {
  const diff=action==='artifactDiff'
  const value=await read(store,e,a,diff?'diff':'manifest',data)
  if (diff) {
    requireRunner(typeof value.text==='string' && Buffer.byteLength(value.text)<=300*1024 &&
      typeof value.truncated==='boolean','archive')
    return {text:value.text,binary:!!value.binary,truncated:value.truncated,redacted:!!value.redacted}
  }
  const view=data.view || 'cumulative'
  const v=a.summary.views[view]
  const mode=m=>['000000','100644','100755','120000'].includes(m)
  requireRunner(value.total===v.files && value.offset===(data.offset ?? 0) && count(value.offset) &&
    Array.isArray(value.files) && value.files.length<=200 && value.offset+value.files.length<=v.files &&
    (value.files.length || value.offset===v.files) && value.files.every(f=>record(f) && validPath(f.name) &&
      (f.status==='R'?validPath(f.from):f.from===null) && ['A','D','M','R','T'].includes(f.status) &&
      mode(f.mode) && mode(f.oldMode) && count(f.bytes) && f.bytes<=limits.file &&
      typeof f.binary==='boolean' && typeof f.symlink==='boolean' &&
      (f.status==='D'?f.sha256===null:hash(f.sha256)) &&
      (f.binary?f.added===null && f.removed===null:count(f.added) && count(f.removed)) &&
      (!v.sha256 || (count(f.offset) && count(f.length) && f.offset+f.length<=v.bytes && typeof f.truncated==='boolean'))),'archive')
  return {...artifact,view,files:value.files,total:value.total,offset:value.offset}
}
export async function remoteExport(store,e,a,opts,guard=()=>{}) {
  const expected=opts.report!=null?a.summary.reports[opts.report]:a.summary.views[opts.view]
  requireRunner(a.summary.complete && hash(expected?.sha256) && count(expected.bytes) && expected.bytes<=limits.patch,'archive')
  const body=Buffer.alloc(expected.bytes)
  let offset=0
  do {
    guard()
    const chunk=await read(store,e,a,'chunk',{...opts,offset},guard)
    guard()
    requireRunner(chunk.offset===offset && chunk.size===body.length && typeof chunk.bytes==='string','archive')
    const data=Buffer.from(chunk.bytes,'base64')
    requireRunner(data.length<=192*1024 && (data.length || !body.length) && offset+data.length<=body.length &&
      data.toString('base64')===chunk.bytes && sha(data)===chunk.sha256,'archive')
    data.copy(body,offset)
    offset+=data.length
  } while (offset<body.length)
  requireRunner(sha(body)===expected.sha256,'archive')
  return body
}
