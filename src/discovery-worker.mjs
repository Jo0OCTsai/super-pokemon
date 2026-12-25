import { Worker } from 'node:worker_threads'

// A slow filesystem must not block the scheduler, desktop or cancel button.
// A blocked OS call may outlive cancellation. Late messages are ignored.
export function discoverInWorker(data,signal,onUpdate,timeoutMs=8000) {
  signal.throwIfAborted()
  const name=['pi','claude'].includes(data.kind)?'discovery-local-headers':data.kind==='zcode'?'discovery-index':'discovery-files'
  const worker=new Worker(new URL('./'+name+'.mjs',import.meta.url),{
    env:{HOME:process.env.HOME},execArgv:[],workerData:data,
  })
  return new Promise((resolve,reject)=>{
    let closed=false
    const stop=(result,error)=>{
      if (closed) return
      closed=true
      clearTimeout(timer)
      signal.removeEventListener('abort',cancel)
      void worker.terminate()
      if (error) reject(error)
      else resolve(result)
    }
    const cancel=()=>stop(null,signal.reason)
    const timer=setTimeout(()=>stop({truncated:true,issue:'timeout'}),timeoutMs)
    signal.addEventListener('abort',cancel,{once:true})
    worker.on('message',update=>{
      if (closed) return
      if (update.done) return stop(update)
      try {onUpdate(update)} catch (error) {stop(null,error)}
    })
    worker.once('error',()=>stop({issue:'inaccessible'}))
    worker.once('exit',()=>stop({issue:'inaccessible'}))
  })
}
