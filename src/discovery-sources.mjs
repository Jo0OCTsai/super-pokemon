import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, contains, foldedPath, which } from './common.mjs'
import { runProcess } from './process.mjs'
import { hashOf, compatibleVersion } from './session-spec.mjs'
import { profilePath } from './tool-install.mjs'
import { toolInstances } from './tool-registry.mjs'
import { listDialog, recordTime } from './discovery-protocol.mjs'
import { discoverInWorker } from './discovery-worker.mjs'
import { standardAlias, validDirectory } from './discovery-files.mjs'
import { zcodeProgram } from './harness.mjs'
import { destination } from './targets.mjs'

const sdkHash='48894c0380c5d6bbbaf937225cb38b6775535b11d44c39505183cbbc140265cd'
const claudeHelper=fileURLToPath(new URL('./discovery-claude.mjs',import.meta.url))
const sandbox='/usr/bin/sandbox-exec'
const deepSeekDesktop='/Applications/DeepSeek Harness.app/Contents'
const reasons={
  custom:'自定义程序未开放历史发现。',
  sdk:'指定的 Claude Agent SDK 不可用。取消 SPM_CLAUDE_SDK 后可直接读取 Claude Code 记录。',
  qoder:'未核实本机版本能否返回可靠的工作目录。',
}
function scope(store,t) {
  const home=homedir(),env=process.env
  if (t.id==='codex') {
    const profile=t.source==='managed'?profilePath(store):env.CODEX_SQLITE_HOME || env.CODEX_HOME || join(home,'.codex')
    return {location:join(profile,'state_5.sqlite')}
  }
  if (t.id==='dsh') return {location:join(env.DSH_HOME || join(home,'.dsh'),'sessions')}
  if (t.id==='zcode') {
    const values=[env.ZCODE_SESSION_DB_PATH,env.ZCODE_SESSION_DB].filter(Boolean)
    check(new Set(values).size<=1,'scope')
    const path=values[0] || '~/.zcode/cli/db/db.sqlite'
    return {location:path.startsWith('~/')?home+path.slice(1):path}
  }
  if (t.id==='pi') return {location:env.PI_CODING_AGENT_SESSION_DIR || join(env.PI_CODING_AGENT_DIR || join(home,'.pi','agent'),'sessions'),
    flat:!!env.PI_CODING_AGENT_SESSION_DIR}
  if (t.id==='claude') {
    // An adjacent npm package must not implicitly switch readers or widen
    // the read scope. The pinned SDK remains available by explicit opt-in.
    return {location:join(env.CLAUDE_CONFIG_DIR || join(home,'.claude'),'projects'),
      sdk:env.SPM_CLAUDE_SDK || null}
  }
}

// Passive: derive the display scope from the runtime, without opening any
// index, config, transcript or authentication file. Never accept an arbitrary
// program, arguments or history root from a WebView request.
export function discoverySources(store) {
  if (store.demo) return []
  return toolInstances(store).map(t=>{
    if (t.id!=='zcode' || t.custom) return t
    // ZCode.app may have a readable index even without a separate Node
    // installation. Never label the Node interpreter as the ZCode program.
    const path=zcodeProgram()
    if (!path) return t
    try {
      const file=realpathSync(path),st=lstatSync(file,{bigint:true})
      return {...t,detected:true,path,identity:hashOf([st.dev+':'+st.ino+':'+st.ctimeNs,file])}
    } catch { return t }
  }).filter(t=>t.detected).map(t=>{
    const {id,instance,source,path,version}=t
    const entry={id,instance,source,path,version}
    if (t.custom) return {...entry,reason:reasons.custom}
    if (!['codex','dsh','pi','claude','zcode'].includes(id)) return {...entry,reason:reasons[id]}
    if (!t.identity) return {...entry,reason:'程序已变化，请先重新检测。'}
    try {
      const fields=scope(store,t)
      const place=fields.location
      const expected=foldedPath(standardAlias(place))
      if (!validDirectory(place) || contains(expected,foldedPath(homedir())) ||
          source!=='managed' && (contains(foldedPath(store.home),expected) || contains(expected,foldedPath(store.home))))
        return {...entry,reason:'历史位置范围过大或与托管资料重叠。'}
      if (fields.sdk && (!validDirectory(fields.sdk) || !existsSync(fields.sdk))) return {...entry,reason:reasons.sdk}
      if ((id==='codex' || id==='dsh' || fields.sdk) && (process.platform!=='darwin' || !which(sandbox)))
        return {...entry,reason:'本机缺少只读隔离能力。'}
      const stamp=hashOf([instance,path,t.identity,fields])
      return {...entry,...fields,stamp}
    } catch { return {...entry,reason:'无法核实工具或历史位置。'} }
  })
}

function directoryAt(path) {
  const root=realpathSync.native(path)
  // Standard /tmp and /var aliases are used by macOS test & app sandboxes.
  const expected=standardAlias(path)
  check(foldedPath(root)===foldedPath(expected) && lstatSync(root).isDirectory(),'scope')
  return root
}

function historyAt(source) {
  const {location,id}=source
  if (id==='zcode') return join(directoryAt(dirname(location)),basename(location))
  if (id!=='codex') return directoryAt(location)
  const index=join(directoryAt(dirname(location)),basename(location))
  for (const suffix of ['','-shm','-wal']) {
    const stat=lstatSync(index+suffix,{throwIfNoEntry:false})
    check(stat?.isFile() && stat.nlink===1,'index')
  }
  return index
}

// A workspace identity belongs to the environment that owns the directory.
// It is only a hint. Reading a local index must never open an SSH connection.
function zcodeLocation(identity,cwd) {
  const ssh=/^remote:ssh:([^:]+):(\d{1,5}):([^:]*):(\/.*)$/u.exec(identity)
  const docker=/^remote:docker:([^:]+):(\/.*)$/u.exec(identity)
  try {
    if (ssh && ssh[4]===cwd && Number(ssh[2])>0 && Number(ssh[2])<=65535) {
      const {ssh:host}=destination({ssh:(ssh[3]?ssh[3]+'@':'')+ssh[1],root:cwd})
      return {ssh:host,port:Number(ssh[2])}
    }
    if (docker && docker[2]===cwd) return {container:destination({container:docker[1],root:cwd}).container}
  } catch { /* unsupported host or container spelling */ }
}

// The official program can manage its own *temporary* profile, never the
// original one. Parameterized paths are data, not sandbox policy fragments.
function readOnlyLaunch(cwd,source,history,bin,args) {
  const parameters=[]
  function param(file) {
    const key='p'+parameters.length
    parameters.push('-D',key+'='+file)
    return '(param "'+key+'")'
  }
  const program=realpathSync(bin)
  const node=which('node')
  const allowed=['(literal '+param(program)+')']
  const bundle=program.match(/^(.+\/node_modules\/@(?:deepseek-ai\/dsh|openai))\//u)?.[1]
  if (bundle) allowed.push('(subpath '+param(bundle)+')')
  if (source.id==='dsh' && program===join(deepSeekDesktop,'Resources/runtime/cli/bin/dsh'))
    allowed.push('(subpath '+param(deepSeekDesktop)+')')
  if (node) allowed.push('(literal '+param(realpathSync(node))+')')
  if (source.id==='claude') allowed.push('(literal '+param(claudeHelper)+')')
  const reads=!history?'':source.id==='codex'?['','-wal','-shm'].map(s=>'(literal '+param(history+s)+')').join(' '):
    '(subpath '+param(history)+')'
  const policy=`(version 1)
    (allow default)
    (deny network*)
    (deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))
    (deny file-read-data file-write* (subpath "/"))
    (allow file-read-data (literal "/") (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib")
      (subpath "/System") (subpath "/Library/Apple") (subpath "/private/etc") (subpath "/private/var/db/timezone")
      (subpath "/dev") ${allowed.join(' ')} ${reads})
    (allow file-read-data file-write* (subpath ${param(cwd)}) (literal "/dev/null"))`
  const profile=join(cwd,'profile')
  return {bin:sandbox,args:[...parameters,'-p',policy,program,...args],cwd,isolated:true,input:'',
    env:{HOME:cwd,CFFIXED_USER_HOME:cwd,TMPDIR:cwd,LANG:'en_US.UTF-8',SUPER_POKEMON_WORKER:'1',
      PATH:(node?dirname(node)+':':'')+'/usr/bin:/bin',CODEX_HOME:profile,CLAUDE_CONFIG_DIR:profile,
      DSH_HOME:profile,DSH_PERMISSION_MODE:'read-only',DISABLE_TELEMETRY:'1'}}
}

const codexArgs=[
  '-c','check_for_update_on_startup=false','-c','analytics.enabled=false','-c','cli_auth_credentials_store="file"',
  '-c','features.hooks=false','-c','features.memories=false','-c','features.apps=false','-c','project_doc_max_bytes=0',
  '-c','mcp_servers={}','app-server','--listen','stdio://',
]

function current(store,source) {
  const entry=discoverySources(store).find(t=>t.instance===source?.instance)
  check(entry?.stamp && source.stamp===entry.stamp,'changed')
  return entry
}

async function claudeList(cwd,source,history,signal,onPage) {
  const file=source.sdk
  const st=lstatSync(file)
  check(st.isFile() && st.nlink===1 && st.size===1552796,'sdk')
  const bytes=readFileSync(file)
  check(createHash('sha256').update(bytes).digest('hex')===sdkHash,'sdk')
  const sdk=join(cwd,'sdk.mjs')
  writeFileSync(sdk,bytes,{flag:'wx',mode:0o600})
  symlinkSync(history,join(cwd,'profile','projects'))
  const launch=readOnlyLaunch(cwd,source,history,process.execPath,[claudeHelper,sdk])
  const result=await runProcess({...launch,probe:true,probeLimit:2000000},{agent:'claude',signal,timeoutMs:15000})
  signal.throwIfAborted()
  const {rows,skipped,truncated}=JSON.parse(result)
  check(Array.isArray(rows) && rows.length<=300 && Number.isSafeInteger(skipped),'sdk')
  const valid=rows.filter(r=>validDirectory(r.cwd) && /^[a-f0-9]{64}$/.test(r.key))
  onPage(valid.map(({key,cwd,at})=>({key,cwd,at:recordTime(at)})),skipped+rows.length-valid.length)
  return {truncated:!!truncated}
}

async function readSelected(store,selection,signal,onPage) {
  signal.throwIfAborted()
  const source=current(store,selection)
  const {id,path}=source
  const history=historyAt(source)
  if (id==='zcode') {
    const result=await discoverInWorker({kind:id,root:history},signal,({row})=>{
      const hint=row.remote && zcodeLocation(row.remote,row.cwd)
      if (!validDirectory(row.cwd) || row.remote && !hint) return onPage([],1)
      onPage([{cwd:row.cwd,key:row.key,at:recordTime(row.at),...(hint && {hint})}],0)
    })
    current(store,source)
    return result
  }
  if (id==='pi' || id==='claude' && !source.sdk) {
    const result=await discoverInWorker({kind:id,root:history,flat:source.flat},signal,
      ({row})=>onPage([{...row,at:recordTime(row.at)}],0))
    current(store,source)
    return result
  }
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'spm-list-')))
  try {
    mkdirSync(join(cwd,'profile'),{mode:0o700})
    if (id==='claude') {
      const result=await claudeList(cwd,source,history,signal,onPage)
      current(store,source)
      return result
    }
    const probe=readOnlyLaunch(cwd,source,null,path,['--version'])
    const versionText=await runProcess({...probe,probe:true},{agent:id,signal,timeoutMs:6000})
    const codex=id==='codex'
    const version=(codex?/^codex-cli (\S+)$/:/^(?:dsh )?v?(\S+)$/).exec(versionText.trim())?.[1]
    const supported=codex?compatibleVersion({bin:id},version) && /^0\.(179|180)\./.test(version):
      ['0.2.1-rc.3','0.3.0-rc.4'].includes(version)
    check(supported && (source.source!=='managed' || source.version===version),'version')
    current(store,source)
    check(historyAt(source)===history,'changed')
    symlinkSync(history,join(cwd,'profile',codex?'state_5.sqlite':'sessions'))
    const launch=readOnlyLaunch(cwd,source,history,path,codex?codexArgs:['--profile','acp'])
    const dialog=listDialog({id,version,signal},onPage)
    const result=await runProcess({...launch,dialog},{agent:id,signal,timeoutMs:15000})
    current(store,source)
    return {truncated:result==='partial'}
  } finally { rmSync(cwd,{recursive:true,force:true}) }
}

// Errors are a closed set. The caller never receives process output or any
// protocol diagnostic that may contain a session title, path or prompt.
export async function readHistory(store,selection,signal,onPage) {
  try { return await readSelected(store,selection,signal,onPage) }
  catch (e) {
    signal.throwIfAborted()
    return {issue:['version','sdk','changed','index','scope'].includes(e.message)?e.message:
      e.code==='ENOENT'?'absent':e.code==='EACCES'?'inaccessible':'protocol'}
  }
}
