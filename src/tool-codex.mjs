import { dirname, join, delimiter } from 'node:path'
import { homedir } from 'node:os'
import { lstatSync } from 'node:fs'
import { check, redact } from './common.mjs'
import { cliVersion } from './targets.mjs'
import { hashOf, sessionClientVersion, sessionSpec, compatibleVersion } from './session-spec.mjs'
import { SessionPeer, SessionError } from './session-wire.mjs'
import { runProcess } from './process.mjs'
import { modelIssue } from './protocol.mjs'
import { profilePath, officialExecutable } from './tool-install.mjs'

export class ToolFailure extends Error {
  constructor(state) { super('请在 AI 工具中核对状态。'); this.state=state }
}
export function issueOf(error) {
  if (error instanceof ToolFailure) return error.state
  if (error instanceof SessionError && error.issue) return error.issue
  if (['EACCES','EPERM'].includes(error?.code)) return 'permission'
  return 'unknown'
}

// The managed profile never inherits a provider, Key or alternate CODEX_HOME.
// Use the same options for account inspection, verification and real work.
export function codexLaunch(store,tool,spec) {
  const managed=tool.instance==='codex:managed'
  const helpers=managed && join(dirname(tool.path),'../codex-path')
  if (helpers && helpers.includes(delimiter)) throw new ToolFailure('unknown')
  const options=['-c','check_for_update_on_startup=false']
  if (managed) options.push('-c','cli_auth_credentials_store="keyring"')
  // exec can prefer CODEX_API_KEY over the account seen by app-server.
  // A conflicting override is not a verified login for this installation.
  else if (process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY) throw new ToolFailure('unknown')
  if (tool.modelOverride) options.push('-c','model="'+tool.modelOverride+'"')
  return {...spec,bin:tool.path,args:[...options,...spec.args],runtime:managed?'custom':'codex',
    env:{...spec.env,SUPER_POKEMON_WORKER:'1',...(managed?{CODEX_HOME:profilePath(store),
      PATH:[helpers,...(process.env.PATH || '/usr/bin:/bin').split(delimiter)
        .filter(p=>p.startsWith('/'))].join(delimiter)}:{})}}
}

export function browserLoginUrl(raw) {
  const url=new URL(raw)
  const callback=new URL(url.searchParams.get('redirect_uri'))
  check(url.origin==='https://auth.openai.com' && !url.username && !url.password &&
    url.pathname==='/oauth/authorize' && !url.hash && url.href.length<8192 &&
    ['redirect_uri','state','client_id','code_challenge','response_type','code_challenge_method']
      .every(k=>url.searchParams.getAll(k).length===1 && url.searchParams.get(k)) &&
    url.searchParams.get('response_type')==='code' && url.searchParams.get('code_challenge_method')==='S256' &&
    ['127.0.0.1','localhost'].includes(callback.hostname) && callback.protocol==='http:' && callback.port &&
    !callback.username && !callback.password && !callback.search && !callback.hash && callback.pathname==='/auth/callback','非官方登录地址。')
  return url.href
}

export async function codexVersion(store,tool,cwd,signal) {
  const spec=codexLaunch(store,tool,{args:[],cwd,input:'',probe:true})
  const text=await runProcess({...spec,args:['--version']},{agent:'codex',signal,timeoutMs:8000})
  const version=/^codex-cli (\S+)$/.exec(text.trim())?.[1]
  if (!cliVersion(version)) throw new ToolFailure('unknown')
  const official=typeof tool.official==='boolean'?tool.official:await officialExecutable(tool.path,signal)
  return {version,compatible:compatibleVersion({bin:'codex'},version),official}
}

// Only the classification and a non-secret account reference may leave the
// peer. Never ask for tokens, rate-limit refreshes, or a list of threads.
function accountInfo(raw,cfg,tool,store) {
  if (typeof raw?.requiresOpenaiAuth!=='boolean' || !cfg) throw new ToolFailure('unknown')
  if (tool.source==='managed' && cfg.cli_auth_credentials_store!=='keyring') throw new ToolFailure('permission')
  const provider=cfg.model_provider || 'openai'
  if (provider!=='openai' || !raw.requiresOpenaiAuth) throw new ToolFailure('unknown')
  if (cfg.model_providers?.openai || cfg.chatgpt_base_url && !/^https:\/\/chatgpt\.com\/backend-api\/?$/.test(cfg.chatgpt_base_url))
    throw new ToolFailure('unknown')
  const model=cfg.model ?? null
  if (model!=null && (typeof model!=='string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(model) || redact(model)!==model || /^(sk-|gh[pousr]_|eyJ)/i.test(model)))
    throw new ToolFailure('unknown')
  if (tool.modelOverride && model!==tool.modelOverride) throw new ToolFailure('unknown')
  const external=tool.source==='external'
  const envEndpoint=external && process.env.OPENAI_BASE_URL
  if (envEndpoint && cfg.openai_base_url && envEndpoint!==cfg.openai_base_url) throw new ToolFailure('unknown')
  const endpoint=cfg.openai_base_url || envEndpoint || null
  // Do not silently label custom services as OpenAI. A local API endpoint
  // can be used by external installations with an existing API credential.
  const local=external && endpoint && /^http:\/\/(localhost|127\.0\.0\.1):\d+\/v1\/?$/.test(endpoint)
  if (endpoint && !local && !/^https:\/\/api\.openai\.com\/v1\/?$/.test(endpoint)) throw new ToolFailure('unknown')
  if (local && raw.account?.type!=='apiKey' && raw.account!==null) throw new ToolFailure('unknown')
  const info={provider:local?'loopback':provider,model,modelOverride:tool.modelOverride || null}
  if (raw.account===null) return {...info,account:'signedOut'}
  const method=raw.account?.type
  if (!['chatgpt','apiKey'].includes(method)) throw new ToolFailure('unknown')
  if (method==='chatgpt' && !raw.userId && !raw.account.email) throw new ToolFailure('unknown')
  const profile=tool.source==='managed'?profilePath(store):process.env.CODEX_HOME || join(homedir(),'.codex')
  // A key is opaque in the official account response. Compare file metadata
  // if available, without opening a credential file or hashing a secret.
  let file=null
  if (method==='apiKey') {
    const stat=lstatSync(join(profile,'auth.json'),{bigint:true,throwIfNoEntry:false})
    if (stat) file=[stat.dev,stat.ino,stat.ctimeNs].join(':')
  }
  const accountRef=hashOf([profile,method,raw.userId,raw.account.email,raw.account.workspaceName,file,
    cfg.cli_auth_credentials_store,endpoint,store.get('tools.login.'+tool.instance)])
  return {...info,account:'signedIn',method,accountRef}
}

export async function readCodexAccount(peer,store,tool,cwd) {
  const cfg=(await peer.call('config/read',{includeLayers:false,cwd})).config
  return accountInfo(await peer.call('account/read',{refreshToken:false}),cfg,tool,store)
}

export async function codexAccount(store,tool,cwd,op) {
  const {signal,action}=op
  const login=action==='login' || action==='key'
  const launch=codexLaunch(store,tool,{...sessionSpec(store.config,{mode:'plan'},'codex'),cwd})
  let peer,loginId,complete,result,closed=false,cancelled=false
  const notifications=new Map()
  function onEvent({method,params:p}) {
    if (method!=='account/login/completed' || !login || !p || cancelled) return
    const result=p.success===true?'done':modelIssue(p.error) || 'authFailed'
    if (notifications.size<8) notifications.set(p.loginId,result)
    if (loginId && p.loginId===loginId) complete?.(result)
  }
  async function interact() {
    const init=await peer.call('initialize',{clientInfo:{name:'super_pokemon',title:'Super Pokémon',version:sessionClientVersion}})
    if (typeof init?.userAgent!=='string' || !init.userAgent.includes('/'+tool.version+' ')) throw new ToolFailure('incompatible')
    peer.notify('initialized',{})
    const read=()=>readCodexAccount(peer,store,tool,cwd)
    const before=await read()
    if (action==='logout') {
      check(tool.source==='managed' && before.account==='signedIn' && before.accountRef===op.accountRef,'账号已改变。')
      signal.throwIfAborted()
      await peer.call('account/logout')
      const after=await read()
      if (after.account!=='signedOut') throw new ToolFailure('unknown')
      return after
    }
    if (!login || before.account!=='signedOut') return before
    check(before.provider==='openai','请在外部工具中配置本地服务。')
    signal.throwIfAborted()
    if (action==='key') {
      check(tool.source==='managed' && /^sk-[A-Za-z0-9_-]{16,500}$/.test(op.key),'密钥格式不正确。')
      const response=await peer.call('account/login/start',{type:'apiKey',apiKey:op.key})
      check(response?.type==='apiKey','凭据未保存。')
    } else {
      const start=await peer.call('account/login/start',{type:'chatgpt'})
      check(start?.type==='chatgpt' && typeof start.loginId==='string' && start.loginId.length>0 && start.loginId.length<=160,'登录未开始。')
      loginId=start.loginId
      signal.throwIfAborted()
      const url=browserLoginUrl(start.authUrl)
      const done=new Promise(resolve=>{complete=resolve})
      op.open(url)
      const outcome=notifications.get(loginId) ?? await done
      if (outcome!=='done') throw new ToolFailure(outcome || 'unknown')
    }
    signal.throwIfAborted()
    store.set('tools.login.'+tool.instance,op.id)
    const after=await read()
    if (after.method!==(action==='key'?'apiKey':'chatgpt')) throw new ToolFailure('unknown')
    return after
  }
  const dialog={
    start(stdin,_events,finish,stop) {
      peer=new SessionPeer('codex',stdin,{onEvent,onError:stop})
      interact().then(value=>{if (!closed && !cancelled) {result=value;finish()}},stop)
    },
    write(chunk) { peer.write(chunk) },
    interrupt() {
      cancelled=true
      if (!loginId || closed) return false
      peer.call('account/login/cancel',{loginId},{timeout:1200}).catch(()=>{}).finally(()=>peer.stdin.end())
      return true
    },
    end() { peer.end();check(result && !cancelled,'未完成账号检查。');return 'ok' },
    dispose() { closed=true;complete?.(false);peer?.dispose() },
  }
  let issue
  try {
    await runProcess({...launch,dialog,onIssue:value=>{issue=value}},{agent:'codex',signal,timeoutMs:login?300000:18000})
  } catch (e) {
    if (issue && !(e instanceof ToolFailure)) throw new ToolFailure(issue)
    throw e
  }
  return result
}
