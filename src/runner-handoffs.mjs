// A separate operation, negotiated before preview. Old v3 nodes never get
// a patch or a start request referring to an input they cannot validate.
import { runnerRpc } from './runner-client.mjs'
import { syncRemote } from './runner-environment-client.mjs'
import { ruleFor } from './runner-environment-policy.mjs'
import { fields, count, digest, hash, record, handoffVersion, requireRunner, RunnerError, validateHello } from './runner-contract.mjs'
import { environmentRow } from './environment-ledger.mjs'
import { limits, stamp } from './environment-fs.mjs'
import { uuid } from './targets.mjs'
import { blockSize, checkBatch } from './handoff-files.mjs'
import { receive, validateReceipt } from './handoff-receiver.mjs'

const caps={version:handoffVersion,blockSize,maxBytes:limits.patch,textBytes:32000}
async function call(db,space,method,params,beforeWrite) {
  const message={version:handoffVersion,method,params}
  try {
    const {hello,frame}=await (db.environmentRpc || runnerRpc)(space,{op:'handoff',...message},{beforeWrite})
    validateHello(hello,space)
    requireRunner(fields(frame,['type','version','request','result']) && frame.type==='handoff' &&
      frame.version===handoffVersion && frame.request===digest(message) && record(frame.result),'inconsistent')
    return frame.result
  } catch (error) {
    if (method==='capabilities' && ['protocol','inconsistent'].includes(error.code)) throw new RunnerError('handoff')
    throw error
  }
}
export async function checkHandoffVersion(db,space) {
  const result=await call(db,space,'capabilities',{})
  requireRunner(digest(result)===digest(caps),'handoff')
}
// A summary, a review and test evidence may already be cached locally.
// Sending any of them still needs the source's current transfer grant.
export async function checkSourceTransfer(db,e,seal,guard) {
  const space=db.requireSpace(e.space)
  const p=e.plan
  requireRunner(!db.demo && p.owner===db.environmentInstance && p.node===space.runner && p.instance===space.runnerId &&
    p.source.root===space.root && p.grants?.transfer,'policy')
  const result=await call(db,space,'authorize',{id:e.id,intent:e.intent,owner:p.owner,seal},guard)
  requireRunner(fields(result,['seal']) && result.seal===seal,'inconsistent')
}
export async function remoteReceive(db,e,method,batch,part,guard) {
  const space=db.requireSpace(e.space)
  const p=e.plan
  requireRunner(!db.demo && p.owner===db.environmentInstance && p.node===space.runner && p.instance===space.runnerId &&
    p.source.root===space.root && (!batch.target.shared || p.grants?.transfer && p.grants?.receive) &&
    (!batch.target.verification || p.grants?.verify),'policy')
  checkBatch(e,batch)
  const params={id:e.id,intent:e.intent,owner:p.owner,batch}
  if (method==='block') params.block={...part,data:part.data.toString('base64')}
  const result=await call(db,space,method,params,guard)
  if (result.receipt) {
    requireRunner(fields(result,['receipt']),'inconsistent')
    const receipt=validateReceipt(batch,result.receipt)
    const current=await syncRemote(db,environmentRow(db,e.id))
    requireRunner(current.resources.receipt && stamp(current.resources.receipt)===stamp(receipt),'inconsistent')
  } else if (method==='query') requireRunner(fields(result,['parts']) && Array.isArray(result.parts) &&
    result.parts.every(p=>fields(p,['offset','sha256']) && count(p.offset) && hash(p.sha256)),'inconsistent')
  else if (method==='discard') requireRunner(fields(result,['discarded']) && result.discarded,'inconsistent')
  else requireRunner(method==='block' && fields(result,['offset','digest']) && count(result.offset) && hash(result.digest),'inconsistent')
  return result
}

async function handle(db,method,params,guard) {
  guard()
  if (method==='capabilities') {
    requireRunner(fields(params,[]))
    return caps
  }
  if (method==='authorize') {
    requireRunner(fields(params,['id','intent','owner','seal']) && uuid(params.id) && hash(params.intent) &&
      uuid(params.owner) && hash(params.seal))
    const e=db.tx(()=>environmentRow(db,params.id))
    requireRunner(e.plan.owner===params.owner && e.intent===params.intent,'identity')
    requireRunner(e.plan.grants?.transfer && ruleFor(db,e).transfer,'policy')
    return {seal:params.seal}
  }
  requireRunner(['query','block','publish','discard'].includes(method) &&
    fields(params,['id','intent','owner','batch',...(method==='block'?['block']:[])]) &&
    uuid(params.id) && hash(params.intent) && uuid(params.owner))
  const {id,batch}=params
  const e=db.tx(()=>environmentRow(db,id))
  requireRunner(e.plan.owner===params.owner && e.intent===params.intent,'identity')
  checkBatch(e,batch)
  const r=ruleFor(db,e)
  requireRunner((!batch.target.shared || (r.receive && r.transfer && e.plan.grants.receive && e.plan.grants.transfer)) &&
    (!batch.target.verification || r.verify && e.plan.grants.verify && !e.plan.template?.credentials.length),'policy')
  let part
  if (method==='block') {
    const b=params.block
    requireRunner(batch.items.length && fields(b,['index','offset','data','digest']) &&
      count(b.index) && count(b.offset) && hash(b.digest) && typeof b.data==='string' && b.data.length<=blockSize*4/3)
    const data=Buffer.from(b.data,'base64')
    requireRunner(data.toString('base64')===b.data)
    part={...b,data}
  }
  return receive(db,id,method,batch,part,guard)
}
export async function serveHandoff(db,message,guard) {
  requireRunner(fields(message,['version','method','params']) && message.version===handoffVersion,'handoff')
  try {
    const result=await handle(db,message.method,message.params,guard)
    return {type:'handoff',version:handoffVersion,request:digest(message),result}
  } catch (error) {
    if (error instanceof RunnerError) throw error
    if (error.code==='capacity') throw new RunnerError('capacity')
    if (error.code==='ERR_SQLITE_ERROR' || error.code==='ENOSPC') throw new RunnerError('storage')
    if (/待核实|现场|回执|操作进行中/.test(error.message)) throw new RunnerError('unknown')
    if (/同一文件|冲突|链接|摘要|基线/.test(error.message)) throw new RunnerError('patch')
    throw new RunnerError('handoff')
  }
}
