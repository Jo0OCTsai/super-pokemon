import { protectCopy, missionCopy, missionAccess } from './mission-ledger.mjs'
import { randomUUID } from 'node:crypto'
import { check, line, now, redact, configAt } from './common.mjs'
import { environmentRow, executionSpace, operation, taskSpace } from './environment-ledger.mjs'
import { uuid } from './targets.mjs'
import { cancel, reserveRunner } from './jobs.mjs'
import { enqueueRecord } from './records.mjs'
import { executionEvents } from './activity.mjs'
import { allowDecision } from './session-permissions.mjs'
import { sessionText } from './session-interaction.mjs'
import { templates, agentSource } from './environment-policy.mjs'
import { sessionScope, hashOf, sessionEligibility, compatibleVersion } from './session-spec.mjs'
import { daemonOnline } from './monitor.mjs'
import { lastBinding, runnerCheck } from './runner-checks.mjs'
import { policyFor } from './harness-policy.mjs'
import { recommendHarness, requireHarness, choiceRecord } from './harness-selection.mjs'
import { toolInstances, instanceReady } from './tool-registry.mjs'
import { sessionRow, sessionTarget, checkScope, activeScope, turnPlan } from './session-ledger.mjs'

function trusted() {
  check(process.env.SUPER_POKEMON_WORKER!=='1','执行进程无权管理会话或审批，请在本机工作台或终端操作')
}
function titleOf(input) {
  const text=line(input,81)
  check(text && text.length<=80 && redact(text)===text,'请输入 1 至 80 字的名称，请勿包含凭据')
  return text
}
function liveRows(store,session) {
  const byId=new Map()
  const filter=session?' AND t.session=?':''
  for (const job of store.many(`SELECT j.id,j.status,j.stop,t.id AS turnId,t.session,t.position,t.run_id AS runId,
    t.stage,t.native_turn AS nativeTurn,r.confirmed FROM jobs j JOIN session_turns t ON t.job=j.id
    LEFT JOIN runner_runs r ON r.job=j.id
    WHERE j.status IN ('running','unverified','queued')`+filter+` ORDER BY (j.status='queued'),t.position`,...(session?[session]:[]))) {
    const current=byId.get(job.session) ?? {job,queued:0}
    if (job.status==='queued') current.queued++
    byId.set(job.session,current)
  }
  return byId
}
function current(store,id) { return liveRows(store,id).get(id)?.job }
function scopeProblem(store,s,cache) {
  const key=s.scope+':'+(s.binding || '')+':'+s.target
  if (cache?.has(key)) return cache.get(key)
  let reason=''
  try { checkScope(store,s) } catch (e) { reason=e.message }
  cache?.set(key,reason)
  return reason
}
function liveConnection(store,target,confirmed) {
  return daemonOnline(store.services().daemon) && (!target.runner || (confirmed && now()-confirmed<15000))
}
const missingBinding='没有已核实的原生会话，保留现场，请新建会话'
function canReopen(store,s) {
  return !!s.native_id || !store.one('SELECT 1 FROM session_turns WHERE session=? AND run_id IS NOT NULL',s.id)
}
function publicSession(store,s,context,access) {
  const {job,queued=0}=(context?.rows ?? liveRows(store,s.id)).get(s.id) ?? {}
  const target=JSON.parse(s.target)
  if (target.tool) delete target.tool.accountRef
  const stamp=now()
  const waiting=job && store.one(`SELECT kind,id FROM session_requests WHERE turn=? AND status='pending' AND expires>?
    ORDER BY created,rowid LIMIT 1`,job.turnId,stamp)
  const stale=job?.status==='running' && job.stage==='running' && !liveConnection(store,target,job.confirmed)
  let status=s.lifecycle==='open'?'idle':s.lifecycle
  if (job) status=job.status==='unverified' || s.offline || stale?'disconnected':job.stop?'interrupting':
    job.status==='queued'?'queued':waiting?waiting.kind==='input'?'waiting_input':'waiting_approval':
    job.stage==='opening' || job.stage==='ready'?s.native_id?'recovering':'creating':'running'
  const problem=scopeProblem(store,s,context?.scopes)
  const reason=problem || (!job && s.lifecycle!=='open' && !canReopen(store,s)?missingBinding:'')
  const caps=s.capabilities && JSON.parse(s.capabilities)
  const connected=job?.status==='running' && job.stage==='running' && !job.stop && !s.offline && !reason
  const mission=access!==missionAccess && missionCopy(store,s.environment)
  const canSend=!mission && s.lifecycle==='open' && !reason && !['disconnected','interrupting'].includes(status)
  return {id:s.id,space:s.space,environment:s.environment,title:s.title,agent:s.agent,mode:s.mode,target,
    ...(mission?{mission:mission.mission,step:mission.step}:{}),
    lifecycle:s.lifecycle,status,queued,jobId:job?.id,runId:job?.runId,turnId:job?.turnId,requestId:waiting?.id,
    createdAt:s.created,updatedAt:s.updated,version:s.version,bound:!!s.native_id,
    simulated:!!s.simulated,offline:!!s.offline,error:s.error,reason,capabilities:caps,
    canSend,canSteer:!!(canSend && connected && caps?.steering),canFollow:!!(canSend && connected && caps?.followUp),
    canInterrupt:!!(job && !job.stop && !s.offline && (job.status!=='unverified' || target.runner)),
    canResume:!job && !reason && (s.lifecycle!=='open' || !!s.native_id)}
}
export function sessionList(store,filter={}) {
  return store.read(()=>{
    const all=store.many('SELECT * FROM managed_sessions ORDER BY updated DESC,rowid DESC')
    if (!all.length) return []
    const context={rows:liveRows(store),scopes:new Map()}
    return all.filter(s=>(!filter.space || filter.space===s.space) && (!filter.agent || filter.agent===s.agent))
      .map(s=>publicSession(store,s,context)).filter(s=>!filter.status || filter.status===s.status)
  })
}
// The workbench refreshes while jobs run. Keep live turns visible regardless
// of age, but don't re-check every archived binding on every frame. The CLI
// keeps its explicit full list. Opening a result can fetch one older summary.
export function sessionWindow(store,{id,before}={}) {
  return store.read(()=>{
    const size=80
    const context={rows:liveRows(store),scopes:new Map()}
    const view=s=>publicSession(store,s,context)
    if (id) return {items:[view(sessionRow(store,id))]}
    const rows=before?store.many(`SELECT * FROM managed_sessions WHERE (updated,rowid) <
      (SELECT updated,rowid FROM managed_sessions WHERE id=?) ORDER BY updated DESC,rowid DESC LIMIT ?`,before,size+1):
      store.many('SELECT * FROM managed_sessions ORDER BY updated DESC,rowid DESC LIMIT ?',size+1)
    const next=rows.length>size?rows[size-1].id:null
    const items=rows.slice(0,size).map(view)
    if (!before && next) {
      const shown=new Set(items.map(i=>i.id))
      for (const id of context.rows.keys()) if (!shown.has(id)) items.push(view(sessionRow(store,id)))
    }
    return {items,next}
  })
}
export function sessionOptions(store,spaceId,space=store.requireSpace(spaceId)) {
  const probe=space.runner && runnerCheck(store,spaceId)?.interaction
  let images=[]
  if (space.transport==='local' && !space.container && !store.demo) {
    // A malformed optional template must not disable existing direct sessions.
    try { images=templates(store.config.environmentTemplates) } catch {}
  }
  return store.agents.map(agent=>{
    if (space.runner && Object.hasOwn(space.environmentAgents ?? {},agent)) {
      const source=agentSource(space,agent)
      const options=sessionEligibility(store.config,source,agent,!!store.demo)
      return {agent,...options,available:false,copyAvailable:options.available,
        reason:options.reason || '此版本仅授权用于独立环境'}
    }
    const eligibility=sessionEligibility(store.config,space,agent,!!store.demo)
    if (!eligibility.available && !Object.hasOwn(store.config.agents,agent) &&
      images.some(t=>compatibleVersion({bin:agent},t.agents[agent])) &&
      sessionEligibility(store.config,{...space,container:'managed',environmentMode:'docker'},agent,!!store.demo).available)
      return {agent,...eligibility,containerAvailable:true}
    if (!eligibility.available || !probe) return {agent,...eligibility}
    if (['sessions','command','version','policy'].includes(probe.status))
      return {agent,available:false,reason:probe.detail,probe}
    return {agent,...eligibility,probe}
  })
}
// The choice sheet and creation transaction bind exactly the same local
// target. No account reference crosses the bridge. Old native sessions never
// consult these new-session recommendations to find a replacement.
function localTarget(store,space,agent,instance,prompt='',commands=false) {
  requireHarness(store,space,agent,instance,prompt,{interactive:true,creatingSession:true,commands})
  const target=sessionTarget(store,space,agent,instance)
  const scope=sessionScope(store.config,space,agent,!!store.demo)
  const stamp=hashOf([space.id,scope,target,policyFor(store,space),prompt,!!commands])
  return {target,scope,stamp}
}
export function sessionChoices(store,spaceId,{prompt='',analysisOnly,commands}={}) {
  trusted()
  const space=taskSpace(store.requireSpace(spaceId),!!analysisOnly)
  const choices=sessionOptions(store,spaceId,space)
  const policy=policyFor(store,space)
  if (!policy) return {choices,preferred:space.agent}
  if (prompt) prompt=sessionText(prompt)
  const advice=recommendHarness(store,space,prompt,{interactive:true,creatingSession:true,commands})?.advice
  for (const c of choices) {
    if (!c.available) continue
    try { c.stamp=localTarget(store,{...space},c.agent,null,prompt,commands).stamp }
    catch (e) {
      c.available=false
      c.copyAvailable=true
      c.reason=e.message
    }
  }
  const tools=toolInstances(store).filter(t=>t.capabilities.version && (t.detected || t.instance===policy.preferred))
  const installations=[]
  for (const tool of tools) {
    const agent=tool.instance
    const row=advice?.unavailable.find(t=>t.key===agent)
    if (row || !instanceReady(tool)) {
      if (advice) installations.push({agent,tool,available:false,reason:row?.reason || '请先检查原工具'})
      continue
    }
    try {
      const {stamp}=localTarget(store,{...space},tool.id,agent,prompt,commands)
      installations.push({agent,tool,available:true,stamp})
    } catch (e) { installations.push({agent,tool,available:false,reason:e.message}) }
  }
  // Raw command profiles are kept separate for independent copies and
  // existing command-only configurations. They are never smart suggestions.
  const preferred=advice?advice.recommended:space.agent
  return {choices:[...installations,...choices],preferred,
    summary:advice?.summary,mode:policy.mode,permission:space.mode,history:policy.history}
}

const requestQuery=`SELECT a.*,t.session,t.job,s.environment,j.status AS job_status,j.stop,s.agent,s.space,s.mode,s.title,s.target,
  s.lifecycle,s.offline,s.simulated,s.scope,s.binding,t.stage,r.confirmed FROM session_requests a JOIN session_turns t ON a.turn=t.id
  JOIN managed_sessions s ON s.id=t.session JOIN jobs j ON j.id=t.job LEFT JOIN runner_runs r ON j.id=r.job`
function requestView(store,row) {
  const {id,turn,job,session,run_id,native_request,agent,space,mode,title,kind,created,expires,decision,decided,delivery}=row
  const status=row.status==='pending' && expires<=now()?'expired':row.status
  const target=JSON.parse(row.target)
  if (target.tool) delete target.tool.accountRef
  const issue=status==='pending' && scopeProblem(store,row)
  const valid=!!(!issue && status==='pending' && row.job_status==='running' && !row.stop && !row.offline &&
    row.lifecycle==='open' && row.stage==='running' && liveConnection(store,target,row.confirmed))
  return {id,turnId:turn,jobId:job,runId:run_id,sessionId:session,nativeRequestId:native_request,
    agent,workspace:space,environment:row.environment,mode,title,target,requestType:kind,simulated:!!row.simulated,issue:issue || '',
    ...JSON.parse(row.detail),createdAt:created,expiresAt:expires,status,valid,decision,decidedAt:decided,deliveryStatus:delivery}
}
export function requestList(store,{history=false,turn}={}) {
  const query=turn?' WHERE a.turn=? ORDER BY a.created':history?
    " WHERE a.status<>'pending' OR a.expires<=? ORDER BY a.created DESC LIMIT 200":
    " WHERE a.status='pending' AND a.expires>? ORDER BY a.created"
  return store.many(requestQuery+query,turn || now()).map(row=>requestView(store,row))
}
export function requestInfo(store,id) {
  return requestView(store,check(uuid(id) && store.one(requestQuery+' WHERE a.id=?',id),'未找到请求'))
}
export function sessionDetail(store,{id,before,limit=12,watch=[]}) {
  return store.read(()=>{
    const s=sessionRow(store,id)
    check(Number.isSafeInteger(limit) && limit>0 && limit<=50 && (before==null || Number.isSafeInteger(before) && before>0),
      '请检查轮次分页参数')
    check(Array.isArray(watch) && watch.length<=33 && watch.every(p=>Number.isSafeInteger(p) && p>0),
      '需刷新的轮次无效')
    // Always include live turns, even after a long sequence of cancellations.
    // Refresh the last displayed live positions once when they leave the tail
    // so an old approval or stop button cannot be left mounted.
    const positions=new Set(store.many(`SELECT position FROM session_turns WHERE session=? AND position<?
      ORDER BY position DESC LIMIT ?`,id,before ?? Number.MAX_SAFE_INTEGER,limit).map(r=>r.position))
    if (before==null) {
      for (const {position} of store.many(`SELECT t.position FROM session_turns t JOIN jobs j ON t.job=j.id
        WHERE t.session=? AND j.status IN ('running','queued','unverified')`,id)) positions.add(position)
      for (const p of watch) positions.add(p)
    }
    const turns=positions.size?store.many(`SELECT t.id,t.position,t.run_id AS runId,t.native_turn AS nativeTurn,t.stage,t.preview,
      t.job AS jobId,t.created AS createdAt,j.status,j.started,j.error,r.finished,r.issue
      FROM session_turns t JOIN jobs j ON t.job=j.id LEFT JOIN execution_records r ON r.kind='job' AND r.ref=j.id
      WHERE t.session=? AND t.position IN (${[...positions].map(()=>'?').join(',')}) ORDER BY t.position`,id,...positions):[]
    for (const t of turns) {
      t.messages=store.many(`SELECT id,role,kind,body,created AS createdAt,delivery FROM session_messages WHERE turn=? ORDER BY id`,t.id)
      t.requests=requestList(store,{turn:t.id})
      t.commands=store.many(`SELECT id,kind,delivery,created,updated FROM session_commands WHERE turn=? ORDER BY created,rowid`,t.id)
      if (t.runId && store.one('SELECT 1 FROM execution_runs WHERE run_id=?',t.runId)) {
        const events=executionEvents(store,{id:t.jobId,runId:t.runId,limit:100})
        t.events=events.events
        t.hasEarlier=events.hasEarlier
      }
    }
    let cursor=turns.at(-1)?.position
    while (cursor>1 && positions.has(cursor-1)) cursor--
    return {...publicSession(store,s),nativeId:s.native_id,turns,hasEarlier:cursor>1,beforePosition:cursor>1?cursor:null}
  })
}
function addCommand(store,s,t,kind,payload,clientKey=null,request=null) {
  const id=payload.id
  const time=now()
  store.run(`INSERT INTO session_commands(id,session,turn,run_id,kind,request,client_key,payload,delivery,created,updated)
    VALUES(?,?,?,?,?,?,?,?,'queued',?,?)`,id,s.id,t.id,t.run_id ?? null,kind,request,clientKey,JSON.stringify(payload),time,time)
  store.run('UPDATE managed_sessions SET updated=? WHERE id=?',time,s.id)
  return id
}
function message(store,t,kind,text,ref) {
  store.run(`INSERT INTO session_messages(turn,role,kind,body,created,ref,delivery)
    VALUES(?,'user',?,?,?,?,'queued')`,t.id,kind,text,now(),ref)
}
function clientId(key) {
  check(typeof key==='string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(key) && key===redact(key),'无效的发送标识')
  return key
}
export function newSession(store,{space:spaceId,agent,title,text,clientKey,environment=null,instance,stamp,analysisOnly,commands,selection},access) {
  trusted()
  return store.tx(()=>{
    protectCopy(store,environment,access)
    if (text) text=sessionText(text)
    const key=clientKey==null ? null : clientId(clientKey)
    const signature=key && hashOf([spaceId,agent || null,title || null,text || null,...(environment?[environment]:[]),...(instance?[instance]:[]),...(analysisOnly || commands?[!!analysisOnly,!!commands]:[])])
    const previous=key && store.one('SELECT * FROM managed_sessions WHERE creation_key=?',key)
    if (previous) {
      check(previous.creation_hash===signature,'创建标识已用于另一会话')
      return {...publicSession(store,previous),duplicate:true}
    }
    if (!store.demo) store.config=configAt(store.home)
    const space=taskSpace(executionSpace(store,spaceId,environment,agent),!!analysisOnly)
    if (commands) check(policyFor(store,space),'请在原执行环境核对命令能力。')
    if (environment) check(!store.one("SELECT 1 FROM jobs WHERE environment=? AND status IN ('queued','running','unverified')",environment) &&
      !store.one('SELECT 1 FROM managed_sessions WHERE environment=?',environment),'该副本仍有任务或绑定的会话，请检查原环境')
    if (environment) {
      const {plan}=environmentRow(store,environment)
      check(plan.grants?.sessions!==false && (!plan.template ||
        !Object.hasOwn(store.config.agents,space.agent) && compatibleVersion({bin:space.agent},plan.template.agents[space.agent])),
      '该环境未获准使用此交互会话或 Agent 版本不兼容')
    }
    const chosen=agent || space.agent
    const prepared=localTarget(store,space,chosen,instance,text || '',commands)
    const {scope}=prepared
    let {target}=prepared
    if (stamp!=null) check(stamp===prepared.stamp,'工具、首条消息、账号配置、目标或权限已改变。请重新核对。')
    const auto=selection==='auto'
    const advice=recommendHarness(store,space,text || '',{interactive:true,creatingSession:true,commands,
      manual:auto?null:instance || chosen+':command'})?.advice
    if (advice) {
      if (auto) check(instance && advice.recommended===instance,'会话建议已改变，请重新核对工具。')
      const decision=choiceRecord(advice,chosen,instance,auto?'auto':'manual')
      if (!instance) decision.summary='本次指定命令配置，由原程序管理账号和服务'
      target=JSON.stringify({...JSON.parse(target),decision})
    }
    const id=randomUUID()
    const time=now()
    const name=titleOf(title || (text?line(text,42):space.label+' · 新会话'))
    store.run(`INSERT INTO managed_sessions(id,space,agent,title,scope,target,mode,lifecycle,created,updated,simulated,creation_key,creation_hash,environment)
      VALUES(?,?,?,?,?,?,?,'open',?,?,?,?,?,?)`,id,spaceId,chosen,name,scope,target,space.mode,time,time,Number(!!store.demo),key,signature,environment)
    if (space.runner) {
      const binding=lastBinding(store,space)
      if (binding) store.run('UPDATE managed_sessions SET binding=? WHERE id=?',binding,id)
    }
    if (text) sendMessage(store,{id,text,clientKey})
    return publicSession(store,sessionRow(store,id))
  })
}
export function sendMessage(store,{id,text,clientKey=randomUUID(),mode='auto',expectedRun},access) {
  trusted()
  const body=sessionText(text)
  clientId(clientKey)
  check(['auto','next','steer','follow_up'].includes(mode),'请选择追加或下一轮')
  return store.tx(()=>{
    const s=sessionRow(store,id)
    protectCopy(store,s.environment,access)
    const prior=store.one('SELECT * FROM session_commands WHERE session=? AND client_key=?',id,clientKey)
    if (prior) {
      const payload=JSON.parse(prior.payload)
      check((payload.text ?? payload.hash)===(prior.kind==='prompt'?hashOf(body):body) &&
        (mode==='auto' || (mode==='next'?'prompt':mode)===prior.kind),'发送标识已用于其他消息或发送方式')
      return {id,turnId:prior.turn,commandId:prior.id,kind:prior.kind,duplicate:true}
    }
    const space=checkScope(store,s,true)
    if (space.runner && !s.binding) {
      const binding=lastBinding(store,space)
      if (binding) {
        store.run('UPDATE managed_sessions SET binding=? WHERE id=?',binding,id)
        s.binding=binding
      }
    }
    const view=publicSession(store,s,null,access)
    check(view.canSend,'会话已关闭、离线或需要核实，请先恢复')
    const cmdId=randomUUID()
    const kind=mode==='auto'?(view.canSteer?'steer':'next'):mode
    if (kind!=='next') {
      check(kind==='steer'?view.canSteer:view.canFollow,'本轮不支持此操作，请排到下一轮')
      check(!expectedRun || expectedRun===view.runId,'原轮次已结束，请确认发送方式')
      const {t}=activeScope(store,store.job(view.jobId),view.runId,false)
      const cmd={id:cmdId,sessionId:id,turnId:t.id,runId:t.run_id,nativeId:s.native_id,nativeTurn:t.native_turn,kind,text:body}
      addCommand(store,s,t,kind,cmd,clientKey)
      message(store,t,kind,body,cmdId)
      return {id,turnId:t.id,jobId:t.job,commandId:cmdId,kind}
    }
    check(view.queued<32,'此会话已有 32 轮排队，请稍后发送')
    const time=now()
    const pos=store.one('SELECT coalesce(max(position),0)+1 AS pos FROM session_turns WHERE session=?',id).pos
    // Keep conversation text out of the general jobs, plugin and vault paths.
    const jobId=store.run(`INSERT INTO jobs(space,agent,prompt,origin,status,reason,created,updated,environment)
      VALUES(?,?,?,'session.turn','queued','用户在交互会话中发送',?,?,?)`,
      s.space,s.agent,'交互会话 · 第 '+pos+' 轮',time,time,s.environment).lastInsertRowid
    const t={id:randomUUID(),job:jobId}
    store.run('INSERT INTO session_turns(id,session,position,job,created) VALUES(?,?,?,?,?)',t.id,id,pos,jobId,time)
    message(store,t,'prompt',body,'prompt')
    addCommand(store,s,t,'prompt',{id:cmdId,hash:hashOf(body)},clientKey)
    const plan=turnPlan(store,store.job(jobId),space)
    store.run('UPDATE jobs SET plan=? WHERE id=?',plan,jobId)
    if (space.runner) reserveRunner(store,jobId)
    enqueueRecord(store,'job',jobId,time)
    return {id,turnId:t.id,jobId,commandId:cmdId,kind:'prompt',queued:!!view.jobId}
  })
}
export function answerRequest(store,{id,decision,answers}) {
  trusted()
  return store.tx(()=>{
    const a=requestInfo(store,id)
    check(a.valid,a.issue || '请求已处理、已失效或当前离线，请刷新核实')
    const {s,t}=activeScope(store,store.job(a.jobId),a.runId)
    const detail=JSON.parse(store.one('SELECT detail FROM session_requests WHERE id=?',id).detail)
    check(t.stage==='running' && a.turnId===t.id && allowDecision({...a.target,mode:a.mode},detail,decision,answers),
      '无效的答复或超过当前工作区授权范围')
    const stamp=now()
    check(store.run(`UPDATE session_requests SET status='decided',decision=?,decided=?,delivery='queued'
      WHERE id=? AND status='pending' AND expires>?`,decision,stamp,id,stamp).changes,'请求已失效')
    const cmd={id:randomUUID(),sessionId:s.id,turnId:t.id,runId:t.run_id,nativeId:s.native_id,nativeTurn:t.native_turn,
      kind:'decision',requestId:id,scope:hashOf(detail),decision,...(decision==='answer'?{answers}:{})}
    addCommand(store,s,t,'decision',cmd,null,id)
    if (decision==='answer') message(store,t,'answer',answers.join('\n'),cmd.id)
    store.run("UPDATE events SET seen=1 WHERE source='session' AND key=?",'request:'+id)
    return requestInfo(store,id)
  })
}
export function changeSession(store,{id,action,title,expectedRun,expectedTurn}) {
  trusted()
  return store.tx(()=>{
    const s=sessionRow(store,id)
    const job=current(store,id)
    if (action==='interrupt') {
      check(job && (!expectedTurn || job.turnId===expectedTurn) && (!expectedRun || job.runId===expectedRun),
        '本轮已结束，请核对当前轮次')
      cancel(store,job.id)
    } else if (action==='rename') {
      store.run('UPDATE managed_sessions SET title=?,updated=? WHERE id=?',titleOf(title),now(),id)
    } else if (action==='resume') {
      check(!job,'执行未结束，重连只查询原任务，不能重发')
      checkScope(store,s,true)
      check(canReopen(store,s),missingBinding)
      store.run("UPDATE managed_sessions SET lifecycle='open',error='',updated=? WHERE id=?",now(),id)
    } else if (action==='close' || action==='archive') {
      check(!job,'请先停止或等待所有轮次完成，关闭不会删除原生历史')
      store.run('UPDATE managed_sessions SET lifecycle=?,updated=? WHERE id=?',action==='close'?'closed':'archived',now(),id)
    } else if (action==='clear') {
      protectCopy(store,s.environment)
      check(!job && s.lifecycle==='archived','仅可清理已归档的本地会话记录')
      if (s.environment) operation(store,s.environment,'session_clear',s.id,'done','已归档并清理本机会话记录')
      // Keep execution summaries in the monitor. The cleared conversation
      // must not reappear in progress as one unrelated job per former turn.
      store.run('DELETE FROM progress_choices WHERE item=?','session:'+id)
      store.run('DELETE FROM progress_edits WHERE job IN (SELECT job FROM session_turns WHERE session=?)',id)
      store.run('DELETE FROM managed_sessions WHERE id=?',id)
      return {id,cleared:true}
    } else if (['disconnect','reconnect'].includes(action)) {
      check(store.demo && s.simulated && job?.status==='running','仅演示中的活动会话可模拟断线')
      store.run('UPDATE managed_sessions SET offline=?,updated=? WHERE id=?',Number(action==='disconnect'),now(),id)
    } else throw new Error('未知会话操作')
    return publicSession(store,sessionRow(store,id))
  })
}
