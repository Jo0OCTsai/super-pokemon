import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { createServer, createConnection } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from './common.mjs'
import { acquire } from './store.mjs'
import { sessionVersion } from './session-spec.mjs'
import { checkPrevious, prepareControl, receiveControl } from './runner-sessions.mjs'
import { serveHandoff } from './runner-handoffs.mjs'
import { serveEnvironment, nodeCollector } from './runner-environment-service.mjs'
import { executionPolicy, prepareAdmission } from './runner-environment-policy.mjs'
import { authorize, probeTarget } from './runner-runtime.mjs'
import { conflicts, readPolicy, runnerDirectory, RunnerStore } from './runner-store.mjs'
import { digest, fields, fingerprint, hash, limits, requireRunner, RunnerError, wire } from './runner-contract.mjs'
import { encode, frames, nextFrame } from './runner-wire.mjs'

function socketPath(home,required=false) {
  const path = join(home,'runner.sock')
  check(Buffer.byteLength(path)<=103,'Runner 数据目录过长，请使用较短的私有路径')
  const file = lstatSync(path,{throwIfNoEntry:false})
  check((!file && !required) || (file?.isSocket() && file.uid===process.getuid() && !(file.mode&0o077)),
    'Runner 私有套接字不可用或权限异常')
  return path
}

// The SSH account can be restricted to this fixed bridge. It neither opens
// the controller database nor accepts a path or a command from stdin.
export async function bridge(directory) {
  const path = socketPath(runnerDirectory(directory),true)
  const socket = createConnection({path,allowHalfOpen:true})
  const done = once(socket,'close')
  const stop = () => socket.destroy()
  process.stdin.on('error',stop)
  process.stdout.on('error',stop)
  socket.setTimeout(limits.timeout+2000,stop)
  process.stdin.pipe(socket)
  socket.pipe(process.stdout)
  socket.on('end',stop)
  try { await done }
  finally { process.stdin.unpipe(socket); process.stdin.pause(); socket.destroy() }
}

function launch(home,message) {
  const worker = fileURLToPath(new URL('./runner-worker.mjs',import.meta.url))
  const child = spawn(process.execPath,[worker,home],{stdio:['pipe','ignore','ignore'],detached:true})
  // If the handoff fails, the registration must stay reserved. There is no
  // retry of spawn on errors, timeouts, client disconnects or listener boot.
  child.on('error',()=>{})
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(message))
  child.unref()
}

export async function serveRunner(directory) {
  const db = new RunnerStore(directory)
  const {home,policy} = db
  const {node,instance,limit} = policy
  const boot = randomUUID()
  const pending = new Map(), connections = new Set()
  const server = createServer({allowHalfOpen:true},accept)
  let release, sweep, closeCollector, closing = false
  const operations=new Set()
  const checkPolicy=()=>requireRunner(!closing && digest(readPolicy(home))===digest(policy),'policy')
  function reserve(target,resource) {
    const candidate = db.tx(()=>db.available(target,resource))
    requireRunner(db.used()+pending.size<limit &&
      ![...pending.values()].some(p=>conflicts(p,candidate)),'capacity')
    return candidate
  }
  async function handle(socket,signal) {
    const reader = frames(socket,limits.request,2)
    const send = message => socket.write(encode(message,limits.response))
    const finish = message => socket.end(encode(message,limits.response))
    send({v:wire,node,instance,boot,limit,used:db.tx(()=>db.used())+pending.size})
    const {op,...message} = await nextFrame(reader)
    // The client half-closes after its last frame. Validate that boundary
    // before a query can acknowledge data, cancel a job or run a probe.
    if (op!=='start' && op!=='control') requireRunner((await reader.next()).done)
    if (op==='handoff') return finish(await serveHandoff(db,message,checkPolicy))
    if (op==='environment') {
      return finish(await serveEnvironment(db,message,checkPolicy))
    }
    if (op==='negotiate') {
      requireRunner(Array.isArray(message.versions) && message.versions.includes(sessionVersion),'sessions')
      const response={type:'sessions',version:sessionVersion}
      if (fields(message,['versions'])) return finish(response)
      // Optional, user-initiated capability check. No session, prompt, ticket
      // or resource reservation is created. Keep v1 probe replies unchanged.
      requireRunner(fields(message,['versions','target','adapter']) && hash(message.adapter))
      requireRunner(digest(readPolicy(home))===digest(policy),'policy')
      const {report}=await probeTarget(policy,message.target,signal,home,{adapter:message.adapter})
      return finish({...response,binding:report.binding})
    }
    if (op==='control') {
      const {existing,row,request}=prepareControl(db,message)
      if (existing) return finish(existing)
      requireRunner(digest(readPolicy(home))===digest(policy),'policy')
      const {report,sessionBinding}=await probeTarget(executionPolicy(db,request.target,request.runId),request.target,signal,home,request.session)
      requireRunner(digest(report)===digest(JSON.parse(row.report)) && sessionBinding===row.session_binding,'changed')
      signal.throwIfAborted()
      send({type:'controlReady',...message})
      const delivery=await nextFrame(reader)
      requireRunner(fields(delivery,['op','command']) && delivery.op==='deliver' && (await reader.next()).done)
      requireRunner(!closing && digest(readPolicy(home))===digest(policy),'policy')
      signal.throwIfAborted()
      return finish(receiveControl(db,message,delivery.command))
    }
    if (op==='query' || op==='cancel') {
      requireRunner(fields(message,['runId','fingerprint','ticket','after',...('since' in message?['since']:[])]) && hash(message.fingerprint))
      if (op==='cancel') {
        const p = pending.get(message.runId)
        if (p?.ticket===message.ticket && p.fp===message.fingerprint && message.after===0) p.cancel = true
      }
      return finish(db.page({...message,cancel:op==='cancel'}))
    }
    if (op==='probe') {
      requireRunner(fields(message,['target']))
      requireRunner(digest(readPolicy(home))===digest(policy),'policy')
      const {report} = await probeTarget(policy,message.target,signal,home)
      return finish({type:'probe',report})
    }
    requireRunner((op==='start' || op==='lookup') &&
      fields(message,['runId','approval','inputHash','timeoutSeconds','target','fingerprint',
        ...(message.target?.environment?['job']:[]),...('session' in message?['session']:[])]))
    const {fingerprint:fp,...request} = message
    const {runId,target} = request
    requireRunner(fingerprint(policy,request)===fp,'conflict')
    const previous = db.tx(()=>db.lookup(runId,fp))
    if (previous) {
      // The controller may itself have restored an earlier queued snapshot.
      // Return the original ticket, without another permit or payload.
      return finish({type:'existing',runId,fingerprint:fp,ticket:previous.ticket,report:JSON.parse(previous.report)})
    }
    // A restored controller may have lost its ticket. A lookup cannot
    // reserve a slot, start checks, accept a permit or launch anything.
    const other = pending.get(runId)
    if (other) throw new RunnerError(other.fp===fp?'registering':'conflict')
    requireRunner(op==='start','missing')
    requireRunner(digest(readPolicy(home))===digest(policy),'policy')
    const currentPolicy=executionPolicy(db,target)
    const {resource} = authorize(currentPolicy,target,request.session)
    const slot = {...reserve(target,resource),ticket:randomUUID(),fp}
    pending.set(runId,slot)
    let finishAdmission
    try {
      finishAdmission=await prepareAdmission(db,request,currentPolicy,signal)
      const {report,sessionBinding} = await probeTarget(currentPolicy,target,signal,home,request.session)
      if (request.session) db.tx(()=>checkPrevious(db,request,report,sessionBinding))
      signal.throwIfAborted()
      send({type:'ready',runId,fingerprint:fp,ticket:slot.ticket,report})
      const permit = await nextFrame(reader)
      requireRunner(fields(permit,['op','ticket','input']) && permit.op==='permit' && permit.ticket===slot.ticket &&
        typeof permit.input==='string' && permit.input && !permit.input.includes('\0') &&
        Buffer.byteLength(permit.input)<=limits.input && digest(permit.input)===request.inputHash,'conflict')
      requireRunner((await reader.next()).done)
      // New policy takes effect on restart. Never admit a job under a stale
      // policy while an administrator is changing permissions on this node.
      requireRunner(!closing && digest(readPolicy(home))===digest(policy),'policy')
      signal.throwIfAborted()
      // A concurrent cancel may have overtaken the permit. Consume the
      // ticket once with cancellation already committed before handoff.
      db.register(request,fp,slot.ticket,report,resource,slot.cancel,sessionBinding)
      launch(home,{id:runId,fp,ticket:slot.ticket,input:permit.input})
      finish({type:'registered',runId,fingerprint:fp,ticket:slot.ticket})
    } finally {
      pending.delete(runId)
      await finishAdmission?.()
    }
  }
  function accept(socket) {
    if (connections.size>=limits.connections || closing) return socket.destroy()
    const abort = new AbortController()
    const timer = setTimeout(()=>socket.destroy(),limits.timeout)
    const task = handle(socket,abort.signal).catch(e=>{
      if (!socket.destroyed && !socket.writableEnded)
        socket.end(encode({type:'error',code:e instanceof RunnerError ? e.code :
          e?.code==='ERR_SQLITE_ERROR' ? 'storage' : 'protocol'},limits.response))
    })
    connections.add(socket)
    operations.add(task)
    socket.task = task
    socket.on('error',()=>socket.destroy())
    socket.on('close',()=>{
      abort.abort()
      clearTimeout(timer)
      connections.delete(socket)
    })
    task.finally(()=>{ operations.delete(task); if (!socket.destroyed) socket.resume() })
  }
  try {
    release = check(acquire(db),'此目录的 Runner 正在运行')
    const path = socketPath(home)
    try { unlinkSync(path) } catch (e) { if (e.code!=='ENOENT') throw e }
    server.listen(path)
    await once(server,'listening')
    chmodSync(path,0o600)
    db.prune()
    closeCollector=nodeCollector(db,checkPolicy)
    sweep = setInterval(()=>{ try { db.prune() } catch { /* fail closed on the next registration */ } },60000)
  } catch (error) {
    server.close()
    release?.()
    db.close()
    throw error
  }
  return {
    node,instance,boot,limit,
    async close() {
      if (closing) return
      closing = true
      clearInterval(sweep)
      const stopped = new Promise(resolve=>server.close(resolve))
      const work = [...connections].map(s=>{s.destroy();return s.task})
      await Promise.allSettled([...work,...operations,stopped,closeCollector()])
      db.close()
      release()
    },
  }
}
