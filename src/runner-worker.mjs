// This process owns one admission and its OS child. It has no SSH pipes.
// Restarting the socket listener never relaunches or adopts a PID.
import { readFileSync } from 'node:fs'
import { clean, now, redact } from './common.mjs'
import { agentActivity } from './agent-events.mjs'
import { ExecutionTimeout, runProcess } from './process.mjs'
import { readPolicy, RunnerStore } from './runner-store.mjs'
import { digest, limits, requireRunner, validateProof } from './runner-contract.mjs'
import { SessionDeclined } from './session-wire.mjs'
import { sessionDriver } from './session-driver.mjs'
import { supervisorHooks } from './runner-sessions.mjs'
import { executionPolicy } from './runner-environment-policy.mjs'
import { environmentRow } from './environment-ledger.mjs'
import { disk } from './environment-worker.mjs'
import { collectEnvironment, diskInput } from './environment-provider.mjs'
import { probeTarget, supervisedSpec } from './runner-runtime.mjs'

async function supervise(db,{id,fp,ticket,input}) {
  const row = db.take(id,fp,ticket)
  const request = JSON.parse(row.request)
  const {target} = request
  const deadline = row.registered + request.timeoutSeconds*1000
  const abort = new AbortController()
  const supervision = {}
  let permitted = false, cancelSeen = false, timedOut = false, lost = false
  let high = 0, pending = [], lastBeat = 0
  // Assign numbers before bounded buffering so a dropped prefix is visible.
  function observe(event) {
    const safe = agentActivity(event)
    if (!safe) return
    pending.push({seq:++high,event:JSON.stringify(safe)})
    if (pending.length>limits.retained) pending.splice(0,limits.retained/4)
  }
  function live(r = db.one('SELECT phase,cancel FROM runs WHERE id=? AND ticket=? AND fingerprint=?',id,ticket,fp)) {
    requireRunner(r && ['starting','running'].includes(r.phase),'inconsistent')
    if (r.cancel) {
      cancelSeen = true
      abort.abort(new Error('已请求停止'))
    }
    if (now()>=deadline && !abort.signal.aborted) {
      timedOut = true
      abort.abort(new ExecutionTimeout())
    }
  }
  function flush() {
    const current = db.lookup(id,fp,ticket)
    requireRunner(current && ['starting','running'].includes(current.phase) &&
      current.supervisor===process.pid && current.high<=high,'inconsistent')
    let first = current.first
    if (pending.length) {
      const insert = db.db.prepare('INSERT INTO activities VALUES(?,?,?)')
      for (const {seq,event} of pending) insert.run(id,seq,event)
      // Preserve older batches. Only an actual buffer overflow or the
      // configured retention window may advance the retained prefix.
      if (pending[0].seq>current.high+1) first = pending[0].seq
      first = Math.max(first,high-limits.retained+1)
      db.run('DELETE FROM activities WHERE id=? AND seq<?',id,first)
    }
    db.run('UPDATE runs SET first=?,high=?,heartbeat=? WHERE id=?',first,high,now(),id)
    if (pending.length) db.checkpoint(id)
  }
  function tick() {
    try {
      live()
      if (pending.length || now()-lastBeat>=1000) {
        db.tx(flush)
        pending = []
        lastBeat = now()
      }
    } catch {
      lost = true
      abort.abort(new Error('无法记录进程状态'))
    }
  }
  const timer = setInterval(tick,150)
  let answer, proof, failure, testOutput=null
  try {
    requireRunner(typeof input==='string' && Buffer.byteLength(input)<=limits.input && digest(input)===request.inputHash)
    live()
    abort.signal.throwIfAborted()
    // Recheck after hand-off, including the binary, directory/device, Docker
    // engine, start time, mount digest and node-side policy.
    const policy=executionPolicy(db,target,id)
    const prepared = await probeTarget(policy,target,abort.signal,db.home,request.session)
    requireRunner(digest(prepared.report)===digest(JSON.parse(row.report)),'inconsistent')
    const spec = supervisedSpec(target,prepared,input,supervision)
    if (target.receipt) {
      const e=db.tx(()=>environmentRow(db,target.environment))
      await disk('verifyInput',diskInput(db,e))
      if (target.verification) {
        requireRunner(!request.session && target.protocol==='text' && input==='super-pokemon controlled verification','command')
        spec.observeExit=(_,out)=>{ testOutput=clean(redact(out),4000) }
      }
    }
    if (request.session) {
      requireRunner(prepared.sessionBinding===row.session_binding,'session')
      const hooks=supervisorHooks(db,row,r=>{
        // Never invoke the abort listener from inside a database write. It
        // may need its own transaction to revoke pending permissions.
        if (r.cancel) cancelSeen=true
        if (now()>=deadline) timedOut=true
        requireRunner(!r.cancel && !timedOut,'withdrawn')
        abort.signal.throwIfAborted()
        requireRunner(digest(readPolicy(db.home))===digest(db.policy),'policy')
        supervision.checkHost?.()
      })
      if (target.container) hooks.beforeCommand=()=>supervision.checkDialog(abort.signal)
      spec.dialog=sessionDriver({...request.session,runId:id},{...target,protocol:prepared.spec.protocol},
        input,hooks,Math.max(1,deadline-now()))
    }
    const starting = () => {
      const current = db.lookup(id,fp,ticket)
      requireRunner(current?.phase==='starting' && current.supervisor===process.pid,'conflict')
      return current
    }
    const started = () => {
      db.run("UPDATE runs SET phase='running',started=?,heartbeat=?,pid=? WHERE id=?",now(),now(),supervision.pid,id)
      db.checkpoint(id)
    }
    if (!target.container) supervision.started = () => db.tx(()=>{ starting(); started() })
    const beforeSend = (_,checkWindow) => {
      // The write lock can take seconds. Recheck cancellation, ownership,
      // policy and deadline *after* acquiring it, immediately before launch.
      db.tx(()=>{
        live(starting())
        abort.signal.throwIfAborted()
        requireRunner(digest(readPolicy(db.home))===digest(db.policy),'policy')
        supervision.checkHost?.()
        checkWindow()
        if (target.container) started()
        else db.run('UPDATE runs SET heartbeat=? WHERE id=?',now(),id)
      })
      permitted = true
    }
    answer = await runProcess(spec,{beforeSend,agent:target.agent,timeoutMs:Math.max(0,deadline-now()),
      signal:abort.signal,onEvent:observe})
  } catch (e) {
    timedOut ||= e instanceof ExecutionTimeout
    failure = timedOut ? 'timeout' : request.session && e instanceof SessionDeclined ? 'declined' : permitted ? 'execution' : 'changed'
  } finally { clearInterval(timer) }
  const outcome = answer ? 'succeeded' : (cancelSeen && !timedOut) || failure==='declined' ? 'cancelled' : 'failed'
  let exit = supervision.exit
  if (target.container && exit) {
    try { if (!await supervision.containerStopped()) exit = null }
    catch { exit = null }
  }
  if (!lost && (!permitted || exit)) {
    proof = validateProof({
      kind:!permitted ? 'not_started' : target.container ? 'container_group' : 'process_group',
      ...(!permitted ? {exitCode:null,signal:null} : exit),groupStopped:true,containerId:target.containerId,
      at:now(),outcome,issue:outcome==='failed' || failure==='declined'?failure:null,
    },target.containerId)
  }
  db.tx(()=>{
    flush()
    db.run('UPDATE runs SET phase=?,finished=?,proof=?,answer=? WHERE id=?',
      proof?'stopped':'unknown',proof?.at ?? null,proof?JSON.stringify(proof):null,
      proof?.outcome==='succeeded'?answer:null,id)
    if (proof && testOutput!=null) db.run('UPDATE runs SET test_output=? WHERE id=?',testOutput,id)
    if (request.session) db.run("UPDATE runs SET inbox='[]' WHERE id=?",id)
    db.checkpoint(id)
    db.finishEnvironment(row,!!proof)
    if (proof) db.prune()
  })
  if (proof && target.environment) {
    // The listener and SSH connection are not required for collection.
    // A restarted listener reconciles a durable collecting record.
    try {
      requireRunner(digest(readPolicy(db.home))===digest(db.policy),'policy')
      await collectEnvironment(db,target.environment)
    } catch { /* receipt remains on the node */ }
  }
}

try {
  const message = JSON.parse(readFileSync(0,'utf8'))
  const db = new RunnerStore(process.argv[2])
  try { await supervise(db,message) }
  finally { db.close() }
} catch {
  // A missing or inconsistent terminal record is deliberately inconclusive.
  process.exitCode = 1
}
