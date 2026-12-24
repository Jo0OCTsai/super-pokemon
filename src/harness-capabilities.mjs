import { capabilities, protocolFor } from './harness.mjs'
import { hashOf, sessionCapabilities, sessionSpec } from './session-spec.mjs'
import { installKey, ordinary, permissionReason } from './harness-policy.mjs'
import { instanceReady, commandIdentity, codexScope, profileScope } from './tool-registry.mjs'

// Upstream documentation (docs/harness-capabilities.md). This layer is
// informational. Never union it with the permissions of a launch profile.
const declared={
  codex:['once','interactive','resume','steering','events','read','write','commands','tools','toolEvents','approval','cancel','mcp'],
  dsh:['once','interactive','resume','events','tools','toolEvents','approval','cancel'],
  pi:['once','interactive','resume','steering','followUp','events','cancel','commands','tools','read','write','mcp'],
  claude:['once','interactive','resume','events','approval','questions','mcp','tools','read','write','commands'],
  zcode:['once','events'],qoder:['once','tools','read','write','commands','mcp'],
}
const names={codex:'Codex',dsh:'DeepSeek Harness',pi:'Pi',claude:'Claude Code',zcode:'ZCode',qoder:'Qoder'}
export const capabilityNames={once:'单次任务',read:'读取文件',write:'修改文件',commands:'运行命令',events:'结构化事件',
  tools:'工具调用',toolEvents:'工具事件',usage:'用量事件',interactive:'原生交互',resume:'会话恢复',
  steering:'运行中追加',followUp:'轮后消息',approval:'交互审批',questions:'提问',cancel:'取消',mcp:'MCP 扩展'}
const diagnoses={missing:'未安装或未找到程序',detected:'请先检查此安装的版本及状态',versionChecked:'请重新检查版本',
  signedOut:'尚未登录，请重新登录',incompatible:'版本不在适配范围内',profileChanged:'账号或服务配置已变化，请重新检查',
  network:'连接中断，请检查网络后重新验证',authFailed:'认证未通过，请重新登录',quota:'额度不足，请核对用量',
  permission:'权限不足，请核对访问权限',damaged:'程序被替换或损坏，请检查安装',cancelled:'上次检查已取消',
  loginCancelled:'登录已取消',unknown:'未能核实上次检查，请重新检查',interrupted:'操作中断，请重新检查'}
export const knownIssue=t=>t && (t.compatibility==='incompatible'?diagnoses.incompatible:
  t.account==='signedOut'?diagnoses.signedOut:!['versionChecked','detected','missing'].includes(t.state)?diagnoses[t.state]:'')
export const harnessTitle=t=>t.name+' · '+(t.custom?'自定义':t.source==='managed'?'托管':'外部')

// null means unknown, including a feature which depends on a future handshake.
// Engine flags only claim the ability to request a tool, never its success.
function adapterFacts(store,space,t,interactive) {
  const id=t.id, native=!t.custom, protocol=protocolFor(store.config,id,space)
  let spec
  try { spec=sessionSpec(store.config,space,id) } catch { /* one shot only */ }
  const session=spec && sessionCapabilities(spec.protocol)
  const event=interactive?session:capabilities(protocol)
  const acp=spec?.protocol==='acp'
  const fileTools=native && id!=='zcode'?true:null
  const flags={
    once:true,interactive:!!session,resume:acp?null:!!session?.sessionResume,
    steering:!!session?.steering,followUp:!!session?.followUp,approval:!!session?.approvals,
    questions:!!session?.userInput,cancel:true,events:!!event?.structuredEvents,toolEvents:!!event?.structuredEvents,
    usage:!!event?.usage,tools:fileTools,read:fileTools,write:fileTools,
    commands:!native?null:['pi','qoder'].includes(id) || (interactive && id==='claude')?false:
      ['codex','dsh'].includes(id)?true:null,
    mcp:native && interactive && id==='claude'?false:null,
  }
  return {protocol:interactive?spec?.protocol || null:protocol,flags}
}

export function describeHarness(store,space,t,policy,interactive=false) {
  const supported=t.capabilities.version
  const key=supported?t.instance:installKey(store,t.id)
  const {protocol,flags}=adapterFacts(store,space,t,interactive)
  const scope=ordinary(space) && (!interactive || space.output!=='text')
  const denied=permissionReason(policy,key)
  const effective={...flags,write:space.mode==='work'?flags.write:false}
  if (!interactive) {
    for (const k of ['interactive','resume','steering','followUp','approval','questions'])
      if (effective[k]!==null) effective[k]=false
  } else effective.once=false
  let ready=instanceReady(t)
  let configuration=t.configuration || t.profile || null
  let configurationIssue
  // The version check ran outside the project. A project-local profile
  // can still be unreadable, even with a valid installation and HOME.
  if (ready && scope && !denied) {
    try {
      configuration=t.connected?hashOf([t.configuration,codexScope(store,t,space.root)]):profileScope(store,t.id,space.root)
    }
    catch {
      ready=false
      configuration=null
      configurationIssue='无法核对该工具在本项目的配置，请检查配置路径和访问权限'
    }
  }
  if (!scope || denied || !t.detected || supported && !ready)
    for (const k in effective) effective[k]=false
  const issue=!scope?'当前环境不能使用此本机安装':denied || (!t.detected?diagnoses.missing:
    configurationIssue || knownIssue(t) || (!supported?'仅支持手动选择命令配置':!ready?diagnoses[t.state] || '需重新检查工具':''))
  const {id,source,custom,version,path,compatibility,account,execution,provider,model,method,lastCheck,checkedAt,state}=t
  let identity=t.identity || null
  if (!supported && path) {
    try { identity=commandIdentity(store,space,id) } catch { /* unavailable or replaced */ }
  }
  // Neither account aliases nor profile paths belong in comparison results.
  return {id,key,instance:supported?key:null,name:custom?id:names[id] || id,source,custom,version,path,node:'local',
    identity,connected:t.connected,profile:source==='managed'?'托管独立配置':'外部配置',configuration,configurationIssue,
    protocol,declared:custom?[]:declared[id] || [],adapter:flags,effective,
    verified:{features:lastCheck?.features || [],version:!!version && !!checkedAt,account:t.connected && account==='signedIn' && state!=='authFailed',
      response:!!lastCheck && ['response','localResponse','verified'].includes(execution),source:lastCheck?.source || null},
    installed:t.detected,compatibility,account,execution,provider,model,method,lastCheck,checkedAt,state,
    permitted:!denied,environment:scope,ready,issue}
}
