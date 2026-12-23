import { createHash } from 'node:crypto'
import { statSync, realpathSync } from 'node:fs'
import { check, redact, which } from './common.mjs'
import { cliVersion, destination } from './targets.mjs'

export const sessionClientVersion = '1.0.0'
export const sessionVersion = 2
export const builtinSessions = ['codex','dsh','pi','claude']
export const hashOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const nativeId = id => typeof id==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(id) && redact(id)===id
export const nativeUUID = id => nativeId(id) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)

// The interactive launch is a separate, explicit choice. In particular,
// overriding a builtin with a text command never enables a privileged parser.
export function sessionSpec(config,space,agent) {
  const work=space.mode==='work'
  const custom=Object.hasOwn(config.agents,agent) && config.agents[agent]
  if (custom) {
    const args=custom.acp?.[space.mode]
    check(!space.runner && !space.container && Array.isArray(args) && cliVersion(custom.acp.version),
      '自定义程序需显式配置当前模式的 ACP 参数和版本，否则只能运行单次任务')
    return {bin:custom.bin,args,protocol:'acp',custom:true,passEnv:custom.passEnv,version:custom.acp.version}
  }
  check(builtinSessions.includes(agent),'该 Agent 仅支持单次任务')
  const spec={
    codex:{args:['app-server','--listen','stdio://']},
    dsh:{args:['--profile','acp'],protocol:'acp',env:{DSH_PERMISSION_MODE:work?'workspace-write':'read-only'}},
    pi:{args:['--mode','rpc','--no-extensions','--no-approve','--tools',
      work?'read,grep,find,ls,edit,write':'read,grep,find,ls']},
    claude:{args:['-p','--input-format','stream-json','--output-format','stream-json','--verbose',
      '--include-partial-messages','--permission-prompt-tool','stdio','--restricted','--strict-mcp-config',
      '--permission-mode',work?'manual':'plan','--tools',work?'Read,Grep,Glob,Edit,Write,AskUserQuestion':'Read,Grep,Glob,AskUserQuestion']},
  }[agent]
  return {bin:agent,protocol:agent,...spec}
}

// Require the protocol generations for which we implement lifecycle and
// completion checks. The handshake and the launch profile still have to match.
export function compatibleVersion(spec,version) {
  if (!cliVersion(version)) return false
  if (spec.custom) return version===spec.version
  const [major,minor,patch]=version.split(/[.+-]/).map(Number)
  switch (spec.bin) {
    case 'codex': return major===0 && minor>=179
    case 'pi': return major===0 && minor>=87
    case 'dsh': return major===0 && minor===2 && patch>=1
    // The SDK host control envelope is not a separately versioned CLI API.
    case 'claude': return version==='2.1.282'
    default: return false
  }
}

export function sessionCapabilities(protocol,acp) {
  const supports=field=>!!field && typeof field==='object' && !Array.isArray(field)
  const isAcp=protocol==='acp'
  const sessions=acp?.sessionCapabilities
  const replay=isAcp && acp?.loadSession===true
  const resume=!isAcp || supports(sessions?.resume) || replay
  return {structuredEvents:true,streaming:true,interactive:true,persistentSession:resume,sessionResume:resume,
    sessionList:isAcp && supports(sessions?.list),historyReplay:replay,
    steering:['codex','pi'].includes(protocol),followUp:protocol==='pi',approvals:protocol!=='pi',
    // Codex has an experimental prompt and Pi has optional extension
    // dialogs. Advertise them only after a supported request arrives.
    userInput:protocol==='claude',interruption:true,cancellation:true,usage:!isAcp}
}
export function sessionEligibility(config,space,agent,demo=false) {
  try {
    check(space,'请先登记工作区')
    check(space.output!=='text','此工作区选择了仅文本输出，可使用单次任务')
    check(demo || space.kind==='local' || space.runner || space.environmentMode==='docker','直连 SSH 和 Docker 仅支持单次任务，远端会话需显式登记 Runner')
    check(!space.runner || (!demo && agent===space.agent),'Runner 仅可使用已登记的 Agent，演示不连接节点')
    const spec=sessionSpec(config,space,agent)
    if (!demo && !space.runner && !space.container) check(which(space.toolPath || spec.bin),'本机找不到 '+agent+'，请检查 PATH')
    if (space.runner) check(compatibleVersion(spec,space.agentVersion),'已登记的 Agent 版本不在交互适配范围内')
    return {protocol:spec.protocol,available:true}
  } catch (e) { return {available:false,reason:e.message} }
}

export function sessionScope(config,space,agent,demo=false) {
  const choice=sessionEligibility(config,space,agent,demo)
  check(choice.available,choice.reason)
  const spec=sessionSpec(config,space,agent)
  const physical=demo || space.runner || space.container ? null : hostBinding(space.root,which(space.toolPath || spec.bin),spec,null)
  return hashOf([sessionVersion,space.id,destination(space),agent,space.mode,space.output,spec,demo,physical,
    ...(space.tool?[space.tool]:[]),...(space.environment?[space.environment,space.intent,space.physical]:[])])
}

export function hostBinding(root,bin,spec,version) {
  const file=realpathSync(bin)
  const st=statSync(file,{bigint:true})
  const dir=statSync(root,{bigint:true})
  check(realpathSync.native(root)===root && dir.isDirectory() && st.isFile(),'会话目录或程序已移动')
  return hashOf([root,dir.dev+':'+dir.ino,process.getuid?.(),file,[st.dev,st.ino,st.size,st.mtimeNs].join(':'),
    profileIdentity(),spec,version])
}
export function profileIdentity() {
  // Pin history roots, never authentication values or the whole environment.
  return hashOf(['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','CODEX_HOME','DSH_HOME','PI_CODING_AGENT_DIR',
    'PI_CODING_AGENT_SESSION_DIR','CLAUDE_CONFIG_DIR'].map(key=>process.env[key] ?? null))
}
// Claude needs an identifier on the process command line, before initialize.
// Derive an independent UUID from the random local ID. No transcript, path or
// credentials enter argv. Never resolve a shortened history prefix.
export function claudeId(session) {
  if (session.nativeId) return session.nativeId
  const seed=hashOf(['claude',session.sessionId])
  return [seed.slice(0,8),seed.slice(8,12),'4'+seed.slice(13,16),'a'+seed.slice(17,20),seed.slice(20,32)].join('-')
}
export function resumeArgs(spec,session) {
  const args=[...spec.args]
  if (spec.protocol==='pi' && session.nativeId) {
    check(nativeUUID(session.nativeId),'Pi 会话标识无效')
    args.push('--session',session.nativeId)
  }
  if (spec.protocol==='claude') {
    const id=claudeId(session)
    check(nativeUUID(id),'Claude 会话标识无效')
    args.push(session.nativeId?'--resume':'--session-id',id)
  }
  return args
}
