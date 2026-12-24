import { cancel } from './jobs.mjs'
import { randomUUID } from 'node:crypto'
import { check, clean, now, redact } from './common.mjs'
import { sha, stamp, utf8 } from './environment-fs.mjs'
import { artifactBytes } from './artifact-store.mjs'
import { archiveInput } from './environment-provider.mjs'
import { artifactRow, environmentRow, trusted } from './environment-ledger.mjs'
import { disk } from './environment-worker.mjs'
import { blockSize } from './handoff-files.mjs'
import { receive, validateReceipt } from './handoff-receiver.mjs'
import { continuationProof, discardIntent } from './mission-recovery.mjs'
import { safeText } from './workflows.mjs'
import { compatibleBase, requireRuntime } from './workflow-targets.mjs'
import { attemptRow, granted, grant, revoke, logMission, requireStepGrant, reviewFor, stepRow, validateOutput, receiptFor,
  missionRow, versionRow, verificationFor } from './mission-ledger.mjs'

export function visibleAnswer(db,a) {
  return a.turn ? db.one("SELECT body FROM session_messages WHERE turn=? AND ref='final' AND role='assistant'",a.turn)?.body :
    a.job?db.job(a.job).result:db.one('SELECT decision FROM workflow_steps WHERE attempt=?',a.id)?.decision
}
const scopes=['read','transfer','input']
function endpoint(e,a) {
  return {step:a.step,attempt:a.id,agent:e?.agent ?? 'user',node:e?.plan.node ?? 'local',workspace:e?.space ?? null,
    instance:e?.instance ?? null,environment:e?.id ?? null,intent:e?.intent ?? null,physical:e?.physical ?? null,
    repository:e?.plan.source.repo?.commonId ?? e?.plan.source.sourceId ?? null,baseline:e?.resources.baseline ?? null,
    revision:e?.plan.source.revision ?? null,snapshot:e?.plan.source.snapshot ?? null}
}
function suggestion(db,a,type) {
  if (type==='review') return JSON.stringify(reviewFor(db,a.id))
  if (type==='evidence') {
    const {passed,matched,exitCode,expected,basis,runId,program,tree,artifacts,output,reports,reliable,simulated}=verificationFor(db,a.id)
    return JSON.stringify({passed,matched,exitCode,expected,basis,runId,program,tree,artifacts,output:clean(output,1200),
      reports:reports.map(({name,bytes,sha256,tests})=>({name,bytes,sha256,tests})),reliable,simulated})
  }
  // An editable excerpt of a public final answer. No messages, history,
  // notes, traces or raw working files are fed to a downstream step.
  return clean(redact(visibleAnswer(db,a)),1800)
}
function insert(db,m,a,up,kind,e,report) {
  const id=randomUUID(), t=now()
  validateOutput(db,up,a)
  const origin=up.environment?environmentRow(db,up.environment):null
  const source=endpoint(origin,up)
  const target=endpoint(e,a)
  const scope={id,mission:m.id,revision:m.revision,source,target,kind,purpose:a.step}
  // An upstream answer is a local candidate only. For multi-project
  // comparison require a separate, explicit selection before any grant.
  if (kind==='summary' && up.kind!=='approval' && (source.workspace && source.workspace!==target.workspace ||
    a.kind==='summary' && m.spec.scope.spaces.length>1)) scope.selection='required'
  let content=null,artifact=null
  if (kind==='patch') {
    const r=artifactRow(db,up.artifact)
    const view=r.summary.views.cumulative
    check(r.accepted && r.summary.complete && r.environment===origin.id && view.files && view.sha256 &&
      compatibleBase(origin.plan.source,e.plan.source) && source.baseline===target.baseline && source.physical!==target.physical,
      '需要已验收、同一基线的完整成果和全新副本')
    artifact=r.id
    Object.assign(scope,{artifact,view:'cumulative',tree:r.summary.tree,accepted:r.accepted,seal:r.seal,
      manifest:view.manifest,sha256:view.sha256,bytes:view.bytes,files:view.files,added:view.added,removed:view.removed})
  } else if (kind==='report') {
    const r=artifactRow(db,up.artifact)
    const index=r.summary.reports.findIndex(t=>t.name===report)
    const item=r.summary.reports[index]
    check(item && !item.binary && item.bytes>0 && item.bytes<=8000 && verificationFor(db,up.id).reports.some(t=>stamp(t)===stamp(item)),
      '报告须为对应验证步骤登记的 1 至 8000 字节文本，请核对附件或改交实测证据')
    artifact=r.id
    Object.assign(scope,{artifact,seal:r.seal,report,index,bytes:item.bytes,sha256:item.sha256})
  } else {
    content=suggestion(db,up,kind)
    Object.assign(scope,{sha256:sha(content),bytes:Buffer.byteLength(content)})
  }
  db.run("INSERT INTO handoffs(id,mission,revision,kind,upstream,downstream,artifact,scope,seal,content,status,created,updated) "+
    "VALUES(?,?,?,?,?,?,?,?,?,?,'requested',?,?)",
    id,m.id,m.revision,kind,up.id,a.id,artifact,JSON.stringify(scope),stamp(scope),content,t,t)
}
export function inputsFor(s,a) {
  if (a.continued) return []
  if (!a.previous) return s.inputs
  // The prior cumulative patch already includes earlier patch inputs.
  return [{from:s.id,type:'patch',correction:true},...s.inputs.filter(i=>i.type!=='patch')]
}
export function prepareHandoffs(db,m,s,a) {
  const e=environmentRow(db,a.environment)
  for (const i of inputsFor(s,a)) {
    if (i.correction) {
      insert(db,m,a,attemptRow(db,a.previous),i.type,e)
      continue
    }
    const row=stepRow(db,m,i.from)
    check(row.status==='succeeded' && row.attempt,'上游步骤尚未生成可用的输入')
    insert(db,m,a,attemptRow(db,row.attempt),i.type,e,i.report)
  }
}
function decode(db,h) {
  check(h,'交接不存在')
  const scope=JSON.parse(h.scope)
  check(stamp(scope)===h.seal && scope.id===h.id && scope.mission===h.mission && scope.revision===h.revision &&
    scope.kind===h.kind && scope.source.attempt===h.upstream && scope.target.attempt===h.downstream &&
    (h.kind==='patch'?scope.artifact===h.artifact:h.kind==='report'?
      scope.artifact===h.artifact && (h.content==null || sha(h.content)===scope.sha256):sha(h.content)===scope.sha256),'交接登记与内容不一致')
  const m={id:h.mission,revision:h.revision}
  return {...h,confirm:h.seal+'.'+h.generation,scope,grants:scopes.filter(k=>granted(db,m,k,h.id,h.seal)),receipt:receiptFor(db,h.id)}
}
export const handoffRow=(db,id)=>decode(db,db.one('SELECT * FROM handoffs WHERE id=?',id))
export const incoming=(db,id)=>db.many('SELECT * FROM handoffs WHERE downstream=? ORDER BY rowid',id).map(h=>decode(db,h))
export function checkHandoffs(db,m,s,a,received=false) {
  const list=incoming(db,a.id)
  const required=inputsFor(s,a)
  check(list.length===required.length,'交接输入数量与计划不一致')
  const dest=environmentRow(db,a.environment)
  for (const [i,h] of list.entries()) {
    const up=attemptRow(db,h.upstream)
    const source=up.environment?environmentRow(db,up.environment):null
    const input=required[i]
    const row=stepRow(db,m,input.from)
    const current=input.correction?a.previous===up.id:row.attempt===up.id && row.status==='succeeded'
    check(m.id===h.mission && m.revision===h.revision && current &&
      h.kind===input.type && stamp(h.scope.target)===stamp(endpoint(dest,a)) &&
      stamp(h.scope.source)===stamp(endpoint(source,up)),'上游成果或接收环境已过期')
    validateOutput(db,up,a)
    if (s.kind==='review' && ['evidence','report'].includes(h.kind)) {
      // Check the actual immutable inputs as well as the logical edge.
      const patch=list.find(item=>item.kind==='patch')
      const proof=verificationFor(db,up.id)
      const [tested]=proof.artifacts
      check(proof.artifacts.length===1 && tested.id===patch.artifact && tested.sha256===patch.scope.sha256 &&
        tested.tree===patch.scope.tree && proof.tree===tested.tree,'实测证据与审查的成果版本不一致，已阻止交付')
    }
    if (h.kind==='report') {
      const r=artifactRow(db,h.artifact)
      const item=r.summary.reports[h.scope.index]
      check(r.id===up.artifact && r.seal===h.scope.seal && item?.name===input.report && item.name===h.scope.report &&
        item.sha256===h.scope.sha256 && h.content && sha(h.content)===item.sha256,'指定测试报告或读取授权已变化')
    } else if (h.artifact) {
      const r=artifactRow(db,h.artifact)
      check(r.accepted===h.scope.accepted && h.artifact===up.artifact && r.seal===h.scope.seal &&
        r.summary.views.cumulative.sha256===h.scope.sha256 && r.summary.tree===h.scope.tree,'指定成果已变化')
    }
    check(h.grants.length===scopes.length && ['approved','transferring','received'].includes(h.status),'交接尚未完整授权')
  }
  if (received) checkReceipts(db,a,dest,list)
  return list
}
// A completed attempt may be reused after the original grants expire.
// Verify its historical receipts without granting access or contacting a node.
export function checkReceipts(db,a,dest=environmentRow(db,a.environment),list=incoming(db,a.id)) {
  const receipt=dest.resources.receipt
  for (const h of list) {
    const expected={...receipt,id:h.id,seal:h.seal,sha256:h.scope.sha256,bytes:h.scope.bytes}
    check(h.mission===a.mission && h.revision===a.revision && h.status==='received' && h.receipt &&
      stamp(h.receipt)===stamp(expected),'交接回执缺失或失效')
  }
  if (a.continued) check(!list.length,'原生续聊不能追加未登记的交接')
  else check(receipt?.batch===stamp(batchFor(a,dest,list)),'接收回执与批准的整批输入不符')
  const proof=a.continued?continuationProof(db,a):[receipt,list.map(h=>h.seal)]
  check(a.input_seal===stamp(proof),'步骤输入与接收回执不符')
  if (a.kind==='test') {
    const fact=verificationFor(db,a.id)
    if (fact) {
      const inputs=list.filter(h=>h.kind==='patch').map(h=>({id:h.artifact,sha256:h.scope.sha256,tree:h.scope.tree}))
      check(fact.job===a.job && fact.program===dest.agent && fact.instance===dest.instance && fact.physical===dest.physical &&
        fact.node===dest.plan.node && fact.tree===receipt.tree && stamp(fact.artifacts)===stamp(inputs),
        '实测证据与交接回执中的成果版本不一致')
    }
  }
}
// Report bodies are never fetched on schedule or on a list/detail read.
// Persist the narrower read grant before requesting bytes. Re-check it
// after the asynchronous read and before making the text visible.
async function readReport(db,id,data) {
  const verify=()=>{
    const h=handoffRow(db,id), m=missionRow(db,h.mission)
    const a=attemptRow(db,h.downstream), c=stepRow(db,m,a.step), up=attemptRow(db,h.upstream)
    check(h.kind==='report' && h.status==='requested' && !h.content && h.generation===data.generation && h.seal===data.seal &&
      m.revision===h.revision && m.status==='running' && m.deadline>now() && !a.stale && !a.job &&
      c.attempt===a.id && c.status==='waiting_handoff' && stepRow(db,m,up.step).attempt===up.id,'附件或任务范围已过期，请重新核实')
    validateOutput(db,up)
    const r=artifactRow(db,up.artifact),e=environmentRow(db,r.environment)
    const item=r.summary.reports[h.scope.index]
    check(r.id===h.artifact && h.scope.seal===r.seal && item && item.name===h.scope.report && item.sha256===h.scope.sha256 &&
      !item.binary && item.bytes===h.scope.bytes && item.bytes<=8000 && stamp(h.scope.source)===stamp(endpoint(e,up)),'附件版本已变化')
    return {m,h,r,e}
  }
  const {m,h,r,e}=db.tx(()=>{
    const ctx=verify()
    grant(db,ctx.m,'read',id,ctx.h.seal)
    return ctx
  })
  const guard=()=>db.read(()=>{
    verify()
    check(granted(db,m,'read',id,h.seal),'读取授权已撤销')
  })
  const options={report:h.scope.index}
  let bytes
  if (e.plan.transport==='runner') {
    const {remoteExport}=await import('./runner-environment-client.mjs')
    bytes=await remoteExport(db,e,r,options,guard)
  } else {
    guard()
    bytes=artifactBytes(archiveInput(db,r),options)
  }
  check(bytes.length===h.scope.bytes && sha(bytes)===h.scope.sha256,'读取的附件与登记摘要不一致')
  const text=utf8(bytes)
  safeText(text,'测试附件',8000)
  return db.tx(()=>{
    guard()
    db.run('UPDATE handoffs SET content=?,generation=generation+1,updated=? WHERE id=?',text,now(),id)
    logMission(db,m,'read_report','指定报告已读取，等待确认交付范围',h.scope.target.step)
    return handoffRow(db,id)
  })
}
export function handoffAction(db,id,action,data) {
  trusted()
  if (action==='read') return readReport(db,id,data)
  return db.tx(()=>{
    const h=handoffRow(db,id), m=missionRow(db,h.mission)
    const a=attemptRow(db,h.downstream)
    const c=stepRow(db,m,a.step)
    check(h.revision===m.revision && c.attempt===a.id && !a.stale && h.seal===data.seal && h.generation===data.generation,
      '交接版本或决定已过期，请刷新后再确认')
    const waiting=a.job && action==='revoke' && db.job(a.job).status==='queued'
    check(['running','paused'].includes(m.status) && (!a.job || waiting) && !['expired','cancelled','revoked'].includes(h.status),
      '输入已派发或任务已结束，无法更改交接')
    const t=now()
    if (action==='revoke') {
      if (waiting) cancel(db,a.job)
      for (const k of scopes) revoke(db,m,k,id)
      db.run("UPDATE handoffs SET status='revoked',generation=generation+1,updated=? WHERE id=?",t,id)
      discardIntent(db,a)
      logMission(db,m,'revoked','撤销交接，已经传出的内容无法收回',a.step)
    } else {
      check(c.status==='waiting_handoff' && ['requested','approved'].includes(h.status),'本次交接不可更改，请核实原尝试')
      if (action==='select') {
        check(h.kind==='summary','只允许编辑交接摘要')
        const content=safeText(data.content,'授权摘要',2000)
        const scope={...h.scope,sha256:sha(content),bytes:Buffer.byteLength(content)}
        if (scope.selection) scope.selection='selected'
        for (const k of scopes) revoke(db,m,k,id)
        db.run("UPDATE handoffs SET scope=?,content=?,seal=?,generation=generation+1,status='requested',updated=? WHERE id=?",
          JSON.stringify(scope),content,stamp(scope),t,id)
        logMission(db,m,'selected','已选择交接摘要，请重新确认授权',a.step)
      } else {
        check(action==='approve' && Array.isArray(data.grants) && data.grants.length>0 && data.grants.length<=scopes.length &&
          data.grants.every(k=>scopes.includes(k)),'请分别选择读取、传输及作为输入')
        check(h.kind!=='report' || h.content && granted(db,m,'read',id,h.seal),'请先单独授权读取并核对指定报告')
        check(h.scope.selection!=='required','请先选择本次允许交接的摘要，再确认接收方和权限')
        check(h.kind==='patch' || safeText(h.content,'交接内容',8000),'缺少交接内容')
        for (const k of data.grants) grant(db,m,k,id,h.seal)
        const complete=handoffRow(db,id).grants.length===scopes.length
        db.run('UPDATE handoffs SET status=?,generation=generation+1,updated=? WHERE id=?',complete?'approved':'requested',t,id)
      }
    }
    return handoffRow(db,id)
  })
}

function batchFor(a,e,list) {
  const target={environment:e.id,instance:e.instance,intent:e.intent,physical:e.physical,baseline:e.resources.baseline,
    verification:a.kind==='test',shared:list.length>0,
    revision:e.plan.source.revision ?? null,snapshot:e.plan.source.snapshot}
  const items=list.map(h=>({id:h.id,seal:h.seal,bytes:h.scope.bytes,sha256:h.scope.sha256,...(h.kind==='patch'?
    {artifact:h.artifact,manifest:h.scope.manifest,tree:h.scope.tree,baseline:h.scope.source.baseline}:{kind:h.kind})}))
  return {id:a.id,target,items}
}
async function patchBytes(db,h,guard) {
  guard()
  const a=artifactRow(db,h.artifact), e=environmentRow(db,a.environment)
  if (e.plan.transport==='runner') {
    const {remoteExport}=await import('./runner-environment-client.mjs')
    return remoteExport(db,e,a,{view:'cumulative'},guard)
  }
  return Buffer.from(await disk('readPatch',archiveInput(db,a)))
}
async function deliver(db,e,batch,list,guard) {
  if (db.demo) {
    const {deliverDemo}=await import('./mission-demo.mjs')
    return deliverDemo(db,e,batch,guard)
  }
  const remote=e.plan.transport==='runner' && await import('./runner-handoffs.mjs')
  const send=(method,block)=>{
    guard()
    return remote?remote.remoteReceive(db,e,method,batch,block,guard):receive(db,e.id,method,batch,block,guard)
  }
  const state=await send('query')
  if (state.receipt) return validateReceipt(batch,state.receipt)
  check(state.parts?.length===batch.items.length,'节点分块登记数量不符')
  for (const [index,item] of batch.items.entries()) {
    const h=list[index]
    const body=item.kind?Buffer.from(h.content):await patchBytes(db,h,guard)
    const pos=state.parts[index]
    check(Number.isSafeInteger(pos.offset) && pos.offset>=0 && pos.offset<=body.length && sha(body)===item.sha256 &&
      body.length===item.bytes && sha(body.subarray(0,pos.offset))===pos.sha256,'暂存内容与指定成果不一致')
    for (let offset=pos.offset;offset<body.length;offset+=blockSize) {
      const data=body.subarray(offset,offset+blockSize)
      const digest=sha(data)
      const ack=await send('block',{index,offset,data,digest})
      check(ack.offset===offset+data.length && ack.digest===digest,'交接分块回执不匹配')
    }
  }
  const result=await send('publish')
  return validateReceipt(batch,result.receipt)
}
export async function discardHandoffs(db,a) {
  if (!db.demo && !a.input_seal) {
    const e=environmentRow(db,a.environment)
    const batch=batchFor(a,e,incoming(db,a.id))
    if (e.plan.transport==='runner') {
      const {remoteReceive}=await import('./runner-handoffs.mjs')
      await remoteReceive(db,e,'discard',batch)
    } else await receive(db,e.id,'discard',batch)
  }
}
export async function sendHandoffs(db,m,v,s,a,guard) {
  const e=environmentRow(db,a.environment)
  if (a.input_seal) return db.read(()=>{
    guard()
    checkHandoffs(db,m,s,a,true)
  })
  const list=db.tx(()=>{
    guard()
    const list=checkHandoffs(db,m,s,a)
    db.run("UPDATE handoffs SET status='transferring',updated=? WHERE downstream=? AND status='approved'",now(),a.id)
    return list
  })
  for (const h of list) {
    if (h.kind==='patch' || !h.scope.source.environment) continue
    const source=environmentRow(db,h.scope.source.environment)
    if (source.plan.transport==='runner') {
      const {checkSourceTransfer}=await import('./runner-handoffs.mjs')
      await checkSourceTransfer(db,source,h.seal,()=>{ guard(); checkHandoffs(db,m,s,a) })
    }
  }
  const batch=batchFor(a,e,list)
  const receipt=await deliver(db,e,batch,list,()=>{
    guard()
    checkHandoffs(db,m,s,a)
  })
  db.tx(()=>{
    guard()
    checkHandoffs(db,m,s,a)
    const t=now()
    const current=environmentRow(db,a.environment)
    check(stamp(current.resources.receipt ?? null)===stamp(receipt),'接收节点尚未确认交付')
    for (const h of list) {
      const value={...receipt,id:h.id,seal:h.seal,sha256:h.scope.sha256,bytes:h.scope.bytes}
      db.run('INSERT OR IGNORE INTO handoff_receipts VALUES(?,?,?,?)',h.id,JSON.stringify(value),stamp(value),t)
      check(stamp(receiptFor(db,h.id))===stamp(value),'回执与原始交接冲突')
      db.run("UPDATE handoffs SET status='received',reason='',updated=? WHERE id=? AND status='transferring'",t,h.id)
    }
    db.run('UPDATE step_attempts SET input_seal=? WHERE id=?',stamp([receipt,list.map(h=>h.seal)]),a.id)
    logMission(db,m,'receipt','目标副本已核对 · '+receipt.tree,s.id)
  })
}
export function dispatchAllowed(db,job) {
  if (!job.environment) return true
  const a=db.one('SELECT * FROM step_attempts WHERE job=?',job.id)
  if (!a) return job.origin!=='mission.step'
  const m=missionRow(db,a.mission)
  const v=versionRow(db,m)
  const c=stepRow(db,m,a.step)
  const s=v.workflow.steps[c.position]
  check(!a.stale && c.attempt===a.id && s.id===a.step && job.environment===a.environment,'步骤已失效')
  requireStepGrant(db,m,v,s)
  requireRuntime(db,s,v.targets[s.id])
  checkHandoffs(db,m,s,a,true)
  return true
}
