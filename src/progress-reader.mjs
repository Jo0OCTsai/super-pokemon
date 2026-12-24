// One lazy WAL reader per desktop. Even a multi-year report must not occupy
// the daemon event loop used for turn approvals, progress and cancellation.
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { Store } from './store.mjs'
import { line, redact, check } from './common.mjs'
import { regular } from './environment-fs.mjs'
import { trusted } from './environment-ledger.mjs'
import { progressQuery, progressHome } from './progress.mjs'
import { progressReport } from './progress-report.mjs'

const reads={progressHome,progressQuery,progressReport}
export const backgroundRead=action=>Object.hasOwn(reads,action)

export function progressReader(store) {
  let worker,timer,id=0
  const pending=new Map()
  function close() {
    clearTimeout(timer)
    const w=worker
    worker=null
    for (const r of pending.values()) r.reject(Error('本机工作记录查询中断，请重新查看'))
    pending.clear()
    return w?.terminate()
  }
  function start() {
    const path=join(store.home,'state.sqlite')
    const w=worker=new Worker(new URL(import.meta.url),{
      workerData:{progress:true,path,file:regular(path),instance:store.environmentInstance,demo:!!store.demo},
      execArgv:[],env:process.env.TZ?{TZ:process.env.TZ}:{},
    })
    const stopped=()=>{if (w===worker) void close()}
    w.once('error',stopped)
    w.once('exit',stopped)
    w.on('message',({id,result,error})=>{
      if (w!==worker) return
      const reply=pending.get(id)
      if (!reply) return
      pending.delete(id)
      if (error) reply.reject(Error(error))
      else reply.resolve(result)
      if (!pending.size) {
        w.unref()
        timer=setTimeout(close,45000)
        timer.unref()
      }
    })
  }
  async function read(action,data={}) {
    trusted()
    check(backgroundRead(action),'仅可读取本机工作记录')
    check(pending.size<12,'正在整理历史记录，请稍后再试')
    clearTimeout(timer)
    if (!worker) start()
    const n=++id
    return new Promise((resolve,reject)=>{
      worker.ref()
      pending.set(n,{resolve,reject})
      try {worker.postMessage({id:n,action,data})}
      catch {void close()}
    })
  }
  return {read,close}
}

if (!isMainThread && workerData?.progress && parentPort) {
  const {path,file,instance,demo}=workerData
  check(regular(path)===file,'数据库文件已变化')
  // Use existing Store read/transaction helpers without invoking its writer
  // constructor, bootstrap, migrations or configuration and tool discovery.
  const db=Object.create(Store.prototype)
  db.db=new DatabaseSync(path,{readOnly:true,timeout:1500,enableDoubleQuotedStringLiterals:false})
  db.demo=demo
  db.db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500')
  parentPort.on('message',({action,id,data})=>{
    try {
      check(backgroundRead(action) && regular(path)===file,'请重新打开工作台')
      const result=db.read(()=>{
        check(db.environmentInstance===instance,'控制机身份发生变化，请重新打开工作台')
        return reads[action](db,data)
      })
      parentPort.postMessage({id,result})
    } catch (error) {
      parentPort.postMessage({id,error:line(redact(error.message),260)})
    }
  })
  parentPort.once('close',()=>db.close())
}
