// Shared by the controller, the private socket service and its supervisor.
// The wire never accepts free-form commands, shell arguments, env values or file paths to read.
import { createHash } from 'node:crypto'
import { constants } from 'node:os'
import { nativeId, sessionVersion } from './session-spec.mjs'
import { adapter, capabilities } from './harness.mjs'
import { cliVersion, destination, runnerName, uuid } from './targets.mjs'

export const wire = 1
export const environmentVersion = 3
export const handoffVersion = 4
export const limits = Object.freeze({
  request:256*1024, input:128*1024, response:512*1024, page:64, retained:1024,
  connections:24, parallel:8, timeout:20000, closed:200, days:30, runs:100000,
})
export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const count = value => Number.isSafeInteger(value) && value >= 0
export const time = value => count(value) && value > 0 && value <= 8640000000000000
export const record = obj => obj && typeof obj === 'object' && !Array.isArray(obj)
export const fields = (obj, keys) => record(obj) && Object.keys(obj).length === keys.length && keys.every(k=>Object.hasOwn(obj,k))

const reasons = {
  patch:'Runner 无法核实补丁，文件重叠、摘要错误或存在不受支持的变更，请人工集成',
  handoff:'Runner 未开放 v4 交接或接收核对失败，请检查版本、transfer、receive、verify 授权与原副本',
  environments:'此节点未启用兼容的环境协议，请升级 Runner 并检查环境授权',
  environment:'节点环境未通过身份、策略或状态核验，请在原节点检查登记和实际资源',
  preserve:'原节点有未归档、保留或待验收的成果，请先检查并验收',
  archive:'节点成果不可用、未获传输授权或完整性检查失败，请核对原节点',
  sessions:'此节点未启用兼容的会话协议，请升级 Runner 并检查目标的 sessions 授权',
  session:'远端原生会话绑定或轮次变化，未发送消息，请核实原节点历史',
  withdrawn:'远端操作请求已撤回、过期或不再属于此轮',
  connection:'Runner 连接中断，请核对 SSH 主机密钥、桥接命令和服务状态',
  timeout:'等待 Runner 回执超时，无法据此判断目标是否已执行',
  identity:'Runner 节点、实例或协议不匹配，请核对原节点',
  policy:'Runner 未授权此目录、容器、Agent、权限或输出方式',
  command:'Runner 的 Agent 参数、协议或能力不匹配',
  directory:'Runner 工作目录、物理身份或执行用户不符',
  changed:'Runner 工作目录、容器、执行用户或程序与上次核对不符，请重新检查 Runner',
  container:'Runner 本地引擎、容器身份、权限或运行状态不符',
  version:'Runner 未找到指定版本的 Agent，请检查版本和 PATH',
  capacity:'Runner 节点名额或工作目录已占用，等待可用',
  registering:'Runner 正在登记同一次执行，等待核对原票据',
  protocol:'Runner 回执格式或大小异常，无法确认执行状态',
  conflict:'Runner 已登记的执行与本机请求指纹或回执不符',
  missing:'Runner 未找到同一执行，可能未收到请求或记录已丢失，禁止重发',
  inconsistent:'Runner 与本机的持久记录不一致，请核对双方数据库与进程',
  unknown:'Runner 未能确认执行进程组停止，请核对原节点现场',
  stale:'Runner 执行监督进程无响应，等待停止证据',
  gap:'Runner 事件序号不连续，等待从已确认位置补发',
  storage:'Runner 状态不可写或登记已达上限，请检查节点磁盘',
  input:'Runner 输入为空、包含无效字符或超过长度上限',
  interrupted:'本机后台曾中断，正在查询同一次 Runner 执行',
  lookup:'本机检查记录中没有登记回执，正在核对原 Runner 执行',
  verified:'节点管理员已核实，请在本机复核进程和文件变更',
}
export class RunnerError extends Error {
  constructor(code) {
    const known = typeof code==='string' && Object.hasOwn(reasons,code)
    super(known ? reasons[code] : reasons.protocol)
    this.code = known ? code : 'protocol'
  }
}
export function requireRunner(value,code='protocol') {
  if (!value) throw new RunnerError(code)
  return value
}
export const runnerError = e => e instanceof RunnerError ? e : new RunnerError('connection')

export function contract(config, space, agent) {
  const spec = adapter(config,agent,{...space,kind:'ssh'})
  const command = digest([spec.bin,spec.args,spec.env ?? {},!!spec.argv,!!spec.custom,spec.protocol])
  return {root:space.root,container:space.container || '',containerId:space.containerId || '',
    agent,version:space.agentVersion,mode:space.mode,output:space.output,protocol:spec.protocol,command,
    ...(space.environment?{environment:space.environment,intent:space.intent}:{}),
    ...(space.receipt?{receipt:space.receipt,verification:space.verification}:{})}
}

export function validateTarget(t) {
  const managed=!!t?.environment
  requireRunner(fields(t,['root','container','containerId','agent','version','mode','output','protocol','command',
    ...(managed?['environment','intent']:[]),...(t?.receipt?['receipt','verification']:[])]) && (!managed || (uuid(t.environment) && hash(t.intent))))
  if (t.receipt) requireRunner(managed && hash(t.receipt) && typeof t.verification==='boolean','handoff')
  requireRunner(typeof t.agent === 'string' && /^[a-z][a-z0-9_-]{0,24}$/.test(t.agent) &&
    !Object.hasOwn(Object.prototype,t.agent) && cliVersion(t.version) && ['plan','work'].includes(t.mode) &&
    ['auto','text'].includes(t.output) && ['text','codex','claude','pi','dsh'].includes(t.protocol) && hash(t.command))
  const place = destination({root:t.root,container:t.container,containerId:t.containerId})
  requireRunner(place.root === t.root && place.container === t.container && place.containerId === t.containerId &&
    (!t.container || !!t.containerId))
  return t
}

export function requestFor(job, target, input, timeoutSeconds, session) {
  requireRunner(typeof input === 'string' && input && !input.includes('\0') && Buffer.byteLength(input)<=limits.input &&
    Buffer.byteLength(JSON.stringify(input))<=limits.request-128,'input')
  requireRunner(job.origin!=='session.turn' || session,'sessions')
  return {runId:job.runId,approval:digest(job.plan),inputHash:digest(input),timeoutSeconds,target,
    ...(target.environment?{job:job.id}:{}),...(session?{session}:{})}
}

// The last observed phase matters even for text-only jobs with no events.
// Bind it to the cursor so a partial restore cannot erase a known launch.
export function localBinding(job,r,legacy=false) {
  const fields = [job.plan,job.prompt,job.space,job.agent,r.run_id,r.ticket,r.fingerprint,
    r.report,r.cursor,r.acked,r.high,r.gaps,r.cancel_ack,r.proof]
  if (!legacy) fields.push(job.id,r.phase)
  if (job.origin==='session.turn') fields.push(sessionVersion,r.session_revision,r.session_seal)
  return digest(fields)
}

export function fingerprint(identity, request) {
  const {runId,approval,inputHash,timeoutSeconds,target:t} = request
  requireRunner(uuid(runId) && hash(approval) && hash(inputHash) && count(timeoutSeconds) &&
    timeoutSeconds >= 1 && timeoutSeconds <= 86400)
  validateTarget(t)
  const content=[wire,identity.node,identity.instance,runId,approval,inputHash,timeoutSeconds,t.root,t.container,
    t.containerId,t.agent,t.version,t.mode,t.output,t.protocol,t.command]
  if (t.environment) {
    requireRunner(count(request.job) && request.job>0,'environments')
    content.push(environmentVersion,t.environment,t.intent,request.job)
    if (t.receipt) content.push(handoffVersion,t.receipt,t.verification)
  } else requireRunner(!Object.hasOwn(request,'job'))
  if (Object.hasOwn(request,'session')) {
    const s=request.session
    requireRunner(fields(s,['version','sessionId','turnId','position','nativeId','priorRun','binding','adapter']) &&
      s.version===sessionVersion && uuid(s.sessionId) && uuid(s.turnId) && count(s.position) && s.position>0 && hash(s.adapter) &&
      (s.nativeId===null ? s.priorRun===null && s.binding===null :
        nativeId(s.nativeId) && uuid(s.priorRun) && hash(s.binding)),'sessions')
    content.push(s.version,s.sessionId,s.turnId,s.position,s.nativeId,s.priorRun,s.binding,s.adapter)
  }
  return digest(content)
}

export function validateHello(h,place) {
  requireRunner(fields(h,['v','node','instance','boot','limit','used']) && h.v === wire && runnerName(h.node) &&
    h.node === place.runner && uuid(h.instance) && h.instance === place.runnerId && uuid(h.boot),'identity')
  requireRunner(count(h.limit) && h.limit > 0 && h.limit <= limits.parallel && count(h.used) && h.used <= limits.runs)
  return h
}

export function validateReport(report,target) {
  const expected = capabilities(target.protocol)
  requireRunner(fields(report,['binding','uid','version','protocol','mode','containerId','capabilities']) &&
    hash(report.binding) && count(report.uid) && (!target.containerId || report.uid>0) &&
    report.version === target.version && report.mode === target.mode &&
    report.containerId === target.containerId && report.protocol === target.protocol &&
    fields(report.capabilities,Object.keys(expected)) &&
    Object.entries(expected).every(([k,v])=>report.capabilities[k] === v),'command')
  return report
}

// Validate persisted observations before using them in a snapshot. An old
// or damaged cache cannot add fields to the workbench or steer scheduling.
export function publicReport(json,space) {
  const {v,node,instance,boot,limit,used,...report} = JSON.parse(json)
  const hello = validateHello({v,node,instance,boot,limit,used},{runner:node,runnerId:instance})
  requireRunner(cliVersion(report.version) && ['plan','work'].includes(report.mode) &&
    ['text','codex','claude','pi','dsh'].includes(report.protocol) &&
    (report.containerId==='' || hash(report.containerId)),'inconsistent')
  if (space) requireRunner(node===space.runner && instance===space.runnerId && report.version===space.agentVersion &&
    report.mode===space.mode && report.containerId===space.containerId,'inconsistent')
  const {binding,...visible} = validateReport(report,report)
  return {...hello,...visible}
}

// Only the supervisor writes proofs. No event type belongs to this schema.
export function validateProof(p,containerId) {
  requireRunner(fields(p,['kind','exitCode','signal','groupStopped','containerId','at','outcome','issue']) &&
    p.containerId === containerId && time(p.at) && p.groupStopped === true &&
    ['succeeded','failed','cancelled'].includes(p.outcome) &&
    [null,'timeout','execution','changed','expired','declined'].includes(p.issue))
  if (p.kind === 'not_started') {
    requireRunner(p.exitCode === null && p.signal === null && p.outcome !== 'succeeded' &&
      (p.outcome==='cancelled' || ['changed','timeout'].includes(p.issue)))
  } else {
    requireRunner(p.kind === (containerId ? 'container_group' : 'process_group') &&
      ((count(p.exitCode) && p.exitCode<=255 && p.signal === null) ||
       (!containerId && p.exitCode === null && typeof p.signal === 'string' && Object.hasOwn(constants.signals,p.signal))))
    if (p.outcome === 'succeeded') requireRunner(p.exitCode === 0 && p.issue === null)
    if (p.issue === 'expired') requireRunner(p.exitCode === 0)
    if (p.outcome === 'failed') requireRunner(['timeout','execution','expired'].includes(p.issue))
  }
  if (p.outcome==='cancelled') requireRunner(p.issue===null || (p.issue==='declined' && p.kind!=='not_started'))
  return p
}
