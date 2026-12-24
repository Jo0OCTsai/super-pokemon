import { check } from './common.mjs'
import { hashOf, builtinSessions } from './session-spec.mjs'

const key=id=>'harness.project.'+id
const preferenceKey='harness.preference'
export const ordinary=s=>s?.kind==='local' && !s.environment && !s.workflow && !s.runner && !s.container
export const defaultPolicy=()=>({mode:'smart',preferred:null,allowed:null,excluded:[],history:true,revision:1})
export const policyFor=(store,space)=>!store.demo && ordinary(space)
  ? store.get(key(space.id),{...defaultPolicy(),mode:'legacy',revision:0}) : null
export const globalPreference=store=>store.get(preferenceKey)
export function initializePolicy(store,space) {
  if (!store.demo && ordinary(space)) store.set(key(space.id),defaultPolicy())
}

// The old command is an explicit advanced choice. A custom adapter with a
// builtin name must never inherit its installation's grant.
export const commandKey=agent=>agent+':command'
export const installKey=(store,agent)=>builtinSessions.includes(agent) && !Object.hasOwn(store.config.agents,agent)
  ? agent+':external' : commandKey(agent)
export const selectableKeys=store=>[...store.agents.map(id=>installKey(store,id)),
  ...Object.hasOwn(store.config.agents,'codex')?[]:['codex:managed']]
export function validateInstance(store,space,agent,instance) {
  check(!store.demo && (!space || ordinary(space)) && builtinSessions.includes(agent) &&
    (instance===agent+':external' || agent==='codex' && instance==='codex:managed'),
    '请重新选择本机安装实例。')
}

export function permissionReason(policy,target) {
  if (!policy || policy.mode==='legacy') return ''
  if (policy.excluded.includes(target)) return '项目已排除此工具'
  if (policy.allowed && !policy.allowed.includes(target)) return '不在项目允许的工具范围内'
  if (policy.mode==='fixed' && target!==policy.preferred) return '项目已固定其他工具'
  return ''
}

// Changing a preference does not retarget an approval. A narrower grant,
// including a fixed instance, is checked again on claim and before send.
export function enforcePolicy(store,space,agent,instance) {
  const policy=policyFor(store,space)
  if (!policy || policy.mode==='legacy') return
  const target=instance || installKey(store,agent)
  const reason=permissionReason(policy,target)
  check(!reason,reason+'，请核对项目工具策略。')
  if (!instance && target!==commandKey(agent)) {
    check(policy.mode!=='fixed' && policy.allowed===null && !policy.excluded.length,
      '请明确选择项目获准的安装实例，不能改用默认命令。')
  }
}

export function policyView(store,id) {
  const space=store.requireSpace(id)
  const policy=policyFor(store,space)
  check(policy && process.env.SUPER_POKEMON_WORKER!=='1','只可在本机管理普通项目的工具策略。')
  const preference=globalPreference(store)
  return {space:id,policy,preference,stamp:hashOf([id,policy,preference])}
}
export function changePolicy(store,data) {
  return store.tx(()=>{
    const prior=policyView(store,data.space)
    check(data.confirm===true && prior.stamp===data.stamp,'请重新核对并确认当前项目的工具设置。')
    const {mode,allowed,excluded,preferred,history}=data.policy || {}
    check(['fixed','prefer','smart'].includes(mode) && typeof history==='boolean','请核对项目选择方式和历史开关。')
    const keys=new Set(selectableKeys(store))
    // Keep an orphaned choice visible until the owner deliberately removes it.
    for (const k of [...prior.policy.allowed || [],...prior.policy.excluded,prior.policy.preferred,prior.preference]) if (k) keys.add(k)
    const list=values=>{
      check(Array.isArray(values) && values.length<=keys.size && values.every(k=>keys.has(k)),'请核对允许及排除的安装实例。')
      return [...new Set(values)].sort()
    }
    const next={mode,preferred:mode==='smart'?null:preferred,allowed:allowed===null?null:list(allowed),
      excluded:list(excluded),history,revision:prior.policy.revision+1}
    if (mode!=='smart') check(keys.has(preferred) && !permissionReason(next,preferred),'首选工具必须在项目允许范围内。')
    if (data.preference!==undefined) {
      check(data.preference===null || keys.has(data.preference) && !data.preference.endsWith(':command'),
        '全局偏好只对可检查的安装生效，请核对选择。')
      store.set(preferenceKey,data.preference)
    }
    store.set(key(data.space),next)
    store.markDirty(data.space)
    return policyView(store,data.space)
  })
}
