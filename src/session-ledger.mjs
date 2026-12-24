import { check, now, configAt } from './common.mjs'
import { executionSpace, bindingOf, taskSpace } from './environment-ledger.mjs'
import { destination, uuid, cliVersion } from './targets.mjs'
import { sessionVersion, sessionSpec, sessionScope, sessionCapabilities, nativeId, hashOf } from './session-spec.mjs'
import { cleanAnswer } from './protocol.mjs'
import { allowDecision, questionDetail } from './session-permissions.mjs'
import { sessionText, sessionAnswer, interactionLimit } from './session-interaction.mjs'
import { object } from './session-wire.mjs'
import { currentRun } from './activity.mjs'
import { lastBinding } from './runner-checks.mjs'
import { toolBinding, toolInstance, commandConfiguration } from './tool-registry.mjs'
import { rootIdentity } from './evidence.mjs'
import { enforcePolicy } from './harness-policy.mjs'

// These operations all run under the caller's SQLite transaction. They are
// shared by the local supervisor and the verified Runner page importer.
export const managed = job => job?.origin==='session.turn'
export const sessionRow = (store,id) => check(typeof id==='string' &&
  store.one('SELECT * FROM managed_sessions WHERE id=?',id),'找不到工作台管理的会话')
export const jobTurn = (store,job) => store.one('SELECT * FROM session_turns WHERE job=?',job)
export function sessionTarget(store,space,agent,instance,bindDirectory=true,decision) {
  enforcePolicy(store,space,agent,instance)
  const tool=toolBinding(store,space,agent,instance,bindDirectory)
  if (tool) {
    space.tool=tool
    space.toolPath=toolInstance(store,instance).path
  }
  const directory=bindDirectory && !store.demo && !space.environment && space.kind==='local'?
    check(rootIdentity(space.root),'原目录无法核实，请检查项目路径。'):undefined
  const configuration=directory && !tool?commandConfiguration(store,space,agent):undefined
  return JSON.stringify({...destination(space),tool,directory,configuration,projectMode:space.projectMode,decision})
}
export function checkScope(store,s,refresh=false) {
  if (refresh && !store.demo) store.config=configAt(store.home)
  check(store.config.parallel!=null,'配置无效，请先检查 config.json。仍可查看或停止会话')
  let space=executionSpace(store,s.space,s.environment,s.agent)
  let valid=false
  try {
    const target=JSON.parse(s.target)
    if (target.projectMode) space=taskSpace(space,true)
    const known=space.runner && lastBinding(store,space)
    valid=(!known || !s.binding || known===s.binding) && s.simulated===Number(!!store.demo) && s.mode===space.mode &&
      s.target===sessionTarget(store,space,s.agent,target.tool?.instance,!!target.directory,target.decision) &&
      s.scope===sessionScope(store.config,space,s.agent,!!store.demo)
  } catch { /* stopped or moved workspace */ }
  check(valid,'会话的执行目标、Agent 或权限已改变，请核对原环境。不会换目标或重发消息')
  return space
}
export function turnInput(store,job) {
  const row=store.one(`SELECT m.body FROM session_messages m JOIN session_turns t ON t.id=m.turn
    WHERE t.job=? AND m.ref='prompt'`,job.id)
  return sessionText(row?.body)
}
export function turnPlan(store,job,space) {
  const t=check(jobTurn(store,job.id),'会话轮次已清理')
  const s=sessionRow(store,t.session)
  checkScope(store,s)
  check(s.lifecycle==='open' && s.space===job.space && s.agent===job.agent && s.space===space.id && s.environment===job.environment,
    '会话已关闭或授权改变')
  // A first queued message can predate a successful probe. New evidence
  // must never silently rebind a target the user had already checked.
  const targetBinding=space.runner && (!job.plan || JSON.parse(job.plan).targetBinding) ?
    s.binding || lastBinding(store,space) : undefined
  return JSON.stringify({version:6,space:s.space,...destination(space),...bindingOf(space),mode:s.mode,agent:s.agent,
    session:s.id,turn:t.id,position:t.position,scope:s.scope,tool:JSON.parse(s.target).tool,targetBinding,input:hashOf(turnInput(store,job)),
    timeoutSeconds:store.config.timeoutSeconds})
}
export function runnerSession(store,job,space) {
  if (!managed(job)) return
  const t=jobTurn(store,job.id)
  const s=sessionRow(store,t.session)
  return {version:sessionVersion,sessionId:s.id,turnId:t.id,position:t.position,nativeId:s.native_id,priorRun:s.last_run,
    binding:s.native_id?s.binding:null,adapter:hashOf(sessionSpec(store.config,space,job.agent))}
}
export function activeScope(store,job,runId,refresh=true) {
  const current=store.job(job.id)
  const t=jobTurn(store,job.id)
  check(t?.run_id===runId && currentRun(store,job.id)===runId && current.status==='running' && !current.stop,
    '会话已停止或连接中断，请先核实状态')
  const s=sessionRow(store,t.session)
  const space=checkScope(store,s,refresh)
  check(!s.offline && current.plan===job.plan && turnPlan(store,current,space)===job.plan,'会话状态或授权已变化')
  return {s,t,space}
}
export function setTurnRun(store,job,runId) {
  if (!managed(job)) return
  check(store.run(`UPDATE session_turns SET run_id=?,stage='opening' WHERE job=? AND (run_id IS NULL OR run_id=?)`,
    runId,job.id,runId).changes,'会话执行标识不符')
  store.run("UPDATE session_commands SET run_id=? WHERE turn=? AND kind='prompt'",runId,jobTurn(store,job.id).id)
}

export function updateDelivery(store,cmd,status) {
  store.run('UPDATE session_commands SET delivery=?,updated=? WHERE id=?',status,now(),cmd.id)
  if (cmd.request) store.run("UPDATE session_requests SET delivery=? WHERE id=? AND delivery<>'resolved'",status,cmd.request)
  store.run('UPDATE session_messages SET delivery=? WHERE turn=? AND ref=?',status,cmd.turn,
    cmd.kind==='prompt'?'prompt':cmd.id)
}
export function withdrawTurn(store,t,reason,includingSent=false) {
  if (!t) return
  const commands=store.many(`SELECT * FROM session_commands WHERE turn=? AND kind<>'prompt'
    AND delivery IN ('queued','sending','received')`,t.id)
  for (const cmd of commands) {
    if (cmd.delivery==='queued') updateDelivery(store,cmd,'withdrawn')
    else if (includingSent) updateDelivery(store,cmd,'unknown')
  }
  store.run(`UPDATE session_requests SET status=?,delivery='withdrawn'
    WHERE turn=? AND status='pending'`,reason,t.id)
  store.run("UPDATE events SET seen=1 WHERE job=? AND source='session' AND kind='attention'",t.job)
}
export function finishTurn(store,job,status,answer,error) {
  if (!managed(job)) return
  const t=jobTurn(store,job.id)
  if (!t) return
  const time=now()
  if (status==='unverified') {
    // The remote owner alone can declare a still-live request withdrawn.
    if (!store.one('SELECT 1 FROM runner_runs WHERE job=?',job.id)) withdrawTurn(store,t,'revoked',true)
    return
  }
  withdrawTurn(store,t,status==='cancelled'?'cancelled':'revoked',true)
  const prompt=store.one("SELECT * FROM session_commands WHERE turn=? AND kind='prompt'",t.id)
  if (prompt?.delivery==='queued') updateDelivery(store,prompt,
    store.one('SELECT dispatched FROM job_dispatch WHERE job=?',job.id)?.dispatched?'unknown':'withdrawn')
  store.run("UPDATE session_turns SET stage='ended',preview=NULL WHERE id=?",t.id)
  if (status==='succeeded') {
    const text=check(sessionAnswer(answer),'会话缺少可见回答')
    store.run(`INSERT OR IGNORE INTO session_messages(turn,role,kind,body,created,ref,delivery)
      VALUES(?,'assistant','answer',?,?,'final','accepted')`,t.id,text,time)
  }
  const s=sessionRow(store,t.session)
  const failed=status==='failed' || status==='interrupted' || (status==='cancelled' && !s.native_id && job.started)
  if (failed && s.lifecycle==='open') {
    store.run("UPDATE managed_sessions SET lifecycle='failed',error=?,updated=? WHERE id=?",
      error || '本轮中断，请核实历史和现场后继续。',time,s.id)
  } else store.run('UPDATE managed_sessions SET updated=? WHERE id=?',time,s.id)
}
export function notifyRequest(store,t,req) {
  store.emit({source:'session',key:'request:'+req.id,kind:'attention',job:t.job,
    title:req.detail.type==='input'?'会话等待补充信息':'会话等待操作审批',body:'请打开交互会话核对详情。'})
}
const stamp = n => Number.isSafeInteger(n) && n>0 && n<8640000000000000
const safeString = (str,n) => typeof str==='string' && str.length<=n && cleanAnswer(str)===str
function validateDetail(d) {
  check(object(d) && Array.isArray(d.options) && d.options.includes('deny') && safeString(d.summary,80) &&
    safeString(d.scope,160) && safeString(d.operation,1800),'请求摘要无效')
  if (d.type==='input') {
    check(Array.isArray(d.questions) && hashOf(d)===hashOf(questionDetail(d.questions.map(q=>({...q,isOther:q.free})))),
      '用户输入请求格式错误')
  } else {
    check(['command','file','read','network','directory','tool','permissions'].includes(d.type) &&
      Object.keys(d).every(k=>['type','summary','operation','scope','files','options','onDeny'].includes(k)) &&
      (d.onDeny===undefined || d.onDeny==='interrupt') &&
      d.options.every(key=>key==='deny' || key==='allow') && Array.isArray(d.files) &&
      d.files.length<=12 && d.files.every(p=>safeString(p,120)),'审批请求格式错误')
  }
}
function projectRequest(store,t,req,canAct) {
  const {id,nativeRequestId,detail,createdAt,expiresAt,status,decision,decidedAt,delivery}=req
  validateDetail(detail)
  check(uuid(id) && safeString(nativeRequestId,192) && stamp(createdAt) && stamp(expiresAt) &&
    expiresAt>=createdAt && expiresAt<=createdAt+300000 && (status==='decided' ?
      detail.options.includes(decision) && stamp(decidedAt) && decidedAt>=createdAt && decidedAt<expiresAt &&
        ['unknown','written','resolved'].includes(delivery) :
      decision===null && decidedAt===null && (status==='pending' ? delivery==='pending' :
        ['revoked','cancelled','expired'].includes(status) && delivery==='withdrawn')),
    '会话请求状态无效')
  const old=store.one('SELECT * FROM session_requests WHERE id=?',id)
  const body=JSON.stringify(detail)
  const valid=canAct && status==='pending' && expiresAt>now()
  const next=status==='pending' && !valid ? (expiresAt<=now()?'expired':'revoked') : status
  if (!old) {
    store.run(`INSERT INTO session_requests(id,turn,run_id,native_request,kind,detail,created,expires,status,decision,decided,delivery)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,id,t.id,t.run_id,nativeRequestId,detail.type,body,createdAt,expiresAt,next,
      decision,decidedAt,valid?delivery:decision?delivery:'withdrawn')
    if (valid) notifyRequest(store,t,req)
    return
  }
  check(old.turn===t.id && old.run_id===t.run_id && old.native_request===nativeRequestId &&
    old.detail===body && old.created===createdAt && old.expires===expiresAt &&
    (!decision || !old.decision || decision===old.decision),'同一审批的来源或范围已变化')
  if (old.status==='pending' && next!=='pending') {
    store.run('UPDATE session_requests SET status=?,decision=?,decided=?,delivery=? WHERE id=?',
      next,decision,decidedAt,decision?delivery:'withdrawn',id)
  } else if (old.status==='decided' && old.delivery!=='resolved' && decision && ['written','resolved'].includes(delivery)) {
    store.run('UPDATE session_requests SET delivery=? WHERE id=?',delivery,id)
  } else if (old.status==='decided' && ['revoked','expired','cancelled'].includes(next) &&
      ['queued','sending','received'].includes(old.delivery)) {
    store.run("UPDATE session_requests SET delivery='withdrawn' WHERE id=?",id)
  }
  if (!valid) store.run("UPDATE events SET seen=1 WHERE source='session' AND key=?",'request:'+id)
}

// Revisions may skip intermediate snapshots when the controller is offline.
// The already observed prefix must still exist, even after a backup restore.
// Keep only lengths, a digest and the native request transitions, separately
// from any decisions made locally but not yet seen by the supervisor.
function progressOf(t,state) {
  const {messages,receipts,requests}=state
  check(Array.isArray(messages) && messages.length<=32 && Array.isArray(requests) && requests.length<=32 &&
    Array.isArray(receipts) && receipts.length<=128 && new Set(receipts.map(c=>c.id)).size===receipts.length &&
    new Set(requests.map(a=>a.id)).size===requests.length && (!messages.length && !requests.length && !receipts.length ||
      state.nativeTurn) && (state.stage==='running' || !requests.some(a=>a.status==='pending')),'交互数量或状态异常')
  const signature=(m,r,n)=>hashOf([messages.slice(0,m),receipts.slice(0,r),requests.slice(0,n).map(a=>a.id)])
  const states=requests.map(({status,decision,decidedAt,delivery})=>[status,decision,decidedAt,delivery])
  if (t.revision) {
    const prior=JSON.parse(t.progress)
    check(prior && signature(prior.messages,prior.receipts,prior.states.length)===prior.digest,
      '已同步的消息、请求或命令回执有缺失或变化')
    const rank={unknown:0,written:1,resolved:2}
    for (const [i,[status,decision,at,delivery]] of prior.states.entries()) {
      const [next,choice,time,sent]=states[i]
      check(status==='pending' || (status===next && decision===choice && at===time &&
        (delivery===sent || rank[delivery]<=rank[sent])),'已结束的审批被修改或重新打开')
    }
  }
  return JSON.stringify({messages:messages.length,receipts:receipts.length,states,
    digest:signature(messages.length,receipts.length,states.length)})
}

export function projectInteraction(store,job,state,{version,binding,protocol}) {
  const t=jobTurn(store,job.id)
  const s=sessionRow(store,t?.session)
  check(state.sessionId===s.id && state.turnId===t.id && state.runId===t.run_id && currentRun(store,job.id)===t.run_id &&
    Number.isSafeInteger(state.revision) && state.revision>=t.revision && state.revision>0 &&
    Buffer.byteLength(JSON.stringify(state))<=interactionLimit,'会话更新不属于本次执行')
  const seal=hashOf(state)
  if (state.revision===t.revision) return check(t.seal===seal,'同一会话版本的内容发生变化')
  const stages={opening:0,ready:1,running:2,interrupting:3,ended:4}
  check(['ready','running','interrupting','ended'].includes(state.stage) && stages[t.stage]<=stages[state.stage] &&
    (!state.preview || (state.stage==='running' && safeString(state.preview,8192))) &&
    (state.stage==='ended' || (state.stage==='ready' ? !state.nativeTurn : !!state.nativeTurn)) &&
    (!t.native_turn || t.native_turn===state.nativeTurn) &&
    (!state.nativeTurn || nativeId(state.nativeTurn)) && (!s.native_id || s.native_id===state.nativeId) &&
    t.stage!=='ended','原生会话、轮次或连接状态不符')
  const progress=progressOf(t,state)
  if (state.caps) {
    const base=sessionCapabilities(protocol)
    if (['codex','pi'].includes(protocol) && state.requests.some(req=>req.detail?.type==='input')) base.userInput=true
    const caps=state.caps
    const prior=t.revision && s.capabilities && JSON.parse(s.capabilities)
    check(nativeId(state.nativeId) && cliVersion(version) && (!s.version || s.version===version) &&
      /^[a-f0-9]{64}$/.test(binding) && (!s.binding || s.binding===binding) &&
      Object.keys(caps).length===Object.keys(base).length && caps.sessionResume && caps.persistentSession &&
      Object.keys(base).every(k=>typeof caps[k]==='boolean' &&
        (!prior || caps[k]===prior[k] || (['usage','userInput'].includes(k) && caps[k])) &&
        ((protocol==='acp' && ['sessionResume','persistentSession','sessionList','historyReplay','usage'].includes(k)) ||
          caps[k]===base[k])),'Agent 版本、身份或协商能力不符')
    store.run(`UPDATE managed_sessions SET native_id=?,version=?,binding=?,capabilities=?,last_run=?,updated=? WHERE id=?`,
      state.nativeId,version,binding,JSON.stringify(caps),t.run_id,now(),s.id)
  } else check(state.stage==='ended' && !state.nativeTurn && !t.revision && state.nativeId===s.native_id,'未核对原生会话')
  store.run('UPDATE session_turns SET stage=?,native_turn=?,revision=?,seal=?,progress=?,preview=? WHERE id=?',
    state.stage,state.nativeTurn,state.revision,seal,progress,state.preview || null,t.id)
  if (state.nativeTurn) {
    const prompt=store.one("SELECT * FROM session_commands WHERE turn=? AND kind='prompt'",t.id)
    if (prompt?.delivery==='queued') updateDelivery(store,prompt,'written')
  }
  for (const [i,m] of state.messages.entries()) {
    check(stamp(m.createdAt) && typeof m.body==='string' && m.body.length<=8000,'会话消息格式错误')
    store.run(`INSERT OR IGNORE INTO session_messages(turn,role,kind,body,created,ref,delivery)
      VALUES(?,'assistant','progress',?,?,?,'accepted')`,t.id,sessionAnswer(m.body),m.createdAt,'agent:'+i)
  }
  const current=store.job(job.id)
  const canAct=state.stage==='running' && !current.stop && s.lifecycle==='open'
  for (const a of state.requests) projectRequest(store,t,a,canAct)
  for (const r of state.receipts) {
    check(uuid(r.id) && /^[a-f0-9]{64}$/.test(r.fingerprint) && ['written','accepted','rejected','unknown'].includes(r.status),'无效的命令送达状态')
    const cmd=store.one('SELECT * FROM session_commands WHERE id=? AND turn=? AND run_id=?',r.id,t.id,t.run_id)
    if (!cmd) continue // A restored controller may predate a command.
    check(cmd.kind!=='prompt' && hashOf(JSON.parse(cmd.payload))===r.fingerprint,'命令回执不匹配')
    if (cmd.delivery!==r.status) updateDelivery(store,cmd,r.status)
  }
}

// Claim exactly once. A client crash after this transaction leaves an
// uncertain receipt, not a permission that may be sent a second time.
export function takeControl(store,job,runId) {
  return store.tx(()=>{
    const cmd=store.one(`SELECT * FROM session_commands WHERE run_id=? AND kind<>'prompt'
      AND delivery='queued' ORDER BY created,rowid LIMIT 1`,runId)
    if (!cmd) return
    const {s,t}=activeScope(store,job,runId)
    const value=JSON.parse(cmd.payload)
    let live=cmd.turn===t.id && value.nativeId===s.native_id && value.nativeTurn===t.native_turn &&
      value.id===cmd.id && value.turnId===t.id && value.sessionId===s.id && value.runId===runId && t.stage==='running'
    if (cmd.request) {
      const a=store.one('SELECT * FROM session_requests WHERE id=?',cmd.request)
      live=live && a?.status==='decided' && a.decision===value.decision && a.delivery==='queued' && a.expires>now() &&
        value.scope===hashOf(JSON.parse(a.detail)) && allowDecision({...JSON.parse(s.target),mode:s.mode},
          JSON.parse(a.detail),a.decision,value.answers)
    }
    updateDelivery(store,cmd,live?'sending':'withdrawn')
    return live ? value : undefined
  })
}
export function controlGuard(store,job,runId,cmd) {
  const {s,t}=activeScope(store,job,runId)
  if (cmd) {
    const queued=store.one('SELECT * FROM session_commands WHERE id=? AND turn=? AND run_id=?',cmd.id,t.id,runId)
    check(queued?.delivery==='sending' && queued.payload===JSON.stringify(cmd) && s.native_id===cmd.nativeId &&
      t.stage==='running' && t.native_turn===cmd.nativeTurn,'追加或答复对象已变化')
    if (cmd.requestId) check(store.one(`SELECT 1 FROM session_requests WHERE id=? AND status='decided' AND turn=?
      AND run_id=? AND decision=? AND expires>?`,cmd.requestId,t.id,runId,cmd.decision,now()),'请求已撤回或过期')
  }
  return s
}
