import { Projection } from './protocol.mjs'
import { CodexSession } from './session-codex.mjs'
import { AcpSession } from './session-acp.mjs'
import { ClaudeSession, PiSession } from './session-cli.mjs'
import { SessionPeer, SessionError, SessionDeclined, expect } from './session-wire.mjs'
import { Interaction, sessionAnswer } from './session-interaction.mjs'

// A driver owns one process/turn, including its control and output pipes.
// Context survives in the native history, not in an idle process pool.
export function sessionDriver(session,target,text,hooks,timeout) {
  const flow=new Interaction(session,target,hooks,Date.now()+timeout)
  const Adapter={codex:CodexSession,acp:AcpSession,pi:PiSession,claude:ClaudeSession}[target.protocol]
  expect(Adapter)
  let peer,adapter,timer,answer,failure,complete=false,disposed=false,fail
  function safe(error) {
    return error instanceof SessionError ? error : new SessionError('会话连接或状态异常，请检查目标、权限和原生历史')
  }
  function dispose() {
    disposed=true
    clearInterval(timer)
    peer?.dispose()
  }
  return {
    start(stdin,onEvent,finishPipe,stop) {
      const events=new Projection(target.root,onEvent,flow)
      fail=error=>{
        if (disposed || complete) return
        complete=true
        clearInterval(timer)
        failure=safe(error)
        try { flow.end() } catch { /* Job settlement invalidates open requests. */ }
        stop(failure)
      }
      const finish=(value,error)=>{
        if (disposed || complete) return
        if (flow.state.stage==='interrupting') return fail(new SessionError('本轮已中断'))
        answer=sessionAnswer(value)
        // A native cancel-only choice can end the turn. Give the server
        // its normal EOF shutdown to flush history, then report the refusal.
        if (error instanceof SessionDeclined) failure=error
        else if (error || !answer) return fail(error ?? new SessionError('Agent 未返回完整可见回答'))
        flow.end()
        complete=true
        clearInterval(timer)
        finishPipe()
      }
      const guard=async()=>{
        await hooks.beforeCommand?.()
        expect(!disposed && !complete && flow.state.stage==='ready')
        return ()=>{
          if (disposed || complete || !['ready','running'].includes(flow.state.stage)) return false
          hooks.guard()
          return true
        }
      }
      peer=new SessionPeer(target.protocol,stdin,{
        onEvent:frame=>{ if (!complete) adapter.event(frame) },
        onRequest:(id,method,p)=>!complete && adapter.request(id,method,p),
        onError:fail,
      })
      adapter=new Adapter({peer,flow,events,target,finish,guard,timeout,
        checkAccount:hooks.checkAccount,onIssue:hooks.onIssue})
      timer=setInterval(()=>flow.tick(adapter).catch(fail),100)
      Promise.resolve(adapter.run(text)).catch(fail)
    },
    write(bytes) {
      try { peer.write(bytes) }
      catch (e) { failure=safe(e); throw failure }
    },
    interrupt() {
      if (complete || !adapter || flow.state.stage!=='running') return false
      try {
        flow.interrupt()
        Promise.resolve(adapter.interrupt()).catch(fail)
        return true
      } catch { return false }
    },
    end() {
      try {
        peer?.end()
        if (failure) throw failure
        expect(complete && answer,'Agent 提前退出，无法确认本轮完成。请检查版本、凭据和原生会话')
        return answer
      } finally { dispose() }
    },
    dispose,
  }
}
