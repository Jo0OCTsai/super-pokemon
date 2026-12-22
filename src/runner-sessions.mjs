// The SSH bridge never owns the agent's pipes. The listener admits bounded
// commands into the same sealed row as the run. Only its original supervisor
// can claim them. Losing the client or listener cannot repeat a pipe write.
import { now } from './common.mjs'
import { uuid } from './targets.mjs'
import { count, digest, fields, hash, requireRunner } from './runner-contract.mjs'
import { sessionVersion } from './session-spec.mjs'
import { validCommand, interactionLimit } from './session-interaction.mjs'
import { allowDecision } from './session-permissions.mjs'

export function checkPrevious(db,request,report,binding) {
  const s=request.session
  requireRunner(hash(binding),'sessions')
  const latest=db.one('SELECT id,fingerprint FROM runs WHERE session_id=? ORDER BY turn_position DESC LIMIT 1',s.sessionId)
  if (!latest) return requireRunner(s.nativeId===null,'session')
  const last=db.lookup(latest.id,latest.fingerprint)
  requireRunner(s.position>last.turn_position && last.phase==='stopped' && last.finished && last.proof &&
    s.binding===report.binding && last.session_binding===binding && s.nativeId!==null &&
    digest(JSON.parse(last.request).target)===digest(request.target),'session')
  // An intervening failed admission may have had no handshake at all.
  // Only the last session actually verified by the protocol can be resumed.
  const previous=db.one('SELECT id,fingerprint FROM runs WHERE session_id=? AND native_id IS NOT NULL ORDER BY turn_position DESC LIMIT 1',
    s.sessionId)
  requireRunner(previous?.id===s.priorRun,'session')
  const old=db.lookup(previous.id,previous.fingerprint)
  requireRunner(old.native_id===s.nativeId && old.session_binding===binding && old.phase==='stopped' &&
    JSON.parse(old.report).binding===s.binding && digest(JSON.parse(old.request).target)===digest(request.target),'session')
}

export function sessionPage(row,since) {
  requireRunner(fields(since,['revision','seal']) && count(since.revision) &&
    (since.revision===0 ? since.seal===null : hash(since.seal)))
  if (row.expired) return {expired:true,revision:0,seal:null,state:null,pending:[]}
  const state=JSON.parse(row.snapshot)
  const revision=state?.revision ?? 0
  const seal=state ? digest(state) : null
  requireRunner(revision>=since.revision && (revision!==since.revision || seal===since.seal),'inconsistent')
  const pending=JSON.parse(row.inbox).map(({id,fingerprint})=>({id,fingerprint}))
  return {expired:false,revision,seal,state:revision===since.revision?null:state,pending}
}

const receipt = (m,status) => ({type:'control',runId:m.runId,ticket:m.ticket,commandId:m.commandId,
  commandHash:m.commandHash,status})
function controlState(db,m) {
  requireRunner(fields(m,['runId','ticket','fingerprint','commandId','commandHash']) &&
    uuid(m.ticket) && hash(m.fingerprint) && uuid(m.commandId) && hash(m.commandHash))
  const row=requireRunner(db.lookup(m.runId,m.fingerprint,m.ticket),'missing')
  requireRunner(row.session_id && row.snapshot && !row.expired,'withdrawn')
  const state=JSON.parse(row.snapshot), inbox=JSON.parse(row.inbox)
  const prior=[...state.receipts,...inbox].find(c=>c.id===m.commandId)
  if (prior) {
    requireRunner(prior.fingerprint===m.commandHash,'conflict')
    return {existing:receipt(m,prior.status ?? 'received')}
  }
  const request=JSON.parse(row.request)
  requireRunner(row.phase==='running' && !row.cancel && now()-row.heartbeat<=15000 && state.stage==='running' &&
    now()<row.registered+request.timeoutSeconds*1000 && inbox.length+state.receipts.length<128,'withdrawn')
  return {row,request,state,inbox}
}
export function prepareControl(db,message) {
  return db.tx(()=>controlState(db,message))
}
export function receiveControl(db,m,cmd) {
  return db.tx(()=>{
    const {request,state,inbox,existing}=controlState(db,m)
    if (existing) return existing
    const keys=['id','kind','sessionId','turnId','runId','nativeId','nativeTurn']
    if (cmd?.kind==='decision') {
      keys.push('requestId','scope','decision')
      if (cmd.decision==='answer') keys.push('answers')
    } else keys.push('text')
    requireRunner(fields(cmd,keys) && m.commandHash===digest(cmd) && m.commandId===cmd.id,'conflict')
    requireRunner(validCommand(cmd,state),'withdrawn')
    if (cmd.kind==='decision') {
      const requestInfo=state.requests.find(a=>a.id===cmd.requestId)
      requireRunner(!inbox.some(c=>c.requestId===cmd.requestId) &&
        allowDecision(request.target,requestInfo.detail,cmd.decision,cmd.answers),'withdrawn')
    }
    inbox.push({id:cmd.id,fingerprint:m.commandHash,requestId:cmd.requestId ?? null,command:cmd})
    const data=JSON.stringify(inbox)
    requireRunner(Buffer.byteLength(data)<=256*1024,'capacity')
    db.run('UPDATE runs SET inbox=? WHERE id=?',data,m.runId)
    db.checkpoint(m.runId)
    return receipt(m,'received')
  })
}

export function supervisorHooks(db,row,guard) {
  const {id,ticket,fingerprint:fp}=row
  function current() {
    const r=db.lookup(id,fp,ticket)
    requireRunner(r?.phase==='running' && r.supervisor===process.pid && r.session_id===row.session_id,'inconsistent')
    return r
  }
  return {
    save(state) {
      const snapshot=JSON.stringify(state)
      requireRunner(Buffer.byteLength(snapshot)<=interactionLimit && state.runId===id && state.sessionId===row.session_id)
      db.tx(()=>{
        const r=current()
        const prior=JSON.parse(r.snapshot)
        requireRunner(state.revision===(prior?.revision ?? 0)+1 && (!r.native_id || r.native_id===state.nativeId),'inconsistent')
        const inbox=JSON.parse(r.inbox).filter(item=>!state.receipts.some(a=>a.id===item.id && a.fingerprint===item.fingerprint))
        db.run('UPDATE runs SET snapshot=?,native_id=?,inbox=?,heartbeat=? WHERE id=?',
          snapshot,state.caps ? state.nativeId : null,JSON.stringify(inbox),now(),id)
        db.checkpoint(id)
      })
    },
    guard(command) {
      db.tx(()=>{
        const r=current()
        guard(r)
        if (command) requireRunner(JSON.parse(r.inbox).some(c=>!c.command && c.id===command.id &&
          c.fingerprint===digest(command)),'conflict')
      })
    },
    take() {
      if (!db.one("SELECT 1 FROM runs WHERE id=? AND inbox<>'[]'",id)) return
      return db.tx(()=>{
        const r=current()
        if (r.cancel) return
        const inbox=JSON.parse(r.inbox)
        const item=inbox.find(c=>c.command)
        if (!item) return
        const command=item.command
        requireRunner(digest(command)===item.fingerprint,'inconsistent')
        delete item.command
        db.run('UPDATE runs SET inbox=? WHERE id=?',JSON.stringify(inbox),id)
        db.checkpoint(id)
        return command
      })
    },
  }
}

// Both versions share the v1 hello. Negotiation contains no user content
// and has to complete before an interactive admission.
export async function negotiate(rpc,place,signal,probe) {
  const message={op:'negotiate',versions:[sessionVersion]}
  if (probe) Object.assign(message,{target:probe.target,adapter:probe.adapter})
  let result
  try { result=await rpc(place,message,{signal}) }
  catch (e) { if (e?.code!=='protocol') throw e }
  requireRunner(fields(result?.frame,['type','version',...(probe?['binding']:[])]) &&
    result.frame.type==='sessions' && result.frame.version===sessionVersion,'sessions')
  if (probe) requireRunner(hash(result.frame.binding) && result.frame.binding===probe.binding,'changed')
}
