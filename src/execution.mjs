import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { delimiter, isAbsolute } from 'node:path'
import { agentIds, check, which, line, redact, folder } from './common.mjs'
import { claim, settle, saveInputs } from './jobs.mjs'
import { contextFor, buildPrompt } from './memory.mjs'

const zcodeBundle = '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs'
const zcodeProviders = '/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json'
export class ExecutionTimeout extends Error {}
export function adapter(config, id, { kind = 'local', mode = 'plan' } = {}) {
  const editable = mode === 'work'
  const sandbox = editable ? 'workspace-write' : 'read-only'
  const local = kind === 'local'
  const specs = {
    codex: { bin: 'codex', args: ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', sandbox, '--color', 'never', '-'] },
    claude: { bin: 'claude', args: ['-p', '--no-session-persistence', '--permission-mode', editable ? 'acceptEdits' : 'plan'] },
    pi: { bin: 'pi', args: ['-p', '--no-session', '--no-extensions', '--no-approve', '--tools',
      editable ? 'read,grep,find,ls,edit,write' : 'read,grep,find,ls'] },
    dsh: { bin: 'dsh', args: ['--profile', 'headless'], env: { DSH_PERMISSION_MODE: sandbox } },
    zcode: { bin: 'zcode', args: ['--mode', editable ? 'guarded' : 'plan', '--no-color', '--prompt'], argv: true },
    qoder: { bin: local && !which('qoder') && which('qodercli') ? 'qodercli' : 'qoder',
      args: ['--tools', 'Read', 'Grep', 'Glob', ...(editable ? ['Edit','Write'] : []),
        '-p', '--no-session-persistence', '--permission-mode', editable ? 'accept_edits' : 'default'] },
  }
  let spec = Object.hasOwn(config.agents, id) ? { bin: config.agents[id].bin, args: [...config.agents[id].args], custom: true } : specs[id]
  check(spec?.bin, 'Agent 未注册')
  if (id === 'zcode' && !spec.custom && local && !which('zcode') && existsSync(zcodeBundle)) {
    const env = existsSync(zcodeProviders) && !process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE
      ? { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: zcodeProviders } : {}
    const bin = which('node') ?? process.execPath
    if (bin === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
    spec = { ...spec, bin, args: [zcodeBundle, ...spec.args], env }
  }
  return spec
}
export function availability(store) {
  return Object.fromEntries(store.agents.map(id => {
    const spec = adapter(store.config, id)
    return [id, { path: which(spec.bin) ?? null, custom: Boolean(spec.custom), argv: Boolean(spec.argv) }]
  }))
}

// OpenSSH hands one command string to the remote login shell. Every static word is
// independently quoted. Prompts are sent via stdin, even to argv-only remote CLIs.
export const quote = arg => "'" + arg.replaceAll("'", "'\\''") + "'"
export function launchSpec(config, space, agent, prompt) {
  const { bin, args, env: extra, argv, custom } = adapter(config, agent, space)
  const env = { SUPER_POKEMON_WORKER: '1', ...extra }
  if (space.kind === 'local') {
    check(folder(space.root) === space.root, '工作目录已移动，请核对后再试')
    return { bin: which(bin) || bin, args: argv ? [...args, prompt] : args, input: argv ? '' : prompt,
      cwd: space.root, env, runtime: custom ? 'custom' : agent, passEnv: custom ? config.agents[agent].passEnv : undefined }
  }
  const words = argv ? ['sh', '-c', 'exec "$@" "$(cat)"', 'super-pokemon', bin, ...args] : [bin, ...args]
  const assignments = Object.entries(env).map(([key, value]) => key + '=' + value)
  if (space.kind === 'ssh') {
    check(/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]{0,200}$/.test(space.target), 'SSH 目标无效')
    const command = 'cd ' + quote(space.root) + ' && exec env ' + [...assignments, ...words].map(quote).join(' ')
    return { bin: which('ssh') || 'ssh', runtime: 'ssh', args: ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=15',
      '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '--', space.target, command], input: prompt }
  }
  check(space.kind === 'docker' && /^[a-zA-Z0-9][\w.-]{0,127}$/.test(space.target), '容器目标无效')
  return { bin: which('docker') || 'docker', runtime: 'docker', args: ['exec', '-i', '--workdir', space.root,
    ...assignments.flatMap(pair => ['--env', pair]), space.target, ...words], input: prompt }
}

// Planning, routing and bubble generation share the local analysis mode of each CLI.
export function advisorySpec(config, agent, root, prompt) {
  check(agentIds.includes(agent) && !Object.hasOwn(config.agents, agent), '请选择未被覆盖的内置 Agent')
  const spec=launchSpec(config,{kind:'local',root,mode:'plan'},agent,prompt)
  if(agent==='claude') spec.args.push('--tools','','--strict-mcp-config','--disable-slash-commands')
  if(agent==='pi') spec.args.splice(spec.args.indexOf('--tools'),2,'--no-tools','--no-skills','--no-context-files')
  if(agent==='qoder') spec.args.splice(1,3,'')
  return spec
}

// Only expose variables used by the selected local client. No shell expansion.
const baseKeys = /^(HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_\w+|TZ|TERM|COLORTERM|XDG_\w+|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_(DIR|FILE)|NODE_EXTRA_CA_CERTS|SYSTEMROOT|USERPROFILE|PATHEXT)$/i
const providers = {
  codex:/^(CODEX_|OPENAI_|AZURE_OPENAI_)/, claude:/^(CLAUDE_|ANTHROPIC_|DISABLE_TELEMETRY$)/,
  pi:/^(PI_|OPENAI_|AZURE_OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_|MISTRAL_|DEEPSEEK_|GROQ_|XAI_|OPENROUTER_|ZAI_|KIMI_)/,
  qoder:/^QODER_/, zcode:/^(ZCODE_|ZAI_|GLM_)/,
  dsh:/^(DSH_|DEEPSEEK_)/, ssh:/^SSH_AUTH_SOCK$/, docker:/^(DOCKER_|SSH_AUTH_SOCK$)/,
}
export function childEnvironment(spec, source = process.env) {
  const env = {}
  const allow = providers[spec.runtime]
  for (const [key,value] of Object.entries(source)) {
    if (baseKeys.test(key) || allow?.test(key) || spec.passEnv?.includes(key)) env[key] = value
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
  const last = text.trim().split('\n').filter(s => /\b(error|failed|denied|fatal|invalid)\b/i.test(s)).at(-1)
  // Never copy dsh reasoning or a complete CLI transcript into the event feed.
  return agent + ' 退出 ' + (code ?? signal ?? '异常') + (agent !== 'dsh' && last ? ' · ' + line(redact(last), 200) : '')
}
export async function runProcess(spec, { agent, timeoutMs, signal, spawnChild = spawn }) {
  // A Docker context may point to an unrelated server. Resolve it without sending
  // the task, and pin exec to the checked socket even if the context changes later.
  if (spec.runtime === 'docker' && spec.args[0] === 'exec') {
    const since = Date.now()
    const endpoint = (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) || await runProcess(
      { ...spec, args:['context','inspect','--format','{{.Endpoints.docker.Host}}'], input:'' },
      { agent:'docker', signal, timeoutMs:Math.min(timeoutMs,8000), spawnChild })
    check(/^unix:\/\/\/[^\r\n\x00]+$/u.test(endpoint),'只允许本地 Docker Unix 套接字，请检查 docker context 和 DOCKER_HOST')
    spec = { ...spec, args:['--host',endpoint,...spec.args], env:{...spec.env,DOCKER_HOST:endpoint,DOCKER_CONTEXT:''} }
    timeoutMs = Math.max(1,timeoutMs-(Date.now()-since))
  }
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const childEnv = childEnvironment(spec)
    const group = process.platform !== 'win32'
    const proc = spawnChild(spec.bin, spec.args, {
      cwd: spec.cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: group,
    })
    let error, escalator, done = false, count = 0, out = '', err = ''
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
    const cancel = () => stop(signal.reason || new Error('用户已取消'))
    signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(() => stop(new ExecutionTimeout('任务超时，已终止本地进程。远端执行状态请另行核对。')), timeoutMs)
    proc.on('error', e => {
      error = new Error(e.code === 'ENOENT' ? '找不到 ' + spec.bin + '，请安装或检查 PATH' : '进程启动失败 ' + (e.code || e.name))
    })
    proc.stdout.on('data', buf => {
      count += buf.length
      if (count <= 2000000) out += decoder.write(buf)
      else stop(new Error('输出超过 2 MB，已停止接收。请缩小任务范围。'))
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', data => { err = (err + data).slice(-8192) })
    proc.once('close', (code, sig) => {
      done = true
      signal.removeEventListener('abort', cancel)
      clearTimeout(timeout)
      clearTimeout(escalator)
      if (error) return reject(error)
      if (code !== 0) return reject(new Error(diagnostic(err, agent, code, sig)))
      const result = (out + decoder.end()).trim()
      if (!result) return reject(new Error('Agent 未返回内容，请检查凭据和执行方式'))
      resolve(result.length > 48000 ? result.slice(0, 45000) + '\n…中间内容已截断…\n' + result.slice(-2700) : result)
    })
    proc.stdin.on('error', e => { if (e.code !== 'EPIPE') stop(e) })
    proc.stdin.end(spec.input)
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
      const task = this.work(job, abort.signal).finally(() => this.active.delete(job.id))
      this.active.set(job.id, { abort, task })
    }
  }
  async work(job, signal) {
    const store = this.store
    let result, failure, issue
    try {
      const space = store.requireSpace(job.space)
      const { sources, payload } = contextFor(store, space, job.prompt)
      const spec = launchSpec(store.config, space, job.agent, buildPrompt(job, space, payload))
      saveInputs(store, job.id, sources)
      result = await this.runner(spec, { agent: job.agent, timeoutMs: store.config.timeoutSeconds * 1000, signal })
    } catch (error) {
      failure = error.message || '无法启动'
      if (error instanceof ExecutionTimeout) issue = 'timeout'
    }
    const status = this.closing && signal.aborted ? 'interrupted' : failure ? 'failed' : 'succeeded'
    settle(store, job.id, status, result, failure, issue)
  }
  async close() {
    this.closing = true
    for (const worker of this.active.values()) worker.abort.abort(new Error('后台退出，请检查任务现场'))
    await Promise.allSettled([...this.active.values()].map(w => w.task))
  }
}
