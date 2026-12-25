import { parentPort, workerData } from 'node:worker_threads'
import { validDirectory } from './discovery-files.mjs'
import { sessionHeaders } from './discovery-headers.mjs'
import { nativeId } from './session-spec.mjs'

export function localHeaders(kind,root,flat,onItem) {
  let invalid=0
  const result=sessionHeaders(kind,root,flat,row=>{
    if (validDirectory(row.cwd)) onItem(row)
    else invalid++
  },nativeId)
  return {...result,skipped:result.skipped+invalid}
}

if (parentPort && ['pi','claude'].includes(workerData?.kind)) {
  const result=localHeaders(workerData.kind,workerData.root,workerData.flat,row=>parentPort.postMessage({row}))
  parentPort.postMessage({...result,done:true})
}
