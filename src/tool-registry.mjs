import { realpathSync, statSync } from 'node:fs'
import { check, which } from './common.mjs'
import { availability, adapter } from './harness.mjs'
import { hashOf, profileIdentity, builtinSessions } from './session-spec.mjs'
import { installation, installIdentity, managedPath, toolRoot, supported, release, versions } from './tool-install.mjs'

export const managedId='codex:managed'
export const externalId='codex:external'
export const factKey=instance=>'tools.'+instance
export const instanceId=(id,source='external')=>id+':'+source
export const replies=['verified','localResponse','response']
const replyState=facts=>facts.provider==='loopback'?'localResponse':
  facts.provider==='openai' && facts.official===true?'verified':'response'

function externalIdentity(path) {
  const file=realpathSync(path)
  const st=statSync(file,{bigint:true})
  return hashOf([file,st.dev+':'+st.ino+':'+st.size+':'+st.ctimeNs,profileIdentity()])
}
// A one-off command has no account protocol. Bind the resolved executable and
// profile roots without guessing a service, login, or command version.
export function commandIdentity(store,space,agent) {
  if (!agent) return
  const spec=adapter(store.config,agent,space)
  const path=which(spec.bin)
  return hashOf([spec,path?externalIdentity(path):null,profileIdentity()])
}
function row(store,id,info,source,build) {
  const instance=instanceId(id,source)
  const managed=source==='managed'
  const path=managed && build?managedPath(store,build):info.path
  const connected=id==='codex' && !info.custom
  const session=!info.custom && builtinSessions.includes(id)
  const tool={id,instance,source,path,custom:info.custom,environment:'local',detected:!!path,connected,
    capabilities:{...info.capabilities,session,version:session,
      account:connected,login:connected,verification:connected,install:managed && supported},
    version:build?.version ?? null,compatibility:'unknown',account:'unverified',execution:'unverified',
    state:path?'detected':'missing',available:false}
  if (!session || !path) return tool
  try {
    const identity=managed?installIdentity(store,build):externalIdentity(path)
    if (managed && build.identity!==identity) throw new Error()
    tool.identity=identity
    const facts=store.get(factKey(instance))
    if (facts?.identity===identity) {
      const {accountRef,...safe}=facts
      Object.assign(tool,safe)
      // Older M2A builds could record a loopback response as verified.
      if (replies.includes(tool.execution)) {
        tool.execution=replyState(tool)
        if (replies.includes(tool.state)) tool.state=tool.execution
        if (tool.lastCheck) tool.lastCheck={...tool.lastCheck,state:tool.execution}
      }
      tool.available=connected && !!accountRef && tool.compatibility==='compatible' && tool.account==='signedIn' &&
        [...replies,'signedIn'].includes(tool.state)
    }
  } catch (e) { tool.state=e.code==='EACCES'?'permission':'damaged' }
  return tool
}

// Discovery stays passive, even on the first frame. The external entry
// always denotes the program selected by the existing adapter, not a scan
// of all shell aliases, history stores or user directories.
export function toolInstances(store,agents=availability(store)) {
  const list=Object.entries(agents).map(([id,info])=>row(store,id,info,'external'))
  if (!store.demo && agents.codex && !agents.codex.custom) {
    const {current}=installation(store)
    const local=row(store,'codex',{...agents.codex,path:null},'managed',current)
    const index=list.findIndex(t=>t.id==='codex')
    if (local.path && which(local.path) && list[index]?.path) {
      try {
        if (realpathSync(list[index].path)===realpathSync(local.path)) list.splice(index,1)
      } catch { /* A concurrently removed program will disappear on refresh. */ }
    }
    list.push(local)
  }
  return list.sort((a,b)=>Number(b.detected)-Number(a.detected))
}
export function toolInstance(store,instance) {
  const tool=toolInstances(store).find(t=>t.instance===instance)
  return check(tool?.connected && tool,'不支持此接入方式，请重新选择工具。')
}
export function toolCatalog(store) {
  const {previous,current}=installation(store)
  const releases=versions.map(release)
  const tools=toolInstances(store)
  const folder=toolRoot(store)
  const stamp=hashOf([tools,current,previous,releases,folder])
  return {tools,folder,releases,stamp,supported,previous:previous?.version??null,installed:current?.version??null}
}

export function toolBinding(store,space,agent,instance) {
  if (!instance) return
  check(!store.demo && agent==='codex' && space.kind==='local' && !space.environment && !space.runner && !space.container,
    '本次接入只适用于本机原目录。请重新选择执行环境和 AI 工具。')
  const t=toolInstance(store,instance)
  check(t.available,'请先在 AI 工具中检查版本和登录状态，再确认任务。')
  const {accountRef}=store.get(factKey(instance))
  return {instance,version:t.version,identity:t.identity,provider:t.provider,model:t.model,modelOverride:t.modelOverride,method:t.method,accountRef}
}

export function sameAccount(binding,info) {
  return info.account==='signedIn' && binding.accountRef===info.accountRef &&
    binding.method===info.method && binding.model===info.model && binding.modelOverride===info.modelOverride && binding.provider===info.provider
}

export function recordExecution(store,binding,state,source) {
  const key=factKey(binding.instance)
  const last=store.get(key)
  if (last?.identity!==binding.identity || !sameAccount(binding,last)) return
  if (state==='verified') state=replyState(last)
  store.set(key,{...last,state,execution:replies.includes(state)?state:'failed',
    lastCheck:{at:Date.now(),state,source}})
}
