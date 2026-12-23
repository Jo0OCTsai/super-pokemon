import { spawn } from 'node:child_process'
import { sshCommand } from './transport.mjs'
import { destination, uuid } from './targets.mjs'
import { childEnvironment } from './process.mjs'
import { encode, frames, nextFrame } from './runner-wire.mjs'
import { fields, limits, requireRunner, RunnerError, runnerError, validateHello, validateReport } from './runner-contract.mjs'

// Each SSH invocation exchanges exactly one request with the existing socket
// listener. No user input is sent until both identity and admission match.
// Transport teardown only affects this short-lived client/bridge pair.
export async function runnerRpc(place,message,{signal,permit,beforeWrite,spawnChild=spawn,timeoutMs=limits.timeout}={}) {
  requireRunner(destination(place).runner,'identity')
  const channel = sshCommand(place.ssh,['spm-runner','bridge'])
  const child = spawnChild(channel.bin,channel.args,{env:childEnvironment(channel),shell:false,
    stdio:['pipe','pipe','ignore'],detached:true})
  const finished = new Promise(resolve=>child.once('close',(code,sig)=>resolve(code===0 && !sig)))
  let failure, awaitingAdmission = false
  const stop = (code='connection') => {
    failure ??= new RunnerError(code)
    if (child.pid && child.exitCode==null && !child.signalCode) {
      try { process.kill(-child.pid,'SIGKILL') } catch { child.kill('SIGKILL') }
    }
    child.stdin.destroy()
    child.stdout.destroy()
  }
  child.on('error',()=>stop())
  child.stdin.on('error',()=>stop())
  // A restored queue may be waiting for an existing ticket. Keep reading
  // that single bounded response on abort, but never grant a new permit.
  const cancel = () => { if (!awaitingAdmission) stop() }
  const timer = setTimeout(()=>stop('timeout'),Math.min(timeoutMs,limits.timeout))
  signal?.addEventListener('abort',cancel,{once:true})
  try {
    if (signal?.aborted) stop()
    const reader = frames(child.stdout,limits.response,3)
    const finish = async () => {
      requireRunner((await reader.next()).done)
      requireRunner(await finished,'connection')
      if (failure) throw failure
    }
    const response = async () => {
      const frame = await nextFrame(reader)
      if (frame.type!=='error') return frame
      // A refusal can return an approval to review. Demand the same
      // complete frame boundary and clean transport exit as for a page.
      if (!child.stdin.writableEnded) child.stdin.end()
      await finish()
      requireRunner(fields(frame,['type','code']) && typeof frame.code==='string')
      throw new RunnerError(frame.code)
    }
    const hello = validateHello(await nextFrame(reader),place)
    beforeWrite?.()
    const request = encode(message,limits.request)
    if (message.op==='start' || message.op==='control') {
      requireRunner(!failure && !signal?.aborted && !child.stdin.destroyed,'connection')
      awaitingAdmission = message.op==='start'
      child.stdin.write(request)
    } else child.stdin.end(request)
    let frame = await response()
    if (message.op==='start' || message.op==='lookup') {
      requireRunner(fields(frame,['type','runId','fingerprint','ticket','report']) &&
        (frame.type==='existing' || (message.op==='start' && frame.type==='ready')) && frame.runId===message.runId &&
        frame.fingerprint===message.fingerprint && uuid(frame.ticket),'conflict')
      if (frame.type==='existing') {
        try { validateReport(frame.report,message.target) }
        catch { throw new RunnerError('inconsistent') }
      } else validateReport(frame.report,message.target)
      if (message.op==='start') {
        awaitingAdmission = false
        if (frame.type==='ready') requireRunner(!failure && !signal?.aborted && !child.stdin.destroyed,'connection')
        // A synchronous local transaction, including the cursor and ticket,
        // must complete before a single payload byte can leave the controller.
        const input = permit(hello,frame)
        if (frame.type==='ready') {
          child.stdin.end(encode({op:'permit',ticket:frame.ticket,input},limits.request))
          const reply = await response()
          requireRunner(fields(reply,['type','runId','fingerprint','ticket']) && reply.type==='registered' &&
            reply.ticket===frame.ticket && reply.runId===frame.runId && reply.fingerprint===frame.fingerprint,'conflict')
          frame = reply
        } else child.stdin.end()
      }
    } else if (message.op==='control') {
      const matches=()=>frame.runId===message.runId && frame.ticket===message.ticket &&
        frame.commandId===message.commandId && frame.commandHash===message.commandHash
      if (frame.type==='controlReady') {
        requireRunner(fields(frame,['type','runId','ticket','fingerprint','commandId','commandHash']) &&
          matches() && frame.fingerprint===message.fingerprint,'conflict')
        requireRunner(!failure && !signal?.aborted && !child.stdin.destroyed,'connection')
        const command=permit()
        child.stdin.end(encode({op:'deliver',command},limits.request))
        frame=await response()
      } else child.stdin.end()
      requireRunner(fields(frame,['type','runId','ticket','commandId','commandHash','status']) &&
        frame.type==='control' && matches() && ['received','accepted','written','unknown','rejected'].includes(frame.status),'conflict')
    } else if (message.op==='probe') {
      requireRunner(fields(frame,['type','report']) && frame.type==='probe')
      validateReport(frame.report,message.target)
    }
    await finish()
    return {hello,frame}
  } catch (e) {
    const error = failure ?? runnerError(e)
    stop()
    if (awaitingAdmission && ['connection','timeout','protocol','storage','missing'].includes(error.code))
      throw new RunnerError('lookup')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
  }
}
