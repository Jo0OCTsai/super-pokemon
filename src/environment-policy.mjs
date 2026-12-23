// Only a local configuration or a node policy can describe a runtime.
// Approval requests name templates. No untrusted Docker argument arrays,
// mounts, login directories or environment values are accepted here.
import { check, line, redact } from './common.mjs'
import { cliVersion } from './targets.mjs'
import { sensitivePath, sensitiveContent, stamp, validPath } from './environment-fs.mjs'

const object=x=>x && typeof x==='object' && !Array.isArray(x)
const key=id=>typeof id==='string' && /^[a-z][a-z0-9_-]{0,39}$/.test(id) && !Object.hasOwn(Object.prototype,id)
const bounded=(v,min,max)=>Number.isSafeInteger(v) && v>=min && v<=max
const credentials=['OPENAI_API_KEY','ANTHROPIC_API_KEY','DEEPSEEK_API_KEY','GEMINI_API_KEY','OPENROUTER_API_KEY',
  'MISTRAL_API_KEY','AZURE_OPENAI_API_KEY','GROQ_API_KEY','XAI_API_KEY','ZAI_API_KEY','CODEX_API_KEY']
// Pin the trusted launch configuration separately from the job or turn.
// Only the digest and explicitly requested *names* are stored in a plan.
export function agentGrant(config,id,mode,remote=false) {
  const custom=Object.hasOwn(config.agents ?? {},id) && config.agents[id]
  if (!custom) return null
  const {bin,args}=custom
  const managed=mode==='docker'
  const versionFlag=remote || managed?custom.versionFlag ?? '--version':null
  const acp=remote || managed?null:custom.acp ?? null
  const passEnv=remote || managed?[]:custom.passEnv ?? []
  check(versionFlag===null || ['--version','--help'].includes(versionFlag),'仅支持固定的 Agent 版本检查选项')
  const command=[bin,...args,...(acp?.plan || []),...(acp?.work || [])].join(' ')
  check(redact(command)===command && !sensitiveContent(Buffer.from(command)),'自定义 Agent 参数疑似包含凭据，请使用执行端的凭据引用')
  check(passEnv.every(name=>redact(name)===name),'变量名疑似包含凭据，请核实授权范围')
  return {digest:stamp([id,bin,args,versionFlag,passEnv,acp]),passEnv}
}
export function agentSource(space,agent=space.agent,access=space.mode) {
  check(access===space.mode || access==='plan','副本权限超出工作区授权')
  if (access!==space.mode) space={...space,mode:access}
  if (!space.runner || agent===space.agent) return space
  const pins=space.environmentAgents ?? {}
  check(!space.container && Object.hasOwn(pins,agent) && cliVersion(pins[agent]),
    '此 Runner 来源未给该 Agent 固定独立环境版本')
  return {...space,agent,agentVersion:pins[agent]}
}
export function nodeGrants(rule) {
  return {sessions:!!rule.sessions,transfer:!!rule.transfer,cleanup:!!rule.cleanup,discard:!!rule.discard,
    ...(rule.receive?{receive:true}:{}),...(rule.verify?{verify:true}:{})}
}
export const copyModes=['worktree','copy','docker']
export function reportRules(paths=[]) {
  check(Array.isArray(paths) && paths.length<=12 && paths.every(p=>validPath(p) && !sensitivePath(p) &&
    !/[\p{Cc}*?]/u.test(p) && p.length<=240) && new Set(paths).size===paths.length,
  '请填写至多 12 个明确、安全且不重复的相对成果路径')
  return paths
}
export function templates(items=[]) {
  check(Array.isArray(items) && items.length<=32,'环境模板必须是数组，最多 32 项')
  const ids=new Set()
  return items.map(t=>{
    const allowed=['id','name','description','image','imageId','uid','gid','agents','cpus','memoryMiB','pids',
      'network','bindAccess','credentials','reports','days','workdir','autoCleanup']
    check(object(t) && Object.keys(t).every(k=>allowed.includes(k) && t[k]!=null) &&
      key(t.id) && !ids.has(t.id),'环境模板名称重复或包含不支持的配置')
    ids.add(t.id)
    const {id,name=id,description='',image,imageId,uid,gid=uid,agents,cpus=1,memoryMiB=1024,pids=128,
      network='none',bindAccess='owner',credentials:refs=[],reports=[],days=7,workdir='/workspace',autoCleanup=false}=t
    check(typeof name==='string' && name && line(redact(name),64)===name &&
      typeof description==='string' && line(redact(description),240)===description,'模板说明无效')
    check(typeof image==='string' && /^[a-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(image) && redact(image)===image &&
      typeof imageId==='string' && /^sha256:[a-f0-9]{64}$/.test(imageId),'需指定节点本地镜像及完整 sha256 镜像 ID')
    check(bounded(uid,1,2147483646) && bounded(gid,1,2147483646) && Number.isFinite(cpus) && cpus>=0.25 &&
      cpus<=8 && Number.isInteger(cpus*1000) && bounded(memoryMiB,64,16384) && bounded(pids,16,1024) &&
      bounded(days,1,365) && typeof autoCleanup==='boolean','模板需明确非 root UID、资源限额和保留天数')
    check(['owner','private-parent'].includes(bindAccess) && ['none','bridge'].includes(network) && ['/workspace','/work','/project'].includes(workdir) &&
      Array.isArray(refs) && refs.every(v=>credentials.includes(v)) && new Set(refs).size===refs.length &&
      (!refs.length || network==='bridge'),'网络、工作目录或模型凭据引用不受支持')
    check(object(agents) && Object.keys(agents).length && Object.entries(agents).every(([id,v])=>key(id) && cliVersion(v)),
      '模板需固定允许的 Agent 和精确版本')
    return {id,name,description,image,imageId,uid,gid,agents,cpus,memoryMiB,pids,network,bindAccess,workdir,
      credentials:refs,reports:reportRules(reports),days,autoCleanup}
  })
}
export function choices(data,available=[],{reports,days=365}={}) {
  check(copyModes.includes(data.mode),'请选择独立工作树、源码副本或托管 Docker')
  const template=data.mode==='docker'?available.find(t=>t.id===data.template):null
  check(data.mode!=='docker' ? !data.template : template && Object.hasOwn(template.agents,data.agent),
    '未找到已授权该 Agent 的容器模板')
  const paths=reportRules(data.reports ?? template?.reports ?? [])
  if (reports) check(paths.every(p=>reports.includes(p)),'收集范围超过节点授权')
  const retention=data.days ?? Math.min(template?.days ?? 7,days)
  check(bounded(retention,1,days),'保留周期超出授权范围')
  check(!data.autoCleanup || (data.autoCleanup===true && template?.autoCleanup===true && retention>=template.days),
    '自动回收需要模板显式允许，且不能缩短保留期')
  return {mode:data.mode,base:data.base || 'HEAD',template,reports:paths,days:retention,autoCleanup:!!data.autoCleanup}
}
