import { proposalInfo } from './mission-proposals.mjs'
import { missionApi, missionBoard } from './mission-view.mjs'
import { sessionList, sessionOptions, sessionDetail, newSession, sendMessage, changeSession,
  requestList, requestInfo, answerRequest } from './sessions.mjs'
import { environmentBoard, environmentHistory, environmentList, environmentTemplates, capabilitiesFor, environmentAction, artifactAction,
  artifactList, orphans, previewEnvironment, createEnvironment } from './environments.mjs'
import { executionSpace } from './environment-ledger.mjs'
import { jobTurn } from './session-ledger.mjs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { now, line, check, clean, redact, configAt } from './common.mjs'
import { approvedDestination, location } from './targets.mjs'
import { saveSpace, suggest, inspectLocal } from './spaces.mjs'
import { initialRoute, routeRecord } from './router.mjs'
import { semanticRouter } from './semantic.mjs'
import { bubbleGenerator, bubbleOptions, bubbleSettings, bubbleTones, petBubbles, previewBubbles } from './bubbles.mjs'
import { executionDetail, executionMonitor } from './monitor.mjs'
import { attempts, currentActivity, executionEvents } from './activity.mjs'
import { probeSpace, runnerCheck, runnerStatus } from './runner-sync.mjs'
import { submit, approve, retry, feedback, cancel, verify, dispatchRecord, planOf, jobView } from './jobs.mjs'
import { contextFor, proposeNote, reviewNote, recentNotes, recall, vault, syncVault, workspaceIndex, auditMemory, readNote } from './memory.mjs'
import { availability, capabilities, protocolFor } from './harness.mjs'
import { addProject, inspectProject, onboarding, toolChoices } from './onboarding.mjs'
import { discoveryApi, projectRecommend, projectUpdate } from './discovery.mjs'
import { toolInstance } from './tool-registry.mjs'
import { toolsFor } from './tools.mjs'
import { requestPlan, getPlan, cancelPlan } from './plans.mjs'
import { loginStatus, setLogin } from './login.mjs'
import { skins, addSkin, setFeishu, setSemanticRouting, switchVault, getSkin, currentSkin } from './settings.mjs'

const jobFields = 'id,space,environment,agent,substr(prompt,1,160) AS prompt,origin,status,reason,created,updated,started,stop,feedback,parent'
export function snapshot(store) {
  return store.read(() => boardState(store))
}
function boardState(store) {
  const spaces = store.spaces()
  for (const s of spaces) if (s.runner) s.runnerCheck = runnerCheck(store,s.id)
  const jobs = store.many('SELECT ' + jobFields + " FROM jobs WHERE origin NOT IN ('session.turn','mission.step') ORDER BY (status IN ('queued','running','proposed','unverified')) DESC,id DESC LIMIT 200")
  const notes = recentNotes(store)
  const events = store.many('SELECT id,source,kind,title,substr(body,1,600) AS body,space,job,created,seen FROM events ORDER BY id DESC LIMIT 100')
  const sessions = store.many("SELECT * FROM sessions WHERE phase<>'idle' AND touched>? ORDER BY touched DESC", now() - 3600_000)
  const managedSessions=sessionList(store)
  const {environments,environmentHistory}=environmentBoard(store)
  const missions=missionBoard(store)
  const requests=requestList(store)
  const unread = store.one('SELECT count(*) AS count FROM events WHERE seen=0').count
  const plans = store.many("SELECT p.id,p.goal,p.planner,p.status,p.updated,p.error,count(i.job) AS total," +
    "sum(CASE WHEN j.feedback='useful' THEN 1 ELSE 0 END) AS accepted FROM plans p LEFT JOIN plan_items i ON i.plan=p.id " +
    "LEFT JOIN jobs j ON j.id=i.job WHERE NOT EXISTS(SELECT 1 FROM mission_plans WHERE plan=p.id) GROUP BY p.id ORDER BY p.id DESC LIMIT 50")
  const counts = Object.fromEntries(store.many('SELECT status,count(*) AS n FROM jobs GROUP BY status').map(r => [r.status, r.n]))
  counts.pending = store.one("SELECT count(*) AS n FROM notes WHERE status='pending'").n
  counts.saved = store.one("SELECT count(*) AS n FROM notes WHERE status='saved'").n
  counts.useful = store.one("SELECT count(*) AS n FROM jobs WHERE feedback='useful'").n
  counts.hits = store.one('SELECT coalesce(sum(hits),0) AS n FROM notes').n
  const paused = store.get('paused', false)
  const monitor = executionMonitor(store)
  counts.requests=requests.filter(a=>a.valid).length
  counts.review=environments.reduce((n,e)=>n+(e.mission?0:e.pending),0)
  counts.environmentIssues=environments.filter(e=>['unknown','failed','collection_failed','cleanup_failed'].includes(e.phase)).length
  counts.questions=requests.filter(a=>a.valid && a.requestType==='input').length
  counts.tools = monitor.running.reduce((n,row)=>n+(row.activity?.activeCount||0),0)
  counts.issues = monitor.running.filter(row=>['failed','warning'].includes(row.activity?.latest?.status)).length
  const hint=store.get('directoryHint')
  const directoryHint=hint?.until>now() && !spaces.some(s=>s.kind==='local'&&s.root===hint.path) ? hint:null
  const agents=availability(store)
  const quiet = store.get('quiet', 0)
  const hidden = store.get('hidden', false)
  const smartBubbles = bubbleSettings(store)
  counts.missions=missions.pending.length+missions.requests.length
  const waiting = counts.missions || counts.requests || counts.unverified || sessions.some(s => s.phase !== 'busy')
  const activity = monitor.running.length || sessions.length
  const mood = quiet > now() ? 'sleep' : waiting ? 'waiting' : activity ? 'busy' :
    counts.proposed ? 'waiting' : events.find(e => !e.seen)?.kind === 'error' ? 'error' : 'idle'
  return {
    spaces, jobs, plans, missions, notes, events, sessions, managedSessions, environments, environmentHistory, unread, counts, paused, quiet, mood, monitor, demo: store.demo === true,
    directoryHint, onboarding:onboarding(store,agents,spaces.length||jobs.length||plans.length||notes.length||events.length,directoryHint),
    practiceTips:store.get('practiceTips',true),
    toolTips:store.get('toolTips',true),
    agents, services: store.services(), skins: skins(store), skin: currentSkin(store),
    hidden, compact: store.get('compact', false), reduced: store.get('reduced', false),
    smartBubbles, bubbleTones:Object.entries(bubbleTones),
    bubble:petBubbles(smartBubbles, { events, counts, sessions, monitor, paused, quiet, hidden }),
    login: loginStatus(store),
    position: store.get('position'), open: store.get('openRequested', 0), nickname: store.get('nickname', '') || currentSkin(store),
    vault: join(store.config.vault || join(store.home, 'vault'), 'SuperPokemon'),
    vaultCustom: !!store.config.vault, home: store.home, feishu: store.config.feishu, parallel: store.config.parallel,
    semanticRouting:store.config.semanticRouting, configPath: join(store.home, 'config.json'), now: now(),
  }
}

function draftRoute(store, data, prompt) {
  if (data.routeToken) {
    check(!data.direct, '指定工作区时不能请求语义推荐')
    return semanticRouter(store).resolve(data.routeToken, { prompt, id:data.id })
  }
  if (data.id) return null
  return data.direct === true && data.space
    ? initialRoute(store,{space:data.space,agent:data.agent,prompt})
    : suggest(store,prompt)
}
function commitDraft(store, data, write) {
  // A stale preview can be refreshed and retried. Only a committed write
  // consumes the recommendation, so replay cannot create a second job.
  const job = store.tx(write)
  if (data.routeToken) semanticRouter(store).discard(data.routeToken)
  return jobView(job)
}
function preview(store,data,firstProject=false) {
  const job=data.id && store.job(data.id)
  const space=executionSpace(store,data.space,data.environment || job?.environment,data.agent || job?.agent)
  const prompt=clean(data.prompt ?? job?.prompt,6001)
  check(prompt.length<=6000 && redact(prompt)===prompt,'请检查任务长度和敏感信息')
  const deferred=!data.agent && (firstProject ||
    job?.space && !job.agent && routeRecord(store,job)?.recommendation.kind==='direct')
  if (deferred) check(space.kind==='local' && !space.environment,'请先为这份草稿选择 AI 工具')
  const route=firstProject && deferred ? {kind:'direct',space:space.id,agent:null,reason:'已选择项目，AI 工具待选择'}
    : draftRoute(store,data,prompt)
  const prior=job && (!job.space || job.space===space.id) && job.agent
  const agent=deferred ? null : data.agent || (space.environment?space.agent:prior || (route?.space===space.id && route.agent) || space.agent)
  check(deferred || store.agents.includes(agent),'请选择可用的 Agent')
  const payload=contextFor(store,space,prompt).payload
  const instance=Object.hasOwn(data,'instance')?data.instance:job && routeRecord(store,job)?.instance
  const plan=planOf(store,space,agent,prompt,payload.items,true,instance)
  const stamp=createHash('sha256').update(JSON.stringify([plan,data.id||null,route])).digest('hex')
  if (deferred) return {...payload,stamp,space,route,agent,agentInfo:null}
  const protocol=protocolFor(store.config,agent,space)
  const info=instance?toolInstance(store,instance):availability(store)[agent]
  return {...payload,stamp,space,route,agent,agentInfo:{...info,protocol,capabilities:capabilities(protocol)}}
}

function projectPreview(store,data) {
  const input = {space:data.space,agent:data.agent || null,instance:data.instance,prompt:data.prompt,direct:true}
  check(!store.demo && store.requireSpace(input.space).kind==='local','请选择自己的本地项目。')
  return preview(store,input,true)
}

// All local clients use these operations. There is no shell or arbitrary file-read RPC.
export function perform(store, action, data = {},openLogin) {
  const id = data.id
  if (/^discovery/.test(action)) return discoveryApi(store,action,data)
  if (/^(mission|handoff)/.test(action)) return missionApi(store,action,data)
  switch (action) {
    case 'onboarding':
      check(['skipped','completed'].includes(data.status),'无效的引导状态')
      return store.set('onboarding',data.status)
    case 'practiceTips':
    case 'toolTips':
      check(typeof data.on==='boolean','请选择是否开启提醒')
      return store.set(action,data.on)
    case 'localTools': return toolChoices(availability(store))
    case 'toolStatus': return toolsFor(store).status()
    case 'toolStart': return toolsFor(store).start(data,openLogin)
    case 'toolCancel': return toolsFor(store).cancel(data.id)
    case 'inspectProject': return inspectProject(store,data.path)
    case 'addProject': return addProject(store,data)
    case 'projectRecommend': return store.read(()=>projectRecommend(store,data))
    case 'projectUpdate': return store.tx(()=>projectUpdate(store,data))
    case 'projectPreview': return store.read(()=>projectPreview(store,data))
    case 'projectDraft': return store.tx(()=>{
      const current = projectPreview(store,data)
      check(current.stamp===data.stamp,'项目资料或工具已变化，请重新预览。')
      return jobView(submit(store,{space:current.space.id,agent:current.agent,instance:data.instance,prompt:data.prompt},current.route))
    })
    case 'inspect': return inspectLocal(data.path)
    case 'dismissHint': return store.set('directoryHint',null)
    case 'space': {
      const item=saveSpace(store, data.space, data.edit === true)
      if (item.kind==='local' && item.root===store.get('directoryHint')?.path) store.set('directoryHint',null)
      return item
    }
    case 'suggest': {
      const prompt = clean(data.prompt,6000)
      return data.withScope ? semanticRouter(store).preview({prompt,id}) : suggest(store,prompt)
    }
    case 'semanticSuggest': return semanticRouter(store).suggest({
      prompt:data.prompt, id, space:data.space, agent:data.agent, request:data.request, expected:data.expected,
      scopeStamp:data.scopeStamp,
    })
    case 'cancelSemantic': return semanticRouter(store).cancel(data.request,data.routeToken)
    case 'semanticRouting': {
      const options = setSemanticRouting(store, data)
      semanticRouter(store).invalidate()
      return options
    }
    case 'environmentDemo': {
      check(store.demo && process.env.SUPER_POKEMON_WORKER!=='1','仅可在本机临时演示库启动示例')
      return import('./environment-demo.mjs').then(m=>m.demoScenario(store))
    }
    case 'environmentTemplates': return environmentTemplates(store)
    case 'environmentCapabilities': return capabilitiesFor(store,data)
    case 'environmentPreview': return previewEnvironment(store,data)
    case 'environmentCreate': return createEnvironment(store,data)
    case 'environments': return environmentList(store)
    case 'environmentHistory': return environmentHistory(store,data.before)
    case 'environmentOrphans': return orphans(store)
    case 'environmentDetail': case 'environmentInspect': case 'environmentRetain': case 'environmentRecover':
    case 'environmentCollect': case 'environmentStop': case 'environmentCleanup': case 'environmentFault':
      return environmentAction(store,action,data)
    case 'artifacts': return artifactList(store,data.environment)
    case 'artifactSummary': case 'artifactShow': case 'artifactDiff': case 'artifactExport': case 'artifactAccept':
      return artifactAction(store,action,data)
    case 'sessions': return sessionList(store,data)
    case 'sessionOptions': return sessionOptions(store,data.space)
    case 'session': return sessionDetail(store,data)
    case 'newSession': return newSession(store,data)
    case 'sendMessage': return sendMessage(store,data)
    case 'changeSession': return changeSession(store,data)
    case 'approvals': return requestList(store,{history:data.history===true})
    case 'approval': return requestInfo(store,id)
    case 'respond': return answerRequest(store,data)
    case 'monitor': return executionMonitor(store)
    case 'runnerProbe': return probeSpace(store,data.space)
    case 'executionEvents': return executionEvents(store,data)
    case 'plan': return store.read(()=>{
      const plan=getPlan(store,id)
      return {...plan,execution:executionDetail(store,'plan',plan)}
    })
    case 'requestPlan': return requestPlan(store,data)
    case 'cancelPlan': return cancelPlan(store,id)
    case 'propose': return commitDraft(store,data,()=>submit(store, { space: data.space, agent: data.agent, instance:data.instance,prompt: data.prompt, environment:data.environment },
      draftRoute(store,{...data,id:null},clean(data.prompt,6000))))
    case 'dispatch': {
      return commitDraft(store,data,()=>{
        if (!store.demo) store.config=configAt(store.home)
        const current=preview(store,data)
        check(current.agent,'请先为这份草稿选择 AI 工具')
        check(data.stamp===current.stamp,'工作区、资料或程序配置有变化。请核对更新后的预览再确认。')
        const job=id?store.job(id):submit(store,{space:data.space,agent:current.agent,prompt:data.prompt},current.route)
        return approve(store,job.id,{...data,agent:current.agent},id ? current.route : null,current.items)
      })
    }
    case 'cancel': return jobView(cancel(store, id))
    case 'verify': return jobView(verify(store, id, data))
    case 'retry': return jobView(retry(store, id, data.correction))
    case 'feedback': return jobView(feedback(store, id, data.value))
    case 'job': return store.read(()=>{
      const item=store.one("SELECT i.plan,i.position,i.after_job AS afterJob,p.goal,j.feedback AS priorFeedback " +
        "FROM plan_items i JOIN plans p ON p.id=i.plan LEFT JOIN jobs j ON j.id=i.after_job WHERE i.job=?",id)
      const {plan, ...job}=store.job(id)
      const destination = job.status === 'proposed' && job.space ? location(store.requireSpace(job.space)) : approvedDestination(plan)
      const dispatch = dispatchRecord(store,id)
      if (destination && dispatch?.containerId) destination.containerId = dispatch.containerId
      const runner = runnerStatus(store,id,{...job,plan})
      const sessionId=jobTurn(store,id)?.session
      const step=job.environment && store.one('SELECT mission,step FROM step_attempts WHERE job=?',id)
      return {...job,item,destination,dispatch,runner,...step,...(sessionId?{sessionId}:{}),route:routeRecord(store,job),execution:executionDetail(store,'job',job),
        activity:currentActivity(store,id),attempts:attempts(store,id)}
    })
    case 'context': return store.read(()=>preview(store,data))
    case 'recall': return recall(store, data.scope, clean(data.query), { workspaceOnly: true })
    case 'atlas': return workspaceIndex(store,clean(data.query))
    case 'audit': return auditMemory(store,data.scope)
    case 'login': return setLogin(store,!!data.on)
    case 'getNote': {
      const n=check(store.one("SELECT * FROM notes WHERE id=? AND status IN ('pending','saved')",id),'笔记已移除或归档')
      return readNote(store,n)
    }
    case 'note': {
      const job = data.job ? store.job(data.job) : null
      const note = proposeNote(store, { scope: data.scope, kind: data.kind, body: data.body,
        job: job?.id ?? null, origin: job?.agent || 'manual' })
      if (note.status === 'pending' && data.save === true) return reviewNote(store, note.id, 'save')
      return note
    }
    case 'review': return reviewNote(store, id, data.decision, data)
    case 'event': {
      const e=check(store.one('SELECT * FROM events WHERE id=?', id), '未找到消息')
      return e.kind==='goal'?{...e,proposal:proposalInfo(store,id)}:e
    }
    case 'convert': {
      const event = check(store.one('SELECT * FROM events WHERE id=?', id), '未找到消息')
      check(event.kind === 'message' && event.body, '请选择可转换的消息')
      return jobView(submit(store, { prompt: event.body, origin: event.source, event: id }))
    }
    case 'seen':
      if (id === 'all') store.run('UPDATE events SET seen=1 WHERE seen=0')
      else store.run('UPDATE events SET seen=1 WHERE id=?', id)
      return
    case 'quiet':
      store.set('quiet', data.on ? now() + 60 * 60 * 1000 : 0)
      return
    case 'previewBubbles': return previewBubbles(data)
    case 'generateBubbles': return bubbleGenerator(store).generate(data)
    case 'cancelBubbles': return bubbleGenerator(store).cancel(data.request)
    case 'smartBubbles': {
      const options = bubbleOptions(data)
      store.set('smartBubbles',options)
      return options
    }
    case 'paused': case 'hidden': case 'compact': case 'reduced':
      store.set(action, !!data.on)
      return
    case 'position':
      if (Number.isFinite(data.x) && Number.isFinite(data.y)) store.set('position', { x: data.x, y: data.y })
      return
    case 'touch':
      // Older desktop clients still send this action.
      return
    case 'nickname':
      store.set('nickname', line(data.name, 12))
      return
    case 'skin':
      getSkin(store, data.name)
      store.set('skin', data.name)
      return
    case 'importSkin': return addSkin(store, data.path)
    case 'switchVault':
      check(!store.demo, '演示模式不写入其他资料库')
      return switchVault(store, data.path)
    case 'sync':
      for (const s of store.spaces()) store.markDirty(s.id)
      syncVault(store)
      return vault(store)
    case 'feishu':
      check(!store.demo, '演示模式不会连接飞书')
      return setFeishu(store, data)
    case 'open':
      store.set('openRequested', now())
      return
    default: throw new Error('未知操作 ' + line(redact(action)))
  }
}
