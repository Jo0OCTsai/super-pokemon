import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, redact } from './common.mjs'
import { launchSpec } from './harness.mjs'
import { compatibleVersion } from './session-spec.mjs'
import { cliVersion } from './targets.mjs'
import { runProcess } from './process.mjs'
import { ToolFailure, codexAccount, codexVersion, codexLaunch, issueOf } from './tool-codex.mjs'
import { changeInstall, cleanInstall, supported, InstallError, ensureIdle } from './tool-install.mjs'
import { managedId, factKey, toolCatalog, toolInstance, sameAccount, recordExecution, instanceReady, profileScope, codexScope } from './tool-registry.mjs'

const installations=['install','repair','update','rollback','uninstall']
const managers=new WeakMap()
const temporary=async fn=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-tool-')))
  try { return await fn(dir) } finally { rmSync(dir,{recursive:true,force:true}) }
}

function unchanged(store,tool) {
  const current=toolCatalog(store).tools.find(t=>t.instance===tool.instance)
  if (!tool.identity || current?.identity!==tool.identity) throw new ToolFailure('damaged')
}

// Other adapters expose a version gate for interactive sessions. Passing it
// says nothing about login, model access or the success of a one-shot task.
async function versionOf(store,tool,signal,cwd) {
  unchanged(store,tool)
  const output=await runProcess({bin:tool.path,args:['--version'],cwd,input:'',probe:true,
    runtime:'custom',env:{SUPER_POKEMON_WORKER:'1'}},{agent:tool.id,signal,timeoutMs:8000})
  unchanged(store,tool)
  const version=/^v?(\S+?)(?: \(Claude Code\))?$/.exec(output.trim())?.[1]
  if (!cliVersion(version)) throw new ToolFailure('unknown')
  return version
}
async function externalVersion(store,tool,signal,cwd) {
  const facts={identity:tool.identity,checkedAt:Date.now()}
  try {
    const version=await versionOf(store,tool,signal,cwd)
    Object.assign(facts,{version,state:'versionChecked',profile:profileScope(store,tool.id),
      compatibility:compatibleVersion({bin:tool.id},version)?'compatible':'incompatible'})
  } catch (error) {
    facts.state=issueOf(error)
    throw error
  } finally { if (!signal.aborted) store.set(factKey(tool.instance),facts) }
}

// Recheck the selected account in the real working directory before sending
// a task. A changed provider, account, model or executable requires review.
export async function prepareTool(store,binding,spec,signal) {
  const tool=toolInstance(store,binding.instance)
  unchanged(store,tool)
  const fail=()=>{ throw new ToolFailure('unknown') }
  if (tool.identity!==binding.identity || !instanceReady(tool)) fail()
  if (!tool.connected) {
    try {
      if (await versionOf(store,tool,signal,spec.cwd)!==binding.version || profileScope(store,tool.id,spec.cwd)!==binding.profile) fail()
      return {...spec,bin:tool.path}
    } catch (error) {
      if (!signal.aborted && store.get(factKey(tool.instance))?.identity===binding.identity)
        store.set(factKey(tool.instance),{identity:tool.identity,state:issueOf(error)})
      throw error
    }
  }
  try {
    const current=await codexVersion(store,tool,spec.cwd,signal)
    if (!current.compatible || current.version!==binding.version) fail()
    const actual=await codexAccount(store,tool,spec.cwd,{action:'check',signal})
    if (!sameAccount(binding,actual) || binding.settings && codexScope(store,tool,spec.cwd)!==binding.settings) fail()
    unchanged(store,tool)
    return codexLaunch(store,tool,spec)
  } catch (error) {
    if (!signal.aborted && store.get(factKey(tool.instance))?.accountRef===binding.accountRef)
      store.set(factKey(tool.instance),{identity:tool.identity,state:issueOf(error)})
    throw error
  }
}

async function inspect(store,tool,op,cwd) {
  const {signal,action}=op
  unchanged(store,tool)
  const key=factKey(tool.instance)
  const last=store.get(key)
  const facts={identity:tool.identity,checkedAt:Date.now()}
  try {
    const {version,compatible,official}=await codexVersion(store,tool,cwd,signal)
    Object.assign(facts,{version,official,compatibility:compatible?'compatible':'incompatible'})
    if (!compatible) throw new ToolFailure('incompatible')
    if (tool.source==='managed' && version!==tool.version) throw new ToolFailure('damaged')
    signal.throwIfAborted()
    unchanged(store,tool)
    const info=await codexAccount(store,{...tool,version,modelOverride:op.model},cwd,op)
    signal.throwIfAborted()
    unchanged(store,tool)
    const settings=codexScope(store,{...tool,...info})
    Object.assign(facts,info,{state:info.account,settings})
    const unchangedSettings=!last?.settings || last.settings===settings
    if (unchangedSettings && last?.identity===tool.identity && last.version===version && sameAccount(last,info) && last.lastCheck) {
      facts.lastCheck=tool.lastCheck
      facts.execution=tool.execution
      // An account lookup cannot turn a failed model call into success.
      if (action!=='verify' && tool.lastCheck.state!=='cancelled') facts.state=tool.lastCheck.state
    }
    if (action==='verify' && (!unchangedSettings || !last?.accountRef || !sameAccount(last,info) || version!==last.version))
      throw new ToolFailure('unknown')
  } catch (e) {
    facts.state=signal.aborted?(['login','key'].includes(action)?'loginCancelled':'cancelled'):issueOf(e)
    store.set(key,facts)
    throw e
  }
  if (action!=='verify') {
    store.set(key,facts)
    return
  }
  // Fixed, ephemeral read-only call. No project, workbench notes, transcripts
  // or verification output are stored. Only the terminal classification is kept.
  const launch=launchSpec(store.config,{kind:'local',root:cwd,mode:'plan'},'codex',
    'Reply only with OK. Do not use tools, read files, or perform any other action.')
  launch.args.splice(1,0,'--no-subagents','-c','features.shell_tool=false','-c','features.unified_exec=false',
    '-c','features.hooks=false','-c','features.memories=false','-c','features.apps=false',
    '-c','web_search="disabled"','-c','project_doc_max_bytes=0','-c','mcp_servers={}')
  const spec=codexLaunch(store,{...tool,...facts},launch)
  let issue
  spec.onIssue=value=>{ issue=value }
  const binding={...facts,instance:tool.instance}
  try {
    const result=await runProcess(spec,{signal,agent:'codex',timeoutMs:60000,beforeSend:()=>{
      unchanged(store,tool)
      if (codexScope(store,{...tool,...facts})!==facts.settings) throw new ToolFailure('unknown')
    }})
    signal.throwIfAborted()
    unchanged(store,tool)
    if (result.trim()!=='OK') throw new ToolFailure('unknown')
    recordExecution(store,binding,'verified','probe')
  } catch (e) {
    const state=signal.aborted?'cancelled':issue || issueOf(e)
    recordExecution(store,binding,state,'probe')
    throw new ToolFailure(state)
  }
}

// Background operations outlive a view. Only a fresh, local request can
// start one. Polling reads summaries and never launches a program.
export function toolsFor(store) {
  if (!managers.has(store)) managers.set(store,new ToolManager(store))
  return managers.get(store)
}

// Only the daemon that acquired the data directory may recover operations.
// Never restart a browser login or replay a model call on account of a crash.
export function recoverTools(store) {
  if (store.demo) return
  const last=store.get('tools.last')
  if (last?.state==='pending') store.tx(()=>{
    if (['login','key','logout','verify'].includes(last.action)) store.set(factKey(last.instance),null)
    store.set('tools.last',{...last,state:'interrupted',finishedAt:Date.now()})
  })
  try { cleanInstall(store) }
  catch { store.set('tools.last',{instance:managedId,state:'cleanup',finishedAt:Date.now()}) }
}

export class ToolManager {
  constructor(store) { this.store=store }
  status() {
    const data=toolCatalog(this.store)
    const op=this.op
    const result=this.store.get('tools.last')
    return {...data,operation:op?{id:op.id,instance:op.instance,phase:op.phase,percent:op.percent}:null,
      result:!op && result?.state==='pending'?{...result,state:'interrupted'}:result}
  }
  cancel(id) {
    check(this.op && this.op.id===id,'操作已结束。')
    this.op.controller.abort()
    return this.status()
  }
  start(data,open) {
    const {action,instance,version,confirm,stamp}=data
    const store=this.store
    check(!store.demo && process.env.SUPER_POKEMON_WORKER!=='1','当前环境不能管理真实工具。')
    check(!this.op,'请等待当前操作完成或取消。')
    const catalog=toolCatalog(store)
    check(stamp===catalog.stamp,'工具状态已改变，请重新检测并确认。')
    const tool=catalog.tools.find(t=>t.instance===instance)
    check(tool?.connected || action==='version' && tool?.capabilities.version,'不支持此接入方式，请重新选择工具。')
    const installation=installations.includes(action)
    check(installation || ['check','login','key','verify','logout'].includes(action) ||
      action==='version' && !tool.connected,'不支持该操作。')
    check(action==='check' || confirm===true,'请先确认来源、登录方式或调用费用。')
    if (installation) {
      check(instance===managedId && supported,'只能管理 Apple 芯片 Mac 上的托管版本。')
      if (['install','repair','update'].includes(action))
        check(catalog.releases.some(r=>r.version===version),'请重新选择已核验的版本。')
    } else {
      check(tool.detected && tool.identity,'请先安装或修复程序。')
      if (action==='login' || action==='key') {
        check(tool.account==='signedOut' && tool.provider==='openai' && (action==='login'?typeof open==='function':instance===managedId),
          '请重新检查登录状态。已有账号不会被覆盖。')
        if (action==='key') check(typeof data.key==='string' && /^sk-[A-Za-z0-9_-]{16,500}$/.test(data.key),
          '密钥格式不正确，请重新输入 OpenAI API Key。')
      }
      if (action==='logout') check(instance===managedId && tool.account==='signedIn','只能退出已登录的托管账号。')
      if (action==='verify') check(tool.account==='signedIn','请先检查登录状态。')
    }
    const model=data.model || null
    check(!model || action==='check' && typeof model==='string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(model) &&
      redact(model)===model && !/^(sk-|gh[pousr]_|eyJ)/i.test(model),'模型名称无效，请勿输入凭据。')
    const controller=new AbortController()
    const op={instance,action,controller,signal:controller.signal,id:randomUUID(),open,
      model:action==='check'?model:tool.modelOverride,key:action==='key'?data.key:null,
      phase:installation?'installing':action==='verify'?'verifying':['check','version'].includes(action)?'checking':action==='logout'?'loggingOut':'loggingIn'}
    const record={instance,action,state:'pending',id:op.id,
      ...(['install','repair','update'].includes(action)?{version}:{})}
    store.tx(()=>{
      if (action==='logout') {
        ensureIdle(store)
        op.accountRef=store.get(factKey(instance)).accountRef
        // Block new approvals before the official logout call.
        store.set(factKey(instance),null)
      }
      store.set('tools.last',record)
    })
    this.op=op
    op.done=Promise.resolve().then(async()=>{
      let state='done'
      try {
        if (installation) await changeInstall(store,action,version,op)
        else await temporary(cwd=>action==='version'?externalVersion(store,tool,op.signal,cwd):inspect(store,tool,op,cwd))
      } catch (error) {
        state=op.closing?'interrupted':op.signal.aborted?(['login','key'].includes(action)?'loginCancelled':'cancelled'):
          error instanceof InstallError?error.state:
          installation?(issueOf(error)==='permission'?'permission':
            op.phase==='downloading' && ['TypeError','TimeoutError'].includes(error.name)?'network':'installFailed'):issueOf(error)
      } finally {
        op.key=null
        this.op=null
        store.set('tools.last',{...record,state,finishedAt:Date.now()})
      }
    })
    op.done.catch(()=>{})
    return this.status()
  }
  async close() {
    if (this.op) this.op.closing=true
    this.op?.controller.abort()
    await this.op?.done
  }
}
