import { createHash, randomUUID } from 'node:crypto'
import { check, clean, configAt, now, redact } from './common.mjs'
import { protectCopy } from './mission-ledger.mjs'
import { executionSpace, taskSpace, forJob } from './environment-ledger.mjs'
import { projectRecommend } from './discovery.mjs'
import { contextFor } from './memory.mjs'
import { noteSource, authorizedRoot } from './evidence.mjs'
import { submit, approve, planOf, jobView, inputDigest, dispatchRecord } from './jobs.mjs'
import { initialRoute, routeReason, routeRecord, suggest } from './router.mjs'
import { semanticRouter } from './semantic.mjs'
import { availability, capabilities, protocolFor } from './harness.mjs'
import { toolInstances, instanceReady } from './tool-registry.mjs'
import { validateInstance, ordinary, commandKey, policyFor } from './harness-policy.mjs'
import { recommendHarness, choiceRecord, requireHarness } from './harness-selection.mjs'
import { transferSelection } from './task-transfer.mjs'

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const invalid='工作区、资料、草稿或程序配置有变化。请核对更新后的预览再确认。'
const keyPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export const draftRevision=(store,j)=>hash([j.id,j.status,j.space,j.agent,j.prompt,j.environment,j.updated,routeRecord(store,j)])
function savedDraft(store,data) {
  if (!data.id) return {edits:data}
  const job=store.job(data.id)
  check(job.status==='proposed','任务已处理，不能重复分发')
  const route=routeRecord(store,job)
  if (data.revision) check(data.revision===draftRevision(store,job),'草稿已在别处更新，请重新打开。')
  if (job.environment) check(!data.environment || data.environment===job.environment,'请使用原执行环境。')
  // A partial edit must not erase an earlier installation or switch it to
  // the default command. Clients clear a choice explicitly with null.
  return {job,route,edits:{space:data.unselected?null:job.space,agent:job.agent,
    instance:route?.instance,prompt:job.prompt,...data}}
}

function taskOptions(store,data,job,route) {
  const prior=route?.task
  const batch=prior?.batch || data.batch
  const parent=job?.parent || data.parent
  const space=data.space && store.space(data.space)
  if (data.transfer) check(!job && !batch && !data.environment && !data.routeToken && parent===data.transfer.source,
    '请从原任务或原会话选择交接资料。')
  const transfer=prior?.transfer || (data.transfer?transferSelection(store,space,data.transfer):undefined)
  if (prior?.batch && data.batch) check(hash(data.batch)===hash(prior.batch),'请使用原批次的项目。')
  if (batch) {
    check(!data.routeToken && (!job || prior?.batch || job.origin==='manual' && !job.parent && !job.event && !job.environment && data.revision),
      '本批仅按本机已确认资料推荐。')
    if (data.space) check(Array.isArray(batch) && batch.includes(data.space),'仅可选择本批已登记项目。')
  }
  if (parent && (!job || job.origin==='manual')) {
    const base=store.job(parent)
    if (!job && !transfer) check(['followup','related'].includes(data.relation) && base.status==='succeeded' &&
      !['session.turn','mission.step'].includes(base.origin) && !base.environment,'只能关联原项目已完成的普通任务。')
    check(base.space===data.space && (!data.parent || !job || job.parent===data.parent),'关联任务仅限原项目，请在其他项目新建空白任务。')
  }
  if (transfer) check(!batch && !data.environment && !data.allowWrite && space?.id===store.job(transfer.source).space,
    '交接只可在原项目以分析模式执行。')
  const commands=!!(data.commands ?? prior?.commands)
  const adjustable=space?.kind==='local' && !data.environment && !job?.environment && space.mode==='work'
  const write=!!(adjustable && (data.allowWrite ?? prior?.write))
  // An incoming proposal has no local write grant. Keep an explicit later
  // confirmation (and legacy scopes), never a permission in the envelope.
  const incoming=job?.event && ordinary(space) && policyFor(store,space)?.mode!=='legacy'
  const analysisOnly=adjustable && (data.allowWrite===false || incoming && !write) || (data.analysisOnly ?? prior?.analysisOnly)
  const deferTool=!data.agent && (!!data.deferTool || prior?.deferTool)
  const relation=transfer?'transfer':job?prior?.relation:data.parent?data.relation:undefined
  if (analysisOnly || write || batch || relation || deferTool || prior || commands)
    return {batch,analysisOnly:!!analysisOnly || !!transfer,write:write && !analysisOnly && !transfer,deferTool:!!deferTool,relation,transfer,commands}
}

function draftRoute(store,data,prompt,task,job) {
  if (task?.batch) {
    const {code,space,reason,score}=projectRecommend(store,{spaces:task.batch,prompt})
    return {kind:'rules',code,space,score,reason,agent:null}
  }
  if (data.routeToken) {
    check(!data.direct && !data.parent,'指定工作区时不能请求语义推荐')
    return semanticRouter(store).resolve(data.routeToken,{prompt,id:data.id})
  }
  if (job) return data.reroute && !job.environment && !job.parent?suggest(store,prompt):null
  if (data.parent) return {kind:task.relation,space:data.space,agent:data.agent || null,
    reason:'沿用任务 #'+data.parent+' 的项目，单独确认本次输入'}
  if (data.direct===true && data.space && data.selection) return {kind:'direct',space:data.space,agent:null,reason:'本次已指定项目'}
  if (data.direct===true && data.space) return task?.deferTool
    ? {kind:'direct',space:data.space,agent:null,reason:'已选择项目，AI 工具待选择'}
    : initialRoute(store,{space:data.space,agent:data.agent,prompt})
  return suggest(store,prompt)
}

// The same logical click may reach the service twice or after a restart.
// The request is consumed in the same SQLite transaction as the write.
function requestKey(data) {
  if (data.id || data.routeToken) return null
  const key=data.clientKey || data.stamp?.split('.')[0]
  return keyPattern.test(key)?key:randomUUID()
}
export function commitDraftRequest(store,data,fn) {
  check(process.env.SUPER_POKEMON_WORKER!=='1','仅限本机用户操作。')
  return store.tx(()=>{
    const key=requestKey(data)
    if (key) check(!store.one('SELECT 1 FROM draft_requests WHERE request=?',key),'这次确认已处理，请打开原任务。')
    const result=fn()
    if (key) store.run('INSERT INTO draft_requests(request,job) VALUES(?,?)',key,result.id)
    return result
  })
}
function commit(store,data,fn) {
  const job=commitDraftRequest(store,data,fn)
  if (data.routeToken) semanticRouter(store).discard(data.routeToken)
  return jobView(job)
}
function provenance(store,sources) {
  return sources.map(({id,scope,ref})=>{
    if (!id) return {scope,ref}
    const n=store.one('SELECT id,scope,job,origin,updated FROM notes WHERE id=?',id)
    return {...n,ref,evidence:noteSource(store,n)}
  })
}

// Remember what this editor actually showed before a manual choice. A
// preview never writes a task, stores prompt text, or authorizes a launch.
// Persist only the server-built record when the user saves or confirms.
const previews=new WeakMap()
function editorTrace(store,data,space,job) {
  if (!keyPattern.test(data.clientKey) || !data.prompt?.trim()) return {}
  if (!previews.has(store)) previews.set(store,new Map())
  const cache=previews.get(store)
  const key=hash([data.clientKey,space.id,job?.id,data.revision])
  const prior=cache.get(key)
  return {previous:prior && now()-prior.time<1800000?prior.record:null,remember:record=>{
    cache.delete(key)
    if (cache.size>=64) cache.delete(cache.keys().next().value)
    cache.set(key,{time:now(),record})
  }}
}

function prepare(store,input,viewing=false) {
  const {job,route:priorRoute,edits:data}=savedDraft(store,input)
  let task=taskOptions(store,data,job,priorRoute)
  const space=taskSpace(executionSpace(store,data.space,data.environment || job?.environment,data.agent || job?.agent),
    task?.analysisOnly,task || {})
  const prompt=clean(data.prompt ?? job?.prompt,6001)
  check(prompt.length<=6000 && redact(prompt)===prompt,'请检查任务长度和敏感信息')
  const route=draftRoute(store,data,prompt,task,job)
  const prior=job && (!job.space || job.space===space.id) && job.agent
  let instance=Object.hasOwn(data,'instance')?data.instance:priorRoute?.instance
  let agent=data.agent || (space.environment?space.agent:prior || (route?.space===space.id && route.agent) || space.agent)
  const fromSaved=!Object.hasOwn(input,'agent') && !priorRoute?.reviews &&
    (priorRoute?.task?.selection || (priorRoute?.task?.suggestTool?'auto':null))
  const selection=data.selection || fromSaved || (data.agent?'manual':task?.deferTool || job?.space && !job.agent?'defer':'auto')
  check(['manual','auto','defer'].includes(selection),'请核对工具选择方式。')
  if (selection==='defer') {
    check(ordinary(space),'请先为这份草稿选择 AI 工具')
    agent=null
    instance=null
  }
  const smart=!store.demo && ordinary(space) && (data.selection || fromSaved || !data.agent && !data.routeToken && selection==='auto' ||
    instance || task?.transfer || task?.commands)
  const recommended=smart && recommendHarness(store,space,prompt,{manual:selection==='manual' && agent?instance || commandKey(agent):null,
    batch:task?.batch,commands:task?.commands,independent:task?.transfer?.authors || task?.transfer?.agent})
  const advice=recommended?.advice
  if (advice && selection==='auto') {
    const selected=advice.selected
    agent=selected?.split(':')[0] || null
    instance=selected && !selected.endsWith(':command')?selected:null
  }
  check(!agent || store.agents.includes(agent),'请选择可用的 Agent')
  const {payload,sources,skipped}=contextFor(store,space,prompt)
  const origins=provenance(store,sources)
  let info,blocked=false,blockReason=''
  if (instance) {
    validateInstance(store,space,agent,instance)
    info=toolInstances(store).find(t=>t.instance===instance && t.capabilities.version)
    if (!info && (data.allowUnavailable || advice)) {
      info={id:agent,instance,source:instance.split(':')[1],state:'missing',available:false}
    }
    check(info,'不支持此接入方式，请重新选择工具。')
    blocked=!instanceReady(info)
    if (blocked && !data.allowUnavailable && !data.selection && !priorRoute?.task?.decision) check(false,'请先在 AI 工具中检查版本和登录状态，再确认任务。')
  } else if (agent) info=availability(store)[agent]
  if (agent && !blocked) {
    try { requireHarness(store,space,agent,instance,prompt,{commands:space.commands,independent:space.transfer?.authors || space.transfer?.agent}) }
    catch (e) { blocked=true; blockReason=e.message }
  }
  if (advice) {
    const raw=selection==='manual' && agent && !instance
    if (raw) {
      advice.blocked=blocked || !info?.path || advice.needs.dialog
      advice.summary=blockReason || (info?.path?'本次指定命令行配置，账号和服务由原程序管理':'本机未找到指定命令，请检查工具')
    } else if (selection==='defer') advice.summary='接入或选择工具后再执行。'
    else if (blockReason && !advice.needs.dialog) advice.summary=blockReason
    blocked=blocked || advice.blocked || !agent
    const trace=editorTrace(store,data,space,job)
    const decision=choiceRecord(advice,agent,instance,selection,trace.previous || priorRoute?.task?.decision)
    if (viewing) trace.remember?.(decision)
    task={...task,selection,deferTool:!agent,decision}
  }
  // A blocked installation must not fall through to the raw command, even
  // when constructing the non-executable stamp for a repair draft.
  const plan=planOf(store,space,blocked?null:agent,prompt,payload.items,true,blocked?null:instance)
  const unavailableRoot=JSON.parse(plan).local?.directory===null
  const key=requestKey(data)
  const stamp=(key?key+'.':'')+hash([plan,job?draftRevision(store,job):null,route,task,data.parent || null,
    key,origins,blocked?[agent,instance]:null,space.label,space.keywords])
  const protocol=agent && protocolFor(store.config,agent,space)
  const agentInfo=agent?{...info,protocol,capabilities:capabilities(protocol)}:null
  const visible={...payload,origins,skipped,stamp,space,route,agent,instance,agentInfo,advice,blocked,blockReason,unavailableRoot}
  return {visible,plan,task,job,data:{...data,agent,instance}}
}
export function preview(store,data) {
  return prepare(store,data,true).visible
}

// Keep the original project entry API for older clients. It can only
// prepare or save a local proposed job, never bind a copy or dispatch.
export function projectInput(store,data) {
  check(!store.demo && store.requireSpace(data.space).kind==='local','请选择自己的本地项目。')
  return {space:data.space,agent:data.agent || null,instance:data.instance,prompt:data.prompt,direct:true,
    stamp:data.stamp,clientKey:data.clientKey,deferTool:!data.agent}
}

export function saveDraft(store,input,firstProject=false) {
  return commit(store,input,()=>{
    const {job,route,edits}=savedDraft(store,input)
    let data=edits
    let task
    const prompt=clean(data.prompt,6001)
    check(prompt && prompt.length<=6000,'任务字数应为 1 至 6000')
    check(redact(prompt)===prompt,'任务疑似包含凭据，请移除后再提交')
    if (data.space && (firstProject || data.stamp || data.id || data.transfer || data.selection)) {
      const current=prepare(store,input)
      check(current.visible.stamp===data.stamp,firstProject?'项目资料或工具已变化，请重新预览。':invalid)
      data=current.data
      task=current.task
    } else task=taskOptions(store,data,job,route)
    const next=draftRoute(store,data,prompt,task,job)
    if (!job) return submit(store,{space:data.space,agent:data.agent,instance:data.instance,prompt,parent:data.parent,
      environment:data.environment,unselected:!!data.unselected && !data.space,deferTool:task?.deferTool,task,draftOnly:true},next)
    check(job.origin==='manual' && data.revision && !job.event && route,'请重新打开本机草稿。')
    const space=data.space || null,agent=data.agent || null
    const environment=job.environment || data.environment || null
    protectCopy(store,environment)
    if (environment) check(space && agent && executionSpace(store,space,environment,agent).agent===agent,'该环境已绑定其他 Agent')
    check(!agent || store.agents.includes(agent),'请选择可用的 Agent')
    if (data.instance) validateInstance(store,space?store.requireSpace(space):null,agent,data.instance)
    const rec=next || route.followup || route.recommendation
    store.run('UPDATE job_routes SET recommendation=?,prompt_edited=max(prompt_edited,?) WHERE job=?',
      JSON.stringify({...route.recommendation,withdrawn:route.withdrawn,followup:next || route.followup,instance:data.instance || undefined,task}),
      Number(job.prompt!==prompt),job.id)
    store.run('UPDATE jobs SET space=?,agent=?,prompt=?,reason=?,environment=?,updated=? WHERE id=?',
      space,agent,prompt,routeReason(rec,space,agent,task?.decision),environment,now(),job.id)
    store.run("UPDATE events SET body=?,space=? WHERE source='manual' AND job=? AND kind='proposal'",prompt,space,job.id)
    store.markDirty(job.space)
    store.markDirty(space)
    return store.job(job.id)
  })
}

export function dispatchDraft(store,input) {
  return commit(store,input,()=>{
    if (!store.demo) store.config=configAt(store.home)
    const {visible:current,plan,task,job:existing,data}=prepare(store,input)
    check(current.agent,'请先为这份草稿选择 AI 工具')
    check(!current.unavailableRoot,'项目目录已移动或不可用，请先核对位置。')
    check(!current.blocked,current.blockReason || '请先检查原 AI 工具的版本、登录或服务状态。')
    check(data.stamp===current.stamp,invalid)
    const job=existing || submit(store,{space:data.space,agent:current.agent,instance:data.instance,prompt:data.prompt,parent:data.parent,task},current.route)
    const queued=approve(store,job.id,{...data,agent:current.agent,analysisOnly:!!task?.analysisOnly},
      existing?current.route:null,current.items,task)
    // SQLite protects the records, not a concurrent external change to a
    // directory or executable. Roll back the approval if the plans differ.
    check(queued.plan===plan,invalid)
    return queued
  })
}

// No second copy of a user's documents is kept in the database. Reconstruct
// the original order, ignoring unrelated new matches, and disclose nothing
// unless the entire list still reproduces the approved input fingerprint.
export function suppliedMaterials(store,id) {
  check(process.env.SUPER_POKEMON_WORKER!=='1','仅限本机用户核对资料。')
  const job=store.job(id)
  const unavailable='当前授权或资料已变化，无法重现派发时的摘录。仅保留来源记录。'
  try {
    check(job.status==='succeeded' && dispatchRecord(store,id)?.dispatched,unavailable)
    authorizedRoot(store,job)
    const space=forJob(store,job)
    const plan=JSON.parse(job.plan)
    check(plan.personal===space.personal && plan.vault===store.config.vault && plan.policy===space.policy &&
      hash(plan.refs)===hash(space.refs),unavailable)
    const references=JSON.parse(job.inputs)
    check(references.length>0 && references.length<=(plan.transfer?12:7),unavailable)
    const {sources,payload}=contextFor(store,space,job.prompt)
    if (plan.transfer) {
      // Two selected file excerpts can have the same display name. Match by
      // their sealed order and the complete approved input, never by label.
      check(references.length===payload.items.length && inputDigest(job.prompt,payload.items)===plan.input,unavailable)
      authorizedRoot(store,job)
      return {items:payload.items}
    }
    const items=references.map(ref=>{
      const i=sources.findIndex(s=>ref.id===s.id && ref.scope===s.scope && ref.ref===s.ref)
      return check(payload.items[i],unavailable)
    })
    check(inputDigest(job.prompt,items)===plan.input,unavailable)
    authorizedRoot(store,job)
    return {items}
  } catch {return {unavailable}}
}
