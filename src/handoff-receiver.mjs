import { check } from './common.mjs'
import { environmentRow, operation, updateEnvironment, write } from './environment-ledger.mjs'
import { diskInput, ensureIdle } from './environment-provider.mjs'
import { disk } from './environment-worker.mjs'
import { resourceLock, stamp } from './environment-fs.mjs'
import { checkBatch, stageBlock } from './handoff-files.mjs'

export function validateReceipt(batch,r) {
  const d=batch.target,patches=batch.items.filter(item=>item.artifact)
  check(r && r.batch===stamp(batch) && r.environment===d.environment && r.physical===d.physical && r.baseline===d.baseline &&
    r.verification===d.verification && r.shared===d.shared &&
    [r.snapshot,r.state].every(s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s)) &&
    typeof r.tree==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(r.tree) &&
    (patches.length!==1 || patches[0].tree===r.tree) &&
    (patches.length || d.baseline===r.tree && d.snapshot===r.snapshot),'接收回执不符，已阻止执行')
  return r
}

// The durable entry is written on the machine receiving the bytes. The
// caller can only address a fresh, idle copy and one immutable batch.
export async function receive(db,id,method,batch,block,guard=()=>{}) {
  const release=resourceLock(db.home,'operation:'+id)
  try {
    const {e,seal}=write(db,()=>{
      guard()
      const e=environmentRow(db,id)
      const seal=checkBatch(e,batch)
      check(!e.plan.simulated && !e.current_run && !e.resources.running && !e.resources.removed &&
        !e.resources.sessionId && ['stopped','ready'].includes(e.phase) && e.cleanup==='none' && !e.used &&
        !db.one('SELECT 1 FROM artifacts WHERE environment=?',id),'交接仅允许尚未使用的全新环境')
      ensureIdle(db,e)
      const prior=db.one("SELECT * FROM environment_operations WHERE environment=? AND kind='receive'",id)
      if (prior) {
        check(prior.token===seal && prior.parameters===JSON.stringify(batch),'该环境已经绑定其他交接范围')
        check(prior.status!=='cancelled' || method==='discard','此次传输已撤销')
      } else {
        check(method==='query' || method==='discard','请先核实原接收状态')
        operation(db,id,'receive',seal,'pending','',batch)
      }
      return {e,seal}
    })
    const input={...diskInput(db,e),batch}
    if (method==='discard') {
      await disk('clearBlocks',input)
      operation(db,id,'receive',seal,'cancelled')
      return {discarded:true}
    }
    if (e.resources.receipt) {
      const receipt=validateReceipt(batch,e.resources.receipt)
      await disk('verifyInput',input)
      await disk('clearBlocks',input)
      return {receipt}
    }
    if (method==='block') {
      check(block && Object.keys(block).every(k=>['index','offset','data','digest'].includes(k)),'分块字段错误')
      return stageBlock({...block,...input})
    }
    check(['query','publish'].includes(method),'不支持的接收操作')
    if (method==='publish') operation(db,id,'receive',seal,'applying')
    const result=await disk(method==='query'?'inspectBatch':'applyBatch',input)
    if (result.unknown) {
      operation(db,id,'receive',seal,'unknown')
      throw new Error('应用结果待核实，请保留接收现场')
    }
    if (result.receipt) {
      const receipt=validateReceipt(batch,result.receipt)
      write(db,()=>{
        const latest=environmentRow(db,id)
        check(latest.physical===e.physical && !latest.current_run,'接收现场已变化')
        operation(db,id,'receive',seal,'done')
        updateEnvironment(db,id,{resources:{...latest.resources,receipt}})
      })
      await disk('clearBlocks',input)
    }
    return result
  } finally { release() }
}
