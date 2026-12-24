// Pi's public v3 SessionHeader is the first line. Its listAll() also reads
// allMessagesText. Read exactly through LF, even for very short headers.
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { hashOf, nativeId } from './session-spec.mjs'
import { validDirectory } from './discovery-files.mjs'

const pattern=/^\d{4}-\d\d-\d\dT[0-9.Z-]+_([\w.-]+)\.jsonl$/
function header(path,id) {
  const st=lstatSync(path,{bigint:true})
  if (!st.isFile() || st.nlink!==1n || realpathSync.native(path)!==path) return
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const opened=fstatSync(fd,{bigint:true})
    if (st.dev!==opened.dev || st.ino!==opened.ino || opened.nlink!==1n || !opened.isFile()) return
    const buf=Buffer.alloc(4096)
    for (let i=0;i<buf.length;i++) {
      if (!readSync(fd,buf,i,1,null)) return
      if (buf[i]!==10) continue
      const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,i)))
      if (value?.type==='session' && value.version===3 && value.id===id && nativeId(id) &&
          typeof value.timestamp==='string' && Number.isFinite(Date.parse(value.timestamp)) && validDirectory(value.cwd))
        return {cwd:value.cwd,key:hashOf(id),at:Number(opened.mtimeMs)}
      return
    }
  } finally { closeSync(fd) }
}

export function piHeaders(root,flat,onItem) {
  let skipped=0,files=0,entries=0,truncated=false
  function visit(folder,subdirs) {
    if (realpathSync.native(folder)!==folder || !lstatSync(folder).isDirectory()) return
    const dir=opendirSync(folder)
    try {
      for (let item; !truncated && (item=dir.readSync());) {
        if (++entries>5000 || files>=300) {truncated=true;break}
        try {
          if (subdirs && item.isDirectory() && /^--.*--$/u.test(item.name)) visit(join(folder,item.name),false)
          if (subdirs || !item.isFile()) continue
          const [,id]=pattern.exec(item.name) || []
          if (!id) continue
          files++
          const row=header(join(folder,item.name),id)
          if (row) onItem(row)
          else skipped++
        } catch { skipped++ }
      }
    } finally { dir.closeSync() }
  }
  visit(root,!flat)
  return {skipped,truncated}
}

if (parentPort && workerData?.kind==='pi') {
  const result=piHeaders(workerData.root,workerData.flat,row=>parentPort.postMessage({row}))
  parentPort.postMessage({...result,done:true})
}
