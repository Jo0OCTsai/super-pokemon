import { accessSync, constants, statSync } from 'node:fs'
import { agentIds, check, which, folder } from './common.mjs'
import { destination } from './targets.mjs'
import { transportSpec, TargetChanged } from './transport.mjs'
import { bundledRuntime } from './runtime.mjs'

// These are the capabilities exposed by this adapter, not a claim about an
// installed binary. Never probe a different node or replay a rejected command.
const streamArgs = {
  codex:['--json'],
  claude:['--output-format','stream-json','--verbose','--include-partial-messages'],
  pi:['--mode','json'],
  dsh:['--json'],
}
export function protocolFor(config, agent, space) {
  return !Object.hasOwn(config.agents,agent) && space?.output !== 'text' && Object.hasOwn(streamArgs,agent)
    ? agent : 'text'
}
export function capabilities(protocol) {
  const stream = Object.hasOwn(streamArgs,protocol)
  return { streaming:stream, structuredEvents:stream, toolEvents:stream, usage:stream,
    interactive:false, approvals:false, sessionResume:false, cancellation:true }
}

const zcodeBundle = '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs'
export const zcodeProgram = () => which('zcode') || (readable(zcodeBundle) ? zcodeBundle : null)
const zcodeProviders = '/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json'
function readable(path) {
  try {
    accessSync(path,constants.R_OK)
    return statSync(path).isFile()
  } catch { return false }
}
export function adapter(config, id, space = {}) {
  const { kind = 'local', mode = 'plan' } = space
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
  if (id === 'zcode' && !spec.custom && local && !which('zcode') && readable(zcodeBundle) &&
      (!bundledRuntime || which('node'))) {
    const env = readable(zcodeProviders) && !process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE
      ? { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: zcodeProviders } : {}
    const bin = which('node') ?? process.execPath
    if (bin === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
    spec = { ...spec, bin, args: [zcodeBundle, ...spec.args], env }
  }
  const protocol = protocolFor(config,id,space)
  if (protocol !== 'text') spec.args.splice(id === 'codex' ? 1 : spec.args.length, 0, ...streamArgs[protocol])
  return { ...spec, protocol, capabilities:capabilities(protocol) }
}
export function availability(store) {
  return Object.fromEntries(store.agents.map(id => {
    const spec = adapter(store.config, id)
    return [id, { path: which(spec.bin) ?? null, custom: Boolean(spec.custom), argv: Boolean(spec.argv),
      protocol:spec.protocol, capabilities:spec.capabilities }]
  }))
}

export function directoryIdentity(root) {
  try {
    if (folder(root) === root) {
      const { dev, ino } = statSync(root,{bigint:true})
      return dev + ':' + ino
    }
  } catch { /* unavailable while the dispatch is being prepared */ }
  throw new TargetChanged('本机工作目录已移动或不可用，未发送任务，请核对后再试')
}

export function launchSpec(config, space, agent, prompt) {
  const place = destination(space)
  check(!place.runner, 'Runner 任务只能通过已核对的服务派发')
  const { bin, args, env:extra, argv, custom, protocol } = adapter(config, agent, { ...space, ...place })
  const env = { SUPER_POKEMON_WORKER:'1', ...extra }
  if (place.kind === 'local') {
    return { protocol, bin:which(bin) || bin, args:argv ? [...args, prompt] : args, input:argv ? '' : prompt,
      cwd:place.root, cwdIdentity:directoryIdentity(place.root), env, runtime:custom ? 'custom' : agent,
      passEnv:custom ? config.agents[agent].passEnv : undefined }
  }
  return { ...transportSpec(place, [bin, ...args], env, prompt, argv), protocol, root:place.root }
}

// Planning, routing and bubble generation share the local analysis mode of each CLI.
export function advisorySpec(config, agent, root, prompt) {
  check(agentIds.includes(agent) && !Object.hasOwn(config.agents, agent), '请选择未被覆盖的内置 Agent')
  const spec=launchSpec(config,{kind:'local',root,mode:'plan',output:'text'},agent,prompt)
  spec.advisory = true
  if(agent==='claude') spec.args.push('--tools','','--strict-mcp-config','--disable-slash-commands')
  if(agent==='pi') spec.args.splice(spec.args.indexOf('--tools'),2,'--no-tools','--no-skills','--no-context-files')
  if(agent==='qoder') spec.args.splice(1,3,'')
  return spec
}
