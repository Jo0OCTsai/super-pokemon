import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads'
import { check, line, redact, protectReferences } from './common.mjs'
import { checkMissingCopy, createCopy, inspectProfile, removeProfile, inspectSource, recoverCopy, removeCopy, reconcileRemoval, validateCopy } from './worktrees.mjs'
import { auditArchives, collectFiles, inspectChanges, prepareSnapshot, verifyArchive } from './artifact-store.mjs'
import { readPatch, inspectBatch, stageBlock, applyBatch, clearBlocks, verifyInput } from './handoff-files.mjs'
import { resourceLock } from './environment-fs.mjs'
import { readProgressGit } from './progress-git-worker.mjs'

const actions={
  readProgressGit,
  readPatch,inspectBatch,stageBlock,applyBatch,clearBlocks,verifyInput,
  auditArchives,checkMissingCopy,inspectProfile,removeProfile,inspectSource,createCopy,recoverCopy,reconcileRemoval,validateCopy,prepareSnapshot,collectFiles,inspectChanges,verifyArchive,
  removeCopy:input=>{
    removeCopy(input,()=>{
      const actual=inspectChanges(input)
      check(actual.state===input.expected && (!actual.excluded || input.discard),'副本在预览后有变化，拒绝回收')
    })
    return true
  },
}
export function disk(action,input) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{action,input},execArgv:[]})
    // A clean exit without a reply is not proof of a completed write.
    const lost=()=>reject(new Error('环境操作中断，结果待核实，请检查原现场'))
    worker.once('exit',lost)
    worker.once('message',({result,error})=>{
      worker.off('exit',lost)
      if (error) reject(new Error(error))
      else resolve(result)
    })
    worker.once('error',()=>reject(new Error('环境检查进程异常退出，需核实现场')))
  })
}
if (!isMainThread && workerData?.action && parentPort && Object.hasOwn(actions,workerData.action)) {
  const {action,input}=workerData
  let unlock
  try {
    protectReferences(input.plan?.template?.credentials ?? input.refs)
    if (input.id) unlock=resourceLock(input.home,'io:'+input.id,5000)
    const result=actions[action](input)
    parentPort.postMessage({result})
  } catch (error) {
    const message=error.code==='ENOSPC'?'磁盘空间不足，已保留现场':error.code?
      '无法安全访问环境文件，请核实权限、目录和可用空间（'+error.code+'）':line(redact(error.message),300)
    parentPort.postMessage({error:message})
  } finally { unlock?.() }
}
