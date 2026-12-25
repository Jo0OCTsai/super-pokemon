import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import { delimiter, isAbsolute } from 'node:path'
import { directoryIdentity } from './harness.mjs'
import { createStream, cleanAnswer, modelIssue } from './protocol.mjs'
import { prepareDocker, TargetChanged } from './transport.mjs'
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
  if (spec.runtime==='docker') for (const name of spec.credentialRefs ?? []) {
    if (!source[name]) throw new Error('节点缺少授权的模型凭据，未发送任务')
    env[name]=source[name]
  }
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
async function groupExited(pid, terminate, dialog=false) {
  try {
    process.kill(-pid, terminate ? 'SIGKILL' : 0)
    // Interactive CLI helpers can still be flushing native history after
    // closing stdio. Observe them for up to 2.5s without releasing the slot.
    for (let attempt=0; attempt<(dialog?100:20); attempt++) {
      await delay(25)
      process.kill(-pid, 0)
    }
  } catch (error) { return error.code === 'ESRCH' }
  return false
}

function runChild(spec, { agent, deadline, signal, spawnChild, beforeSend, onEvent }) {
  return new Promise((resolve, reject) => {
    const { gate, supervision, dialog } = spec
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
    // A CLI may log a failed WebSocket fallback before an authoritative
    // provider error. Prefer the structured terminal event over stderr.
    let reportedIssue
    const stream = dialog ?? (spec.protocol && spec.protocol !== 'text'
      ? createStream(spec.protocol,{root:spec.cwd || spec.root,onEvent,onIssue:value=>{reportedIssue=value}}) : null)
    const childEnv = childEnvironment(spec, spec.isolated ? {} : process.env)
    const group = process.platform !== 'win32'
    if (!gate) permit()
    const proc = spawnChild(spec.bin, spec.args, {
      cwd: spec.cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: group,
    })
    if (supervision && !gate) proc.once('spawn',()=>{
      supervision.pid = proc.pid
      try { supervision.started() }
      catch { stop(new Error('无法记录执行进程')) }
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
      // A Runner can also signal a known group *inside* an existing
      // container. Leave the client alive briefly for the outer wait report.
      if (sent && supervision?.stopContainer) void supervision.stopContainer().catch(()=>{})
      else kill('SIGTERM')
      escalator = setTimeout(() => {
        kill('SIGKILL')
        proc.stdout.destroy()
        proc.stderr.destroy()
      }, 2500)
    }
    let grace,drain
    function startDialog() {
      dialog.start(proc.stdin,onEvent,()=>{
        proc.stdin.end()
        drain=setTimeout(()=>stop(new Error('会话结束后进程未退出，请检查现场')),5000)
      },stop)
    }
    const cancel = () => {
      if (sent && dialog?.interrupt()) {
        grace=setTimeout(()=>stop(signal.reason || new Error('本轮已中断')),1800)
        return
      }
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
      if (!sent) return stop(new Error('放行前收到意外输出，未发送任务'))
      if (stream) {
        try { stream.write(buf) }
        catch (e) { rejectOutput(e) }
        return
      }
      count += buf.length
      if (count <= (spec.probe ? spec.probeLimit ?? 4096 : 2000000)) out += decoder.write(buf)
      else rejectOutput(new Error(spec.probe ? '执行环境检查返回的数据过长，未发送任务' : '输出超过 2 MB，已停止接收。请缩小任务范围。'))
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', async data => {
      const chunk = err + data
      err = chunk.slice(-8192)
      if (!gate) return
      // Protocol lines can span chunks. A report has to be unique, follow
      // permission, and be the last stderr bytes, even after log truncation.
      if (exitStatus !== undefined) { exitStatus = null; return }
      const start = chunk.indexOf(marker)
      if (start < 0) return
      const line = chunk.slice(start + marker.length)
      if (!line.includes('\n') && line.length < (supervision?.stopContainer ? 48 : 10)) return
      if (sent) {
        const value = /^exit:(0|[1-9]\d{0,2})\n$/.exec(line)
        exitStatus = value && Number(value[1]) <= 255 ? Number(value[1]) : null
        return
      }
      if (error) return
      const groupReady = supervision?.stopContainer && /^ready:([1-9]\d{0,8}):(\d{1,20})\n$/.exec(line)
      if ((supervision?.stopContainer ? !groupReady || supervision.pid != null : line !== 'ready\n') ||
          proc.exitCode != null || proc.signalCode != null)
        return stop(new Error('目标就绪协议异常，未发送任务'))
      err = ''
      try {
        if (groupReady) {
          // Docker can restart the same ID between the probe and exec.
          // Recheck the boot with the new leader blocked on its input gate.
          supervision.pid = Number(groupReady[1])
          supervision.birth = groupReady[2]
          await supervision.checkContainer(signal)
          if (error || done) return
          if (proc.exitCode != null || proc.signalCode != null || proc.stdin.destroyed)
            return stop(new Error('目标就绪连接已结束，未发送任务'))
        }
        permit()
        if (dialog) {
          proc.stdin.write(gate+'\n')
          startDialog()
        } else proc.stdin.end(gate + '\n' + spec.input + gate + ':end')
      } catch (e) { stop(e) }
    })
    proc.once('close', async (code, sig) => {
      done = true
      signal.removeEventListener('abort', cancel)
      clearTimeout(timeout)
      clearTimeout(escalator)
      clearTimeout(grace)
      clearTimeout(drain)
      dialog?.dispose()
      const local = !gate && !spec.probe
      const checkGroup = group && proc.pid && (local || error)
      const stopped = !checkGroup || await groupExited(proc.pid, !!error, !!dialog)
      if (local && !stopped) {
        const Failure = error instanceof ExecutionTimeout ? ExecutionTimeout : Error
        return reject(Object.assign(new Failure('未能确认本机进程组已停止'), { evidence:'unknown' }))
      }
      const report = gate && sent && code === 0 && !sig && Number.isInteger(exitStatus)
      if (supervision) {
        if (local && group && proc.pid && stopped) supervision.exit = {exitCode:code,signal:sig ?? null}
        if (report) supervision.exit = {exitCode:exitStatus,signal:null}
      }
      if (supervision?.verifyGroup && sent) {
        let confirmed=false
        try { confirmed=report && await supervision.containerStopped() } catch { /* keep the reservation */ }
        if (!confirmed) return reject(Object.assign(new Error('未能核实托管容器内进程组已退出'),{evidence:'unknown'}))
      }
      let result, streamError
      if (stream && sent && !outputError) {
        try { result = stream.end() }
        catch (e) { streamError = e }
      }
      if (dialog && local && stopped && proc.pid) {
        for (const cause of [error,outputError,streamError]) if (cause) cause.evidence='local_exit'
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
      if (dialog && streamError) {
        if (gate) streamError.evidence='target_exit'
        return reject(streamError)
      }
      if (!stream) {
        const output = out + decoder.end()
        result = spec.probe ? output.replace(/\n$/, '') : spec.protocol && !spec.advisory ? cleanAnswer(output) : output.trim()
      }
      if (spec.observeExit && !sig && Number.isInteger(code) && sent && (report || (local && group && proc.pid && stopped))) {
        spec.observeExit(code,result)
        if (code===0 && !result) result='验证程序正常退出，无标准输出'
      }
      if (code !== 0 || !result && !(spec.probe && spec.allowEmpty)) {
        const cause=reportedIssue || modelIssue(err)
        if (cause) spec.onIssue?.(cause)
        const unsupported = stream && /unknown (argument|option)|unexpected argument|unrecognized (argument|option)|invalid (flag|option)/i.test(err)
        const failure = new Error(unsupported ? '目标 CLI 不支持当前参数，请检查版本或将工作区设为文本模式。未自动重试。' :
          code !== 0 ? diagnostic(err, agent, code, sig) : streamError?.message || 'Agent 未返回内容，请检查凭据和执行方式')
        if (gate) failure.evidence = 'target_exit'
        else if (local && (code != null && !sig || (dialog && stopped && proc.pid))) failure.evidence = 'local_exit'
        return reject(failure)
      }
      // Structured metadata probes have their own byte limit. Never insert
      // display truncation markers in a structured response.
      if (spec.probe) return resolve(result)
      resolve(result.length > 48000 ? result.slice(0, 45000) + '\n…中间内容已截断…\n' + result.slice(-2700) : result)
    })
    proc.stdin.on('error', e => { if (gate || e.code !== 'EPIPE') pipeError() })
    if (!gate && dialog) {
      try { startDialog() } catch (e) { stop(e) }
    } else if (!gate) proc.stdin.end(spec.input)
  })
}
