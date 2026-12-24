import { realpathSync, statSync, lstatSync, constants, openSync, closeSync, readSync, fstatSync, linkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID, randomBytes, createHmac, createHash } from 'node:crypto'
import { check, which } from './common.mjs'
import { availability, adapter } from './harness.mjs'
import { hashOf, profileIdentity, builtinSessions } from './session-spec.mjs'
import { validateInstance } from './harness-policy.mjs'
import { childEnvironment } from './process.mjs'
import { installation, installIdentity, managedPath, profilePath, toolRoot, supported, release, versions } from './tool-install.mjs'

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

// A daemon restart must not change an unchanged profile. Keep the HMAC
// key separate from the DB, and publish it atomically on the first use of
// provider overrides. Do not export values or an unkeyed credential digest.
function localProfileKey(store) {
  const path=join(store.home,'.harness-key')
  const problem='无法核对本机配置标识，请检查资料库的私有文件权限。'
  if (!lstatSync(path,{throwIfNoEntry:false})) {
    const tmp=path+'.'+randomUUID()
    writeFileSync(tmp,randomBytes(32),{mode:0o600,flag:'wx'})
    try { linkSync(tmp,path) }
    catch (e) { if (e.code!=='EEXIST') throw e }
    finally { unlinkSync(tmp) }
  }
  const safe=st=>st.isFile() && st.nlink===1 && st.size===32 &&
    (!process.getuid || st.uid===process.getuid() && !(st.mode & 0o077))
  const before=lstatSync(path)
  check(safe(before),problem)
  const fd=openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st=fstatSync(fd),key=Buffer.alloc(32)
    check(safe(st) && st.ino===before.ino && st.dev===before.dev && readSync(fd,key,0,32,0)===32,problem)
    return key
  } finally { closeSync(fd) }
}

function environmentIdentity(store,id,passEnv) {
  const base=childEnvironment({runtime:'custom'})
  const env=childEnvironment({runtime:passEnv?'custom':id,passEnv})
  const changes=Object.entries(env).filter(([name])=>passEnv?.includes(name) || !Object.hasOwn(base,name) ||
    /(?:PROXY|SSL_CERT|NODE_EXTRA_CA_CERTS|XDG_CONFIG_HOME|XDG_DATA_HOME)/i.test(name)).sort()
  if (!changes.length) return null
  const key=localProfileKey(store)
  try { return createHmac('sha256',key).update(JSON.stringify([id,changes])).digest('hex') }
  finally { key.fill(0) }
}
function marker(path) {
  const file=lstatSync(path,{bigint:true,throwIfNoEntry:false})
  if (!file) return null
  const st=file.isSymbolicLink()?statSync(path,{bigint:true}):file
  return [file.ctimeNs,st.dev,st.ino,st.ctimeNs].join(':')
}
// The account API does not describe every local execution setting (hooks,
// tool servers, overrides). Pin the same profile the launch will actually
// use. Managed launches do not inherit an external provider or CODEX_HOME.
export function codexScope(store,tool,root) {
  const managed=tool.instance===managedId
  const base=managed?profilePath(store):process.env.CODEX_HOME || join(homedir(),'.codex')
  return hashOf([tool.instance,base,marker(join(base,'config.toml')),
    tool.method==='apiKey'?marker(join(base,'auth.json')):null,
    managed?environmentIdentity(store,managedId,[]):environmentIdentity(store,'codex'),
    root && marker(join(root,'.codex','config.toml'))])
}
// dsh creates two empty non-secret manifests on the first profile start.
// Treat only the exact shipped stubs from the inspected 0.2.1-rc.3 build as
// equivalent to absence. Read no credentials, history, or arbitrary YAML.
const defaultProfile=[
  ['cordis.patch.yml',217,'ef189a8c27db6d63930aa3046a3040482e952eafcb7487c644d508e8d461f027'],
  ['package.json',213,'563c0b6082748a6e93daad51514f01335c51fc9c44f5f88253383f18ac2557b5'],
  ['package.json',207,'d6511d00d6e12e0a83115fe34a71425d736f7cea71fb50fe3ebf4c35e602ccf2'],
]
function dshProfile(base,name) {
  const dir=join(base,'profiles',name)
  return [defaultProfile[0],defaultProfile[name==='acp'?2:1]].map(([file,size,expected])=>{
    const path=join(dir,file),value=marker(path)
    if (!value) return null
    const st=lstatSync(path)
    if (st.isFile() && st.nlink===1 && st.size===size && realpathSync.native(path)===path) {
      const fd=openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const buf=Buffer.alloc(size)
        const current=fstatSync(fd)
        if (current.isFile() && current.ino===st.ino && current.dev===st.dev && current.nlink===1 &&
          current.size===size && readSync(fd,buf,0,size,0)===size && createHash('sha256').update(buf).digest('hex')===expected &&
          marker(path)===value) return null
      } finally { closeSync(fd) }
    }
    return value
  })
}
export function profileScope(store,id,root) {
  const home=homedir(), env=process.env
  const base={dsh:env.DSH_HOME || join(home,'.dsh'),pi:env.PI_CODING_AGENT_DIR || join(home,'.pi','agent'),
    codex:env.CODEX_HOME || join(home,'.codex'),claude:env.CLAUDE_CONFIG_DIR || join(home,'.claude')}[id]
  const files={dsh:['config.json','config.toml','settings.json','auth.json','config.yaml','cordis.patch.yml','.credentials.yaml','settings.yaml'],
    codex:['config.toml','auth.json'],
    pi:['settings.json','models.json','auth.json'],claude:['settings.json','.credentials.json']}[id]
  const project={dsh:['.dsh/config.json','.dsh/settings.json','.dsh/config.toml','.dsh/cordis.patch.yml'],codex:['.codex/config.toml'],
    pi:['.pi/settings.json','.pi/models.json'],claude:['.claude/settings.json','.claude/settings.local.json','.mcp.json']}[id]
  return hashOf([id,profileIdentity(),base,files?.map(f=>marker(join(base,f))),environmentIdentity(store,id),
    id==='dsh' && ['acp','headless'].map(name=>dshProfile(base,name)),root && project?.map(f=>marker(join(root,f)))])
}
// A one-off command has no account protocol. Bind the resolved executable and
// profile roots without guessing a service, login, or command version.
export function commandIdentity(store,space,agent) {
  if (!agent) return
  const spec=adapter(store.config,agent,space)
  const path=which(spec.bin)
  return hashOf([spec,path?externalIdentity(path):null,profileIdentity()])
}
export function commandConfiguration(store,space,agent) {
  if (!agent) return
  if (Object.hasOwn(store.config.agents,agent)) {
    const pass=store.config.agents[agent].passEnv || []
    return hashOf([profileIdentity(),pass,environmentIdentity(store,'command:'+agent,pass)])
  }
  const spec=adapter(store.config,agent,space)
  const script=agent==='zcode' && spec.args[0]?.endsWith('/zcode.cjs')?marker(spec.args[0]):null
  return hashOf([profileScope(store,agent,space.root),script])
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
      if (accountRef) tool.configuration=hashOf(['account',instance,accountRef])
      // Older M2A builds could record a loopback response as verified.
      if (replies.includes(tool.execution)) {
        tool.execution=replyState(tool)
        if (replies.includes(tool.state)) tool.state=tool.execution
        if (tool.lastCheck) tool.lastCheck={...tool.lastCheck,state:tool.execution}
      }
      tool.available=connected && !!accountRef && tool.compatibility==='compatible' && tool.account==='signedIn' &&
        [...replies,'signedIn'].includes(tool.state)
      if (connected && facts.settings && facts.settings!==codexScope(store,tool)) {
        tool.state='profileChanged'
        tool.available=false
        tool.account='unverified'
      }
      if (!connected && facts.profile && facts.profile!==profileScope(store,id)) tool.state='profileChanged'
    }
  } catch (e) {
    tool.state=e.code==='EACCES'?'permission':'damaged'
    tool.available=false
  }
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
  return check(tool?.capabilities.version && tool,'不支持此接入方式，请重新选择工具。')
}
export const instanceReady=t=>t?.connected?t.available:!!(t?.capabilities.version && t.identity && t.profile &&
  t.version && t.compatibility==='compatible' && ['versionChecked','response'].includes(t.state))
export function toolCatalog(store) {
  const {previous,current}=installation(store)
  const releases=versions.map(release)
  const tools=toolInstances(store)
  const folder=toolRoot(store)
  const stamp=hashOf([tools,current,previous,releases,folder])
  return {tools,folder,releases,stamp,supported,previous:previous?.version??null,installed:current?.version??null}
}

export function toolBinding(store,space,agent,instance,pinSettings=true) {
  if (!instance) return
  validateInstance(store,space,agent,instance)
  const t=toolInstance(store,instance)
  check(instanceReady(t),'请先在 AI 工具中检查版本和登录状态，再确认任务。')
  if (!t.connected) return {instance,version:t.version,identity:t.identity,profile:profileScope(store,agent,space.root)}
  const {accountRef}=store.get(factKey(instance))
  return {instance,version:t.version,identity:t.identity,provider:t.provider,model:t.model,modelOverride:t.modelOverride,method:t.method,accountRef,
    ...(pinSettings?{settings:codexScope(store,t,space.root)}:{})}
}

export function sameAccount(binding,info) {
  return info.account==='signedIn' && binding.accountRef===info.accountRef &&
    binding.method===info.method && binding.model===info.model && binding.modelOverride===info.modelOverride && binding.provider===info.provider
}

// Protocol observations describe only the last successful run. Never store
// arguments, paths, conversation text, job ids, or cross-project examples.
function observed(store,runId,source,resumed) {
  const result=new Set([source==='session'?'interactive':'once'])
  if (!runId) return [...result]
  const events=store.many(`SELECT type,status,json_extract(metadata,'$.action') AS action FROM execution_events
    WHERE run_id=? AND type IN ('usage_updated','tool_completed','file_changed','step_completed','turn_completed')`,runId)
  for (const {type,status,action} of events) {
    result.add('events')
    if (type==='usage_updated') result.add('usage')
    if (type==='file_changed') result.add('write')
    if (type!=='tool_completed') continue
    result.add('toolEvents')
    if (status!=='completed') continue
    result.add('tools')
    const ability={read:'read',write:'write',edit:'write',mcp:'mcp',command:'commands',test:'commands'}[action]
    if (ability) result.add(ability)
  }
  if (source==='session') {
    if (resumed) result.add('resume')
    for (const r of store.many("SELECT kind FROM session_commands WHERE run_id=? AND delivery='accepted'",runId)) {
      if (r.kind==='steer') result.add('steering')
      if (r.kind==='follow_up') result.add('followUp')
    }
    for (const r of store.many('SELECT kind FROM session_requests WHERE run_id=?',runId))
      result.add(r.kind==='input'?'questions':'approval')
  }
  return [...result]
}

export function recordExecution(store,binding,state,source,runId,resumed=false) {
  // Account/profile observation can race removal of a local installation.
  // Telemetry cannot roll back the final result or trigger another attempt.
  try { updateObservation(store,binding,state,source,runId,resumed) }
  catch { /* A stale/unreadable profile will be checked again on use. */ }
}
function updateObservation(store,binding,state,source,runId,resumed) {
  const key=factKey(binding.instance)
  const last=store.get(key)
  if (last?.identity!==binding.identity || last.version!==binding.version) return
  if (binding.profile) {
    if (!last.profile || last.profile!==profileScope(store,binding.instance.split(':')[0])) return
    if (state==='verified') state='response'
  } else {
    if (!sameAccount(binding,last)) return
    if (state==='verified') state=replyState(last)
  }
  const features=replies.includes(state)?observed(store,runId,source,resumed):[]
  store.set(key,{...last,state,execution:replies.includes(state)?state:'failed',
    lastCheck:{at:Date.now(),state,source,features}})
}
