import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import { delimiter, isAbsolute } from 'node:path'
import { check, configAt } from './common.mjs'
import { directoryIdentity, launchSpec } from './harness.mjs'
import { createStream, cleanAnswer } from './protocol.mjs'
import { activityBuffer, currentRun } from './activity.mjs'
import { recordResult } from './store.mjs'
import { prepareDocker, TargetChanged } from './transport.mjs'
import { authorizedPlan, claim, settle, beginDispatch, reviewTarget } from './jobs.mjs'
import { contextFor, buildPrompt } from './memory.mjs'

export { adapter, availability, launchSpec, advisorySpec } from './harness.mjs'
export { quote } from './transport.mjs'
export class ExecutionTimeout extends Error {}

// Only expose variables used by the selected local client. No shell expansion.
const baseKeys = /^(HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_\w+|TZ|TERM|COLORTERM|XDG_\w+|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_(DIR|FILE)|NODE_EXTRA_CA_CERTS|SYSTEMROOT|USERPROFILE|PATHEXT)$/i
const providers = {
  codex:/^(CODEX_|OPENAI_|AZURE_OPENAI_)/, claude:/^(CLAUDE_|ANTHROPIC_|DISABLE_TELEMETRY$)/,
  pi:/^(PI_|OPENAI_|AZURE_OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_|MISTRAL_|DEEPSEEK_|GROQ_|XAI_|OPENROUTER_|ZAI_|KIMI_)/,
  qoder:/^QODER_/, zcode:/^(ZCODE_|ZAI_|GLM_)/,
  dsh:/^(DSH_|DEEPSEEK_)/, ssh:/^SSH_AUTH_SOCK$/, docker:/^DOCKER_(HOST|CONTEXT|CONFIG)$/,
}
export function childEnvironment(spec, source = process.env) {
  const env = {}
  const allow = providers[spec.runtime]
  const client = spec.runtime === 'ssh' || spec.runtime === 'docker'
  const base = client ? /^(HOME|USER|LOGNAME|LANG|LC_ALL|LC_CTYPE|LC_MESSAGES|TMPDIR)$/ : baseKeys
  for (const [key,value] of Object.entries(source)) {
    if (base.test(key) || allow?.test(key) || (!client && spec.passEnv?.includes(key))) env[key] = value
  }
  env.PATH = (source.PATH || '').split(delimiter).filter(isAbsolute).join(delimiter) || '/usr/bin:/bin'
  return { ...env, ...spec.env, NO_COLOR:'1' }
}
function diagnostic(err, agent, code, signal) {
  const text = err.replace(/\u001b\[[0-9;]*m/g, '')
  if (/not found|no such file|executable file/i.test(text)) return '目标环境找不到程序或目录，请检查 ' + agent + '、工作目录和 PATH'
  if (/Permission denied|host key verification failed/i.test(text)) return '连接或访问被拒绝，请先在终端核对主机和权限'
  if (/unauthorized|authentication|login|authenticat|API[ _-]?key|401\b/i.test(text)) return '请检查目标环境的 ' + agent + ' 登录状态或 API 凭据'
  if (/container.*not running|no such container|docker daemon/i.test(text)) return '请检查 Docker 服务以及目标容器是否运行'
  // Raw stderr can include task text, arguments, and credentials.
  return agent + ' 退出 ' + (code ?? signal ?? '异常')
}

export async function runProcess(spec, { agent, timeoutMs, signal, spawnChild = spawn, beforeSend, onEvent }) {
  const deadline = Date.now() + timeoutMs
  if (spec.docker) {
    spec = await prepareDocker(spec, probe => runChild({ ...probe, input:'', probe:true },
      { agent:'docker', signal, spawnChild, deadline:Math.min(Date.now()+16000,deadline) }))
  }
  return runChild(spec, { agent, signal, spawnChild, beforeSend, deadline, onEvent })
}

// A child can outlive its leader and close its pipes. On normal completion
// only observe the group. On cancellation also finish stopping it.
async function groupExited(pid, terminate) {
  try {
    process.kill(-pid, terminate ? 'SIGKILL' : 0)
    for (let attempt=0; attempt<20; attempt++) {
      await delay(25)
      process.kill(-pid, 0)
    }
  } catch (error) { return error.code === 'ESRCH' }
  return false
}

function runChild(spec, { agent, deadline, signal, spawnChild, beforeSend, onEvent }) {
  return new Promise((resolve, reject) => {
    const { gate } = spec
    const marker = gate && '\n' + gate + ':'
    let sent = false, exitStatus
    const timeoutError = () => new ExecutionTimeout(!sent || spec.probe ?
      '检查执行环境超时，未发送任务' : gate ? '任务超时，已停止本机连接' : '任务超时，已停止本机执行进程')
    function checkWindow() {
      signal.throwIfAborted()
      if (spec.cwdIdentity && directoryIdentity(spec.cwd) !== spec.cwdIdentity)
        throw new TargetChanged('本机工作目录已被替换，未发送任务，请重新核对')
      if (Date.now() >= deadline) throw timeoutError()
    }
    function permit() {
      // The synchronous DB lock, config reload and excerpt checks can take
      // longer than the remaining budget. Timers cannot fire in that window.
      checkWindow()
      beforeSend?.(spec.containerId, checkWindow)
      checkWindow()
      sent = true
    }
    checkWindow()
    const stream = spec.protocol && spec.protocol !== 'text'
      ? createStream(spec.protocol,{root:spec.cwd || spec.root,onEvent}) : null
    const childEnv = childEnvironment(spec)
    const group = process.platform !== 'win32'
    if (!gate) permit()
    const proc = spawnChild(spec.bin, spec.args, {
      cwd: spec.cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: group,
    })
    let error, escalator, done = false, exitedBeforeCancel = false, count = 0, out = '', err = ''
    const decoder = new StringDecoder('utf8')
    function kill(sig) {
      if (!proc.pid) return
      try { if (group) process.kill(-proc.pid, sig); else proc.kill(sig) }
      catch { try { proc.kill(sig) } catch { /* already gone */ } }
    }
    function stop(reason) {
      if (error || done) return
      error = reason
      kill('SIGTERM')
      escalator = setTimeout(() => {
        kill('SIGKILL')
        proc.stdout.destroy()
        proc.stderr.destroy()
      }, 2500)
    }
    const cancel = () => {
      exitedBeforeCancel = !gate && !spec.probe && proc.exitCode != null && !proc.signalCode
      stop(signal.reason || new Error('用户已取消'))
    }
    signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(() => stop(timeoutError()), Math.max(0, deadline - Date.now()))
    proc.on('error', e => {
      stop(new Error(e.code === 'ENOENT' ? '找不到 ' + spec.bin + '，请安装或检查 PATH' : '进程启动失败 ' + (e.code || e.name)))
    })
    const pipeError = () => stop(new Error('执行进程通信异常'))
    proc.stdout.on('error', pipeError)
    proc.stderr.on('error', pipeError)
    let outputError
    function rejectOutput(reason) {
      outputError = reason
      stop(reason)
    }
    proc.stdout.on('data', buf => {
      // The OS can deliver the final bytes after a simultaneous cancellation.
      // Drain them within the same caps. Only positive exit evidence can win.
      if (outputError || (error && !(error === signal.reason && (exitedBeforeCancel || (gate && sent))))) return
      if (stream) {
        // Only the permitted agent's stdout enters the adapter. No amount of
        // stdout (including a final response) can satisfy the stderr gate.
        if (!sent) return stop(new Error('放行前收到意外输出，未发送任务'))
        try { stream.write(buf) }
        catch (e) { rejectOutput(e) }
        return
      }
      count += buf.length
      if (count <= (spec.probe ? 4096 : 2000000)) out += decoder.write(buf)
      else rejectOutput(new Error(spec.probe ? '执行环境检查返回的数据过长，未发送任务' : '输出超过 2 MB，已停止接收。请缩小任务范围。'))
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', data => {
      const chunk = err + data
      err = chunk.slice(-8192)
      if (!gate) return
      // Protocol lines can span chunks. A report has to be unique, follow
      // permission, and be the last stderr bytes, even after log truncation.
      if (exitStatus !== undefined) { exitStatus = null; return }
      const start = chunk.indexOf(marker)
      if (start < 0) return
      const line = chunk.slice(start + marker.length)
      if (!line.includes('\n') && line.length < 10) return
      if (sent) {
        const value = /^exit:(0|[1-9]\d{0,2})\n$/.exec(line)
        exitStatus = value && Number(value[1]) <= 255 ? Number(value[1]) : null
        return
      }
      if (error) return
      if (line !== 'ready\n' || proc.exitCode != null || proc.signalCode != null)
        return stop(new Error('目标就绪协议异常，未发送任务'))
      err = ''
      try {
        permit()
        proc.stdin.end(gate + '\n' + spec.input + gate + ':end')
      } catch (e) { stop(e) }
    })
    proc.once('close', async (code, sig) => {
      done = true
      signal.removeEventListener('abort', cancel)
      clearTimeout(timeout)
      clearTimeout(escalator)
      const local = !gate && !spec.probe
      const checkGroup = group && proc.pid && (local || error)
      const stopped = !checkGroup || await groupExited(proc.pid, !!error)
      if (local && !stopped) {
        const Failure = error instanceof ExecutionTimeout ? ExecutionTimeout : Error
        return reject(Object.assign(new Failure('未能确认本机进程组已停止'), { evidence:'unknown' }))
      }
      const report = gate && sent && code === 0 && !sig && Number.isInteger(exitStatus)
      let result, streamError
      if (stream && sent && !outputError) {
        try { result = stream.end() }
        catch (e) { streamError = e }
      }
      // An abort can arrive after exit while the stdio pipes are still
      // draining. Keep positive evidence, but never treat a signal as proof.
      if (error && !((report || exitedBeforeCancel) && error === signal.reason)) {
        if (report) error.evidence = 'target_exit'
        return reject(error)
      }
      if (outputError) {
        if (report) outputError.evidence = 'target_exit'
        return reject(outputError)
      }
      if (gate) {
        if (!sent && (code === 121 || code === 122))
          return reject(new Error(code === 121 ? '工作目录不可用，请核对目标环境中的实际绝对路径' : '目标环境找不到 Agent，请检查 PATH'))
        if (code !== 0 || !sent) return reject(new Error(diagnostic(err, agent, code, sig)))
        if (!report) return reject(new Error('连接已结束，未收到目标退出状态'))
        code = exitStatus
      }
      if (!stream) {
        const output = out + decoder.end()
        result = spec.probe ? output.replace(/\n$/, '') : spec.protocol && !spec.advisory ? cleanAnswer(output) : output.trim()
      }
      if (code !== 0 || !result) {
        const unsupported = stream && /unknown (argument|option)|unexpected argument|unrecognized (argument|option)|invalid (flag|option)/i.test(err)
        const failure = new Error(unsupported ? '目标 CLI 不支持当前参数，请检查版本或将工作区设为文本模式。未自动重试。' :
          code !== 0 ? diagnostic(err, agent, code, sig) : streamError?.message || 'Agent 未返回内容，请检查凭据和执行方式')
        if (gate) failure.evidence = 'target_exit'
        else if (local && code != null && !sig) failure.evidence = 'local_exit'
        return reject(failure)
      }
      resolve(result.length > 48000 ? result.slice(0, 45000) + '\n…中间内容已截断…\n' + result.slice(-2700) : result)
    })
    proc.stdin.on('error', e => { if (gate || e.code !== 'EPIPE') pipeError() })
    if (!gate) proc.stdin.end(spec.input)
  })
}
export class Workers {
  active = new Map()
  closing = false
  constructor(store, runner = runProcess) { this.store = store; this.runner = runner }
  tick(blocked = false) {
    const store = this.store
    for (const [id, worker] of this.active) {
      if (store.job(id).stop) worker.abort.abort(new Error('用户已取消'))
    }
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
    let result, failure, issue, evidence, sent = false, reviewed = false
    try {
      signal.throwIfAborted()
      const {space, sources, payload} = store.read(() => {
        const space = store.requireSpace(job.space)
        return { space, ...contextFor(store, space, job.prompt) }
      })
      const prepared = authorizedPlan(store, job, space, payload.items)
      if (!prepared) return save(() => reviewTarget(store, job))
      const spec = launchSpec(store.config, space, job.agent, buildPrompt(job, space, payload))
      const simulated = this.runner !== runProcess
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
      result = await this.runner(spec, { agent:job.agent, timeoutMs:store.config.timeoutSeconds * 1000, signal,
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
      return settle(store, job.id, status, result, failure, issue, evidence)
    }))
  }
  async close() {
    this.closing = true
    for (const worker of this.active.values()) worker.abort.abort(new Error('后台退出，请检查任务现场'))
    await Promise.allSettled([...this.active.values()].map(w => w.task))
  }
}
