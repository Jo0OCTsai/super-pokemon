import { jobLimit, missionJob } from './mission-ledger.mjs'
import { EnvironmentMonitor, prepareExecution } from './environments.mjs'
import { forJob } from './environment-ledger.mjs'
import { runSessionJob } from './session-worker.mjs'
import { managed } from './session-ledger.mjs'
import { check, configAt, clean, redact } from './common.mjs'
import { launchSpec, protocolFor } from './harness.mjs'
import { runProcess, ExecutionTimeout } from './process.mjs'
import { activityBuffer, currentRun } from './activity.mjs'
import { recordResult } from './store.mjs'
import { TargetChanged } from './transport.mjs'
import { authorizedPlan, claim, settle, beginDispatch, reviewTarget } from './jobs.mjs'
import { contextFor, buildPrompt } from './memory.mjs'
import { RunnerSync } from './runner-sync.mjs'
import { prepareTool } from './tools.mjs'
import { recordExecution } from './tool-registry.mjs'

export { runProcess, ExecutionTimeout, childEnvironment } from './process.mjs'
export { adapter, availability, launchSpec, advisorySpec } from './harness.mjs'
export { quote } from './transport.mjs'

export class Workers {
  active = new Map()
  closing = false
  constructor(store, runner = runProcess, runnerRpc) {
    this.store = store
    this.runner = runner
    this.remote = new RunnerSync(store,runnerRpc)
    this.environments = new EnvironmentMonitor(store)
  }
  tick(blocked = false) {
    const store = this.store
    for (const [id, worker] of this.active) {
      if (store.job(id).stop && !store.one('SELECT 1 FROM runner_runs WHERE job=?',id)) worker.abort.abort(new Error('用户已取消'))
    }
    this.remote.tick(this.active)
    if (!this.closing) this.environments.tick(blocked)
    if (this.closing || blocked || !store.one("SELECT 1 FROM jobs WHERE status='queued' LIMIT 1")) return
    while (this.active.size < store.config.parallel) {
      const job = claim(store)
      if (!job) return
      const abort = new AbortController()
      const task = this.work(job, abort.signal).finally(() => {
        // Reapproval can start a new check while the old pipes are closing.
        if (this.active.get(job.id)?.task === task) this.active.delete(job.id)
      })
      task.catch(()=>console.error('[值守] 任务 #' + job.id + ' 未能保存执行状态，已保留占用，请检查数据库并重启后台'))
      this.active.set(job.id, { abort, task })
    }
  }
  async work(job, signal) {
    const store = this.store
    const events = activityBuffer(store,job.runId)
    const save = write => recordResult(write, () => this.closing)
    if (job.environment) {
      try { await prepareExecution(store,job,signal) }
      catch (error) {
        events.close()
        return save(()=>settle(store,job.id,'failed','',error.message,null,'not_sent'))
      }
    }
    if (managed(job)) return runSessionJob(store,job,signal,events,save,this.remote)
    let observation, result, failure, issue, evidence, sent = false, reviewed = false, tool, toolIssue
    try {
      signal.throwIfAborted()
      const {space, sources, payload} = store.read(() => {
        const space = forJob(store,job)
        try { return { space, ...contextFor(store, space, job.prompt) } }
        catch (error) {
          if (space.transfer) throw new TargetChanged('交接材料或来源已变化，未发送任务，请重新核对。')
          throw error
        }
      })
      const prepared = authorizedPlan(store, job, space, payload.items)
      if (!prepared) return save(() => reviewTarget(store, job))
      const input = buildPrompt(job,space,payload)
      if (space.runner) return this.remote.start(job,space,prepared,sources,input,signal)
      check(!store.demo || this.runner!==runProcess,'演示禁止启动真实程序')
      let spec = store.demo && job.environment ? {protocol:protocolFor(store.config,job.agent,space),simulatedCopy:true} :
        space.environmentMode==='docker' && !store.demo ?
        (await (await import('./managed-docker.mjs')).managedLaunch(store,job,space,input,signal)).launch :
        launchSpec(store.config, space, job.agent, input)
      const simulated = this.runner !== runProcess
      tool=JSON.parse(prepared).tool
      const deadline=Date.now()+jobLimit(store,job)*1000
      if (tool && !simulated) {
        try {
          spec=await prepareTool(store,tool,spec,AbortSignal.any([signal,AbortSignal.timeout(deadline-Date.now())]))
        } catch {
          throw new TargetChanged('AI 工具、账号或模型未能重新核实。未发送任务，请在 AI 工具中检查后重新确认。')
        }
      }
      if (missionJob(job) && store.one("SELECT 1 FROM step_attempts WHERE job=? AND kind='test'",job.id)) {
        if (!simulated) spec.observeExit=(code,out)=>{ observation={exitCode:code,output:clean(redact(out),4000)} }
      }
      if (!simulated) spec.onIssue=value=>{toolIssue=value}
      const beforeSend = (containerId, checkWindow) => {
        sent = store.tx(() => {
          signal.throwIfAborted()
          if (!simulated && !store.demo) {
            try { store.config = configAt(store.home) }
            catch { throw new TargetChanged('执行配置不可读，未发送任务，请检查配置后重新确认') }
          }
          const allowed = beginDispatch(store, job, sources, containerId, prepared, { simulated })
          if (allowed) checkWindow?.()
          return allowed
        })
        reviewed = !sent
        check(sent, '任务配置已变化，请重新确认')
      }
      // Injected one-shot runners receive the task on invocation. The real
      // transport runs its input-free checks before it commits this marker.
      if (simulated) beforeSend()
      if (store.demo && missionJob(job)) {
        const {runMissionDemo}=await import('./mission-demo.mjs')
        result=await runMissionDemo(store,job,signal,events.push,value=>{ observation=value })
      } else result = await this.runner(spec, { agent:job.agent, timeoutMs:tool?Math.max(0,deadline-Date.now()):jobLimit(store,job) * 1000, signal,
        beforeSend:simulated ? undefined : beforeSend, onEvent:events.push })
      check(typeof result === 'string' && result.trim(), '未收到有效的执行结果')
    } catch (error) {
      if (reviewed) return
      if (!sent && error instanceof TargetChanged) return save(() => reviewTarget(store, job, error.message))
      failure = error?.message || '无法启动'
      evidence = !sent ? 'not_sent' : this.runner === runProcess || store.demo ? error?.evidence : null
      if (error instanceof ExecutionTimeout) issue = 'timeout'
    }
    const interrupted = this.closing && signal.aborted && evidence !== 'target_exit' && evidence !== 'local_exit'
    const status = !failure ? 'succeeded' : interrupted ? 'interrupted' : 'failed'
    const flush = events.close()
    return save(() => store.tx(() => {
      if (currentRun(store,job.id) !== job.runId) return
      flush()
      if (observation) store.run('UPDATE step_attempts SET observation=? WHERE job=? AND run_id=?',
        JSON.stringify(observation),job.id,job.runId)
      const settled=settle(store, job.id, status, result, failure, issue || (failure && toolIssue) || null, evidence)
      if (tool && sent && this.runner===runProcess) {
        const outcome=store.job(job.id).status
        if (outcome==='succeeded' || outcome==='failed')
          recordExecution(store,tool,outcome==='succeeded'?'verified':toolIssue || 'unknown','task',job.runId)
      }
      return settled
    }))
  }
  async close() {
    this.closing = true
    for (const worker of this.active.values()) worker.abort.abort(new Error('后台退出，请检查任务现场'))
    await Promise.allSettled([this.environments.close(),this.remote.close(),...[...this.active.values()].map(w => w.task)])
  }
}
