import { jobLimit } from './mission-ledger.mjs'
import { check, now, which } from './common.mjs'
import { directoryIdentity } from './harness.mjs'
import { runProcess, ExecutionTimeout } from './process.mjs'
import { currentRun } from './activity.mjs'
import { beginDispatch, settle } from './jobs.mjs'
import { sessionDriver } from './session-driver.mjs'
import { sessionClientVersion, compatibleVersion, hashOf, hostBinding, resumeArgs, sessionSpec } from './session-spec.mjs'
import { activeScope, controlGuard, projectInteraction, takeControl, turnInput } from './session-ledger.mjs'
import { SessionError, SessionDeclined } from './session-wire.mjs'
import { demoSession } from './session-demo.mjs'
import { prepareTool } from './tools.mjs'
import { recordExecution, sameAccount, toolInstance } from './tool-registry.mjs'
import { readCodexAccount } from './tool-codex.mjs'

// Use the regular worker slot, admission gate, process group and settlement.
// An idle session owns neither a child nor a scheduler reservation.
export async function runSessionJob(store,job,signal,events,save,remote) {
  let sent=false,resumed=false,answer,failure,evidence,issue,tool,toolIssue
  const {runId}=job
  const deadline=now()+jobLimit(store,job)*1000
  try {
    const {s,t,space}=store.read(()=>activeScope(store,job,runId))
    const input=turnInput(store,job)
    if (space.runner) return remote.start(job,space,job.plan,[],input,signal)
    const session={sessionId:s.id,turnId:t.id,runId,nativeId:s.native_id,position:t.position}
    resumed=!!s.native_id
    const spec=sessionSpec(store.config,space,s.agent)
    let version=sessionClientVersion,binding=hashOf([s.scope,'demo']),launch
    if (!store.demo && space.environmentMode==='docker') {
      const {managedLaunch}=await import('./managed-docker.mjs')
      const result=await managedLaunch(store,job,space,input,signal,session,spec)
      ;({launch,version,binding}=result)
      if (s.binding && (s.binding!==binding || version!==s.version))
        throw new SessionError('托管环境、程序或原生历史已改变，未恢复会话')
    } else if (!store.demo) {
      const bin=check(which(space.toolPath || spec.bin),'找不到 Agent')
      launch={bin,args:resumeArgs(spec,session),cwd:space.root,cwdIdentity:directoryIdentity(space.root),runtime:spec.custom?'custom':s.agent,
        env:{SUPER_POKEMON_WORKER:'1',...spec.env},passEnv:spec.passEnv}
      if (space.tool) {
        tool=space.tool
        launch=await prepareTool(store,space.tool,launch,AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,deadline-now()))]))
        version=space.tool.version
      } else {
        const result=await runProcess({...launch,args:['--version'],probe:true,input:''},
          {agent:s.agent,timeoutMs:Math.max(1,Math.min(8000,deadline-now())),signal})
        version=result.match(/(?:^|[\s(])v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)(?=[\s)]|$)/m)?.[1]
      }
      if (!compatibleVersion(spec,version)) throw new SessionError('本机 Agent 版本不支持此双向协议，未发送消息')
      binding=hostBinding(space.root,bin,spec,version)
      if (s.binding && (s.binding!==binding || version!==s.version))
        throw new SessionError('程序、目录或版本已改变，未恢复会话。请核对原环境')
    }
    const target={...space,agent:s.agent,protocol:spec.protocol,custom:spec.custom,version,binding}
    const guard=cmd=>{
      signal.throwIfAborted()
      check(now()<deadline,'会话已超时')
      store.read(()=>controlGuard(store,job,runId,cmd))
    }
    const hooks={
      guard,
      save:state=>store.tx(()=>projectInteraction(store,job,state,target)),
      take:()=>store.one("SELECT 1 FROM session_commands WHERE run_id=? AND kind<>'prompt' AND delivery='queued' LIMIT 1",runId) ?
        takeControl(store,job,runId):undefined,
    }
    if (tool && s.agent==='codex') {
      hooks.checkAccount=async peer=>{
        const current=toolInstance(store,tool.instance)
        if (current.identity!==tool.identity || !sameAccount(tool,await readCodexAccount(peer,store,current,space.root))) {
          toolIssue='unknown'
          throw new SessionError('AI 工具或账号已变化，未读取原生线程或发送消息。请重新检查。')
        }
      }
    }
    if (tool) hooks.onIssue=state=>{toolIssue=state}
    if (launch?.supervision) hooks.beforeCommand=()=>launch.supervision.checkDialog(signal)
    const beforeSend=(containerId,checkWindow)=>{
      sent=store.tx(()=>{
        guard()
        const allowed=beginDispatch(store,job,[],containerId,job.plan,{simulated:!!store.demo})
        checkWindow?.()
        return allowed
      })
      check(sent,'会话授权已改变')
    }
    if (store.demo) {
      beforeSend()
      answer=await demoSession(store,session,target,input,hooks,events.push,signal,deadline)
    } else {
      const timeoutMs=Math.max(1,deadline-now())
      const dialog=sessionDriver(session,target,input,hooks,timeoutMs)
      answer=await runProcess({...launch,dialog},
        {agent:s.agent,signal,timeoutMs,onEvent:events.push,beforeSend})
    }
  } catch (error) {
    if (tool && error instanceof SessionError && error.issue) toolIssue=error.issue
    evidence=!sent?'not_sent':store.demo?'local_exit':error?.evidence ?? 'unknown'
    if (error instanceof ExecutionTimeout) issue='timeout'
    if (error instanceof SessionDeclined) issue='declined'
    failure=issue==='timeout'?'本轮超过时间上限':error instanceof SessionError?error.message:
      sent?'会话协议异常或进程中断，请检查目标和原生历史。不会重发。':'目标、CLI 版本或权限检查失败，未发送消息'
  }
  const flush=events.close()
  return save(()=>store.tx(()=>{
    if (currentRun(store,job.id)!==runId) return
    flush()
    const status=answer?'succeeded':issue==='declined' || store.job(job.id).stop?'cancelled':signal.aborted?'interrupted':'failed'
    const result=settle(store,job.id,status,answer,failure,issue,evidence)
    if (tool && sent) {
      const outcome=store.job(job.id).status
      if (outcome==='succeeded') recordExecution(store,tool,'verified','session',runId,resumed)
      else if (outcome==='failed' && toolIssue) recordExecution(store,tool,toolIssue,'session')
    }
    return result
  }))
}
