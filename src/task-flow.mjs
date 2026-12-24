import { createHash, randomUUID } from 'node:crypto'
import { check, clean, configAt, now, redact } from './common.mjs'
import { protectCopy } from './mission-ledger.mjs'
import { executionSpace, taskSpace } from './environment-ledger.mjs'
import { projectRecommend } from './discovery.mjs'
import { contextFor } from './memory.mjs'
import { noteSource, authorizedRoot } from './evidence.mjs'
import { submit, approve, planOf, jobView, inputDigest, dispatchRecord } from './jobs.mjs'
import { initialRoute, routeReason, routeRecord, suggest } from './router.mjs'
import { semanticRouter } from './semantic.mjs'
import { availability, capabilities, protocolFor } from './harness.mjs'
import { toolInstances } from './tool-registry.mjs'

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
  if (prior?.batch && data.batch) check(hash(data.batch)===hash(prior.batch),'请使用原批次的项目。')
  if (batch) {
    check(!data.routeToken && (!job || prior?.batch || job.origin==='manual' && !job.parent && !job.event && !job.environment && data.revision),
      '本批仅按本机已确认资料推荐。')
    if (data.space) check(Array.isArray(batch) && batch.includes(data.space),'仅可选择本批已登记项目。')
  }
  if (parent && (!job || job.origin==='manual')) {
    const base=store.job(parent)
    if (!job) check(['followup','related'].includes(data.relation) && base.status==='succeeded' &&
      !['session.turn','mission.step'].includes(base.origin) && !base.environment,'只能关联原项目已完成的普通任务。')
    check(base.space===data.space && (!data.parent || !job || job.parent===data.parent),'关联任务仅限原项目，请在其他项目新建空白任务。')
  }
  const space=data.space && store.space(data.space)
  const adjustable=space?.kind==='local' && !data.environment && !job?.environment && space.mode==='work'
  const write=!!(adjustable && (data.allowWrite ?? prior?.write))
  const analysisOnly=adjustable && data.allowWrite===false || (data.analysisOnly ?? prior?.analysisOnly)
  const deferTool=!data.agent && (!!data.deferTool || prior?.deferTool)
  const relation=job?prior?.relation:data.parent?data.relation:undefined
  if (analysisOnly || write || batch || relation || deferTool || prior)
    return {batch,analysisOnly:!!analysisOnly,write:write && !analysisOnly,deferTool:!!deferTool,relation}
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

function prepare(store,input) {
  const {job,route:priorRoute,edits:data}=savedDraft(store,input)
  const task=taskOptions(store,data,job,priorRoute)
  const space=taskSpace(executionSpace(store,data.space,data.environment || job?.environment,data.agent || job?.agent),task?.analysisOnly)
  const prompt=clean(data.prompt ?? job?.prompt,6001)
  check(prompt.length<=6000 && redact(prompt)===prompt,'请检查任务长度和敏感信息')
  const deferred=!data.agent && (task?.deferTool || job?.space && !job.agent)
  if (deferred) check(space.kind==='local' && !space.environment,'请先为这份草稿选择 AI 工具')
  const route=draftRoute(store,data,prompt,task,job)
  const prior=job && (!job.space || job.space===space.id) && job.agent
  const agent=deferred ? null : data.agent || (space.environment?space.agent:prior || (route?.space===space.id && route.agent) || space.agent)
  check(deferred || store.agents.includes(agent),'请选择可用的 Agent')
  const {payload,sources,skipped}=contextFor(store,space,prompt)
  const origins=provenance(store,sources)
  const instance=Object.hasOwn(data,'instance')?data.instance:priorRoute?.instance
  let info
  if (instance) {
    check(['codex:managed','codex:external'].includes(instance) && agent==='codex' && space.kind==='local' && !space.environment,
      '请重新选择本机安装实例。')
    info=toolInstances(store).find(t=>t.instance===instance && t.connected)
    if (!info && data.allowUnavailable) {
      // Keep an orphaned binding visible and blocked. Never use the other
      // installation, a custom adapter or a default command in its place.
      info={id:'codex',instance,source:instance.split(':')[1],state:'missing',available:false}
    }
    check(info,'不支持此接入方式，请重新选择工具。')
  } else if (agent) info=availability(store)[agent]
  const blocked=!!(data.allowUnavailable && instance && !info.available)
  const plan=planOf(store,space,agent,prompt,payload.items,true,blocked?null:instance)
  const unavailableRoot=JSON.parse(plan).local?.directory===null
  const key=requestKey(data)
  const stamp=(key?key+'.':'')+hash([plan,job?draftRevision(store,job):null,route,task,data.parent || null,
    key,origins,blocked?instance:null,space.label,space.keywords])
  const protocol=agent && protocolFor(store.config,agent,space)
  const agentInfo=agent?{...info,protocol,capabilities:capabilities(protocol)}:null
  const visible={...payload,origins,skipped,stamp,space,route,agent,agentInfo,blocked,unavailableRoot}
  return {visible,plan,task,job,data}
}
export function preview(store,data) {
  return prepare(store,data).visible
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
    const {job,route,edits:data}=savedDraft(store,input)
    const task=taskOptions(store,data,job,route)
    const prompt=clean(data.prompt,6001)
    check(prompt && prompt.length<=6000,'任务字数应为 1 至 6000')
    check(redact(prompt)===prompt,'任务疑似包含凭据，请移除后再提交')
    if (data.space && (firstProject || data.stamp || data.id)) {
      const current=preview(store,data)
      check(current.stamp===data.stamp,firstProject?'项目资料或工具已变化，请重新预览。':invalid)
    }
    const next=draftRoute(store,data,prompt,task,job)
    if (!job) return submit(store,{space:data.space,agent:data.agent,instance:data.instance,prompt,parent:data.parent,
      environment:data.environment,unselected:!!data.unselected && !data.space,deferTool:task?.deferTool,task,draftOnly:true},next)
    check(job.origin==='manual' && data.revision && !job.event && route,'请重新打开本机草稿。')
    const space=data.space || null,agent=data.agent || null
    const environment=job.environment || data.environment || null
    protectCopy(store,environment)
    if (environment) check(space && agent && executionSpace(store,space,environment,agent).agent===agent,'该环境已绑定其他 Agent')
    check(!agent || store.agents.includes(agent),'请选择可用的 Agent')
    if (data.instance) check(agent==='codex' && ['codex:external','codex:managed'].includes(data.instance) &&
      !environment && (!space || store.requireSpace(space).kind==='local'),'请重新选择本机安装实例。')
    const rec=next || route.followup || route.recommendation
    store.run('UPDATE job_routes SET recommendation=?,prompt_edited=max(prompt_edited,?) WHERE job=?',
      JSON.stringify({...route.recommendation,followup:next || route.followup,instance:data.instance || undefined,task}),
      Number(job.prompt!==prompt),job.id)
    store.run('UPDATE jobs SET space=?,agent=?,prompt=?,reason=?,environment=?,updated=? WHERE id=?',
      space,agent,prompt,routeReason(rec,space,agent),environment,now(),job.id)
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
    check(!current.blocked,'请先检查原 AI 工具的版本、登录或服务状态。')
    check(data.stamp===current.stamp,invalid)
    const job=existing || submit(store,{space:data.space,agent:current.agent,prompt:data.prompt,parent:data.parent,task},current.route)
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
    const space=store.requireSpace(job.space)
    const plan=JSON.parse(job.plan)
    check(plan.personal===space.personal && plan.vault===store.config.vault && plan.policy===space.policy &&
      hash(plan.refs)===hash(space.refs),unavailable)
    const references=JSON.parse(job.inputs)
    check(references.length>0 && references.length<=7,unavailable)
    const {sources,payload}=contextFor(store,space,job.prompt)
    const items=references.map(ref=>{
      const i=sources.findIndex(s=>ref.id===s.id && ref.scope===s.scope && ref.ref===s.ref)
      return check(payload.items[i],unavailable)
    })
    check(inputDigest(job.prompt,items)===plan.input,unavailable)
    authorizedRoot(store,job)
    return {items}
  } catch {return {unavailable}}
}
