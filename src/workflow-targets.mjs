import { check, configAt, which } from './common.mjs'
import { environmentRow, artifactRow } from './environment-ledger.mjs'
import { agentSource, copyModes, templates } from './environment-policy.mjs'
import { stamp } from './environment-fs.mjs'
import { adapter } from './harness.mjs'
import { hostBinding, sessionEligibility, compatibleVersion } from './session-spec.mjs'
import { runnerName } from './targets.mjs'
import { installKey, permissionReason, policyFor } from './harness-policy.mjs'
import { fields, machineStep, readOnly } from './workflows.mjs'

// The project owner supplies a fixed, non-interactive argv in local config.
// A test step is only a reference to an already pinned binding.
export function verificationRules(store) {
  if (store.demo) {
    const rules=['local','demo-lab'].map(node=>({agent:'pi',workspace:'stream',node,copy:'docker',template:'node24'}))
    if (store.get('orderExercise')==='ready') for (const workspace of ['console','mobile'])
      rules.push({agent:'pi',workspace,node:'local',copy:'worktree'})
    return rules
  }
  const rules=store.config.verifications ?? []
  check(Array.isArray(rules) && rules.length<=128,'config.json 中的 verifications 需要配置为数组')
  for (const r of rules) {
    fields(r,['agent','workspace','node','copy','template'],'受控验证')
    const custom=Object.hasOwn(store.config.agents,r.agent) && store.config.agents[r.agent]
    check(custom && !custom.acp && !custom.passEnv?.length && runnerName(r.node) && runnerName(r.workspace) &&
      copyModes.includes(r.copy) && (r.copy==='docker'?runnerName(r.template):!r.template),
      '受控验证需要固定的工作区、节点、副本与自定义程序，不能使用交互协议或附带变量')
  }
  return rules
}
function verification(store,s,space) {
  const matches=verificationRules(store).filter(r=>r.agent===s.agent)
  if (s.kind!=='test') {
    check(store.demo || !matches.length,s.id+' 不能把验证程序作为通用 Agent 使用')
    return
  }
  check(matches.some(r=>r.workspace===space.id && r.node===(s.demoNode || space.runner || 'local') &&
    r.copy===s.copy && r.template===s.template),s.id+' 需要在 config.json 的 verifications 预先绑定验证程序、工作区、节点与副本策略')
  return store.demo?['演示验证']: [store.config.agents[s.agent].bin,...store.config.agents[s.agent].args]
}
export function checkScope(store,spec) {
  for (const id of spec.scope.spaces) {
    const space=store.requireSpace(id)
    check(!space.container && (!space.ssh || space.runner),id+' 需要本机或 Runner 的来源工作区')
    check(spec.scope.nodes.includes(space.runner || 'local'),id+' 所在节点未授权')
  }
  check(spec.scope.agents.every(a=>store.agents.includes(a)),'授权范围包含未登记的 Agent')
  check(spec.scope.nodes.every(n=>n==='local' || (store.demo && n==='demo-lab') || spec.scope.spaces.some(id=>store.requireSpace(id).runner===n)),
    '节点需要明确对应已授权的工作区')
}
export function existingArtifact(store,id,spec) {
  const a=artifactRow(store,id)
  const e=environmentRow(store,a.environment)
  check(a.accepted && a.summary.complete && a.summary.views.cumulative?.sha256 && a.summary.views.cumulative.files,
    '只能引用已验收、有实际变更且可完整交付的累计成果')
  check(spec.scope.spaces.includes(e.space) && spec.scope.nodes.includes(e.plan.node) && spec.scope.agents.includes(a.agent),
    '来源成果的工作区、节点或 Agent 未授权')
  return {a,e}
}
export function taskOptions(s) {
  return {space:s.workspace,agent:s.agent,mode:s.copy,access:readOnly(s)?'plan':'work',base:s.base ?? 'HEAD',
    ...(s.demoNode?{demoNode:s.demoNode}:{}),template:s.template,reports:s.reports,autoCleanup:false}
}
function runtime(store,s) {
  check(!s.demoNode || store.demo && store.get('demo')===true,'演示机器仅限临时演示库')
  check(!store.demo || !s.interactive,'超级任务演示使用模拟单次步骤。请从会话入口体验原生审批。')
  const original=store.requireSpace(s.workspace)
  // The fixed verification adapter has its own, narrower binding below.
  // A workflow must not restore a subsequently excluded general-purpose tool.
  if (s.kind!=='test') {
    const restriction=permissionReason(policyFor(store,original),installKey(store,s.agent))
    check(!restriction,s.id+' · '+restriction+'，请核对项目工具策略')
  }
  const space=agentSource(original,s.agent,taskOptions(s).access)
  const custom=Object.hasOwn(store.config.agents,s.agent) && store.config.agents[s.agent]
  const command=verification(store,s,space)
  if (readOnly(s) && custom) check(custom.workflowReadOnly===true,
    '自定义分析或审查程序必须由用户在 config.json 单独声明 workflowReadOnly，请确保程序只能只读检查')
  const remote=!!space.runner
  const docker=s.copy==='docker'
  let binary=null
  if (!remote && !docker && !store.demo) {
    const spec=adapter(store.config,s.agent,space)
    const path=check(which(spec.bin),s.id+' 找不到 '+spec.bin+'，请检查安装与 PATH')
    binary=hostBinding(space.root,path,spec,null)
  }
  if (s.interactive) {
    const options=sessionEligibility(store.config,docker?{...space,container:'managed',environmentMode:'docker'}:space,
      s.agent,!!store.demo)
    check(options.available,options.reason)
  }
  return {space,command,guard:stamp([space.root,space.ssh,space.runner,space.runnerId,space.resource,space.agentVersion,
    space.output,space.agent,original.mode,space.mode,binary,custom,command,!remote && !store.demo?store.config.workingCopyRoot:null,
    !remote && docker && !store.demo?templates(store.config.environmentTemplates).find(t=>t.id===s.template):null])}
}
export function validateTargets(store,spec,plan) {
  checkScope(store,spec)
  for (const s of plan.steps) {
    if (s.kind==='artifact') existingArtifact(store,s.artifact,spec)
    if (machineStep(s)) runtime(store,s)
  }
}
export function requireRuntime(store,s,target) {
  check(runtime(store,s).guard===target.guard,'工作区、Agent、验证配置或权限发生变化，请暂停并修订计划')
}
export function compatibleBase(a,b) {
  return a.snapshot===b.snapshot && (a.revision || null)===(b.revision || null)
}
export async function previewTargets(store,spec,plan) {
  if (!store.demo) store.config=configAt(store.home)
  validateTargets(store,spec,plan)
  const {previewEnvironment}=await import('./environments.mjs')
  const targets={}, cache=new Map(), checked=new Set()
  for (const s of plan.steps) {
    if (s.kind==='artifact') {
      const {a,e}=existingArtifact(store,s.artifact,spec)
      targets[s.id]={plan:e.plan,artifact:a.id,environment:e.id,stamp:stamp([e.intent,a.id,a.seal,a.accepted])}
    }
    if (!machineStep(s)) continue
    const {guard,command,space}=runtime(store,s)
    if (!store.demo && space.runner && !checked.has(space.runnerId)) {
      await (await import('./runner-handoffs.mjs')).checkHandoffVersion(store,space)
      checked.add(space.runnerId)
    }
    const opts=taskOptions(s)
    const key=stamp(opts)
    if (!cache.has(key)) cache.set(key,await previewEnvironment(store,opts))
    const {plan:p,stamp:envSeal}=cache.get(key)
    check(spec.scope.nodes.includes(p.node) && p.agentMode===opts.access && p.agent===s.agent,'节点或执行模式与计划不符')
    if (s.interactive) check(p.grants?.sessions!==false && (!p.template || compatibleVersion({bin:s.agent},p.template.agents[s.agent])),
      s.id+' 节点或模板未开放原生会话')
    if (p.grants && command) check(p.grants.verify,s.id+' 的 Runner 未授权此验证程序，请核实 verify 策略')
    if (p.grants && s.inputs.length) check(p.grants.transfer && p.grants.receive,s.id+' 的 Runner 未授权 transfer 和 receive')
    if (command) check(!p.template?.credentials.length,'验证程序禁止使用包含模型凭据的容器模板')
    targets[s.id]={plan:p,guard,envSeal,...(command?{command}:{}),stamp:stamp([envSeal,guard])}
    requireRuntime(store,s,targets[s.id])
  }
  for (const s of plan.steps) for (const i of s.inputs ?? []) {
    const source=targets[i.from]?.plan, dest=targets[s.id].plan
    check(!source?.grants || source.grants.transfer,i.from+' 的节点没有授权成果传输')
    if (i.type==='patch') {
      check(compatibleBase(source.source,dest.source),i.from+' 与 '+s.id+' 的基线提交或实际源码快照不一致')
      check(!dest.grants || dest.grants.transfer,s.id+' 的节点没有授权接收交接数据')
    }
  }
  for (const s of plan.steps.filter(s=>s.compare)) {
    const baseline=targets[s.compare[0]].plan.source
    check(baseline.revision && s.compare.every(id=>compatibleBase(baseline,targets[id].plan.source)),
      s.id+' 对比方案必须基于同一个明确的 Git 提交和源码快照')
  }
  return targets
}
