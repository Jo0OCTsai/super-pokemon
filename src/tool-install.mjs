// Release pins come from @openai/codex's darwin-arm64 optional dependency.
// No registry lookup, lifecycle scripts, shell installer or mutable URL at runtime.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, lstatSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { check, contains, privateDir, root } from './common.mjs'
import { uuid } from './targets.mjs'

const run=promisify(execFile)
const signature=['--verify','--strict','-R=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"']
// A shell wrapper can relay a perfectly valid-looking protocol. Keep its
// reply distinct from a call made by an identified OpenAI executable.
export async function officialExecutable(path,signal) {
  if (process.platform!=='darwin') return false
  try {
    await run('/usr/bin/codesign',[...signature,realpathSync(path)],{signal,timeout:15000,maxBuffer:8192,
      env:{PATH:'/usr/bin:/bin'}})
    return true
  } catch { signal.throwIfAborted();return false }
}
const members=['bin/codex','bin/codex-code-mode-host','codex-path/rg']
const pins={
  '0.180.0':{bytes:147801584, integrity:'19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==',
    files:['80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c',
      '00038cc642d3e9ffe1d0418f984aa3c2947639db734116958d767293149fecad',
      '0ae3c100a34a2038f67ea4d9d28c7a4c545b35f64f3d3cb7446398b5dc1c7d71']},
  '0.179.0':{bytes:146070789, integrity:'JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==',
    files:['dff4bebb18d09865a49a8175b4872cbeebeef752e60cdce0d061fa94ad5ab7bf',
      '688664cd7a94fd10e14f5620356fef2114141ddd419e0da50c7d6aacffd332cf',
      '8add767c59552481cb779f1ff74897d9dee97968b19bd88e06bc17abfd792443']},
}
export const versions=Object.keys(pins)
export const supported=process.platform==='darwin' && process.arch==='arm64'
export function release(version) {
  check(Object.hasOwn(pins,version),'没有经过核验的安装版本。')
  return {version,bytes:pins[version].bytes,arch:'darwin-arm64',
    url:'https://registry.npmjs.org/@openai/codex/-/codex-'+version+'-darwin-arm64.tgz'}
}
export const toolRoot=store=>join(store.home,'ai-tools','codex')
export const profilePath=store=>join(toolRoot(store),'profile')
export const installation=store=>store.get('tools.codex.installation',{})
const directory=(store,build)=>join(toolRoot(store),'build-'+check(uuid(build.slot) && build.slot,'安装记录异常。'))
export const managedPath=(store,build)=>join(directory(store,build),members[0])

// Refuse substituted parents, including on cleanup. The profile belongs to
// Codex and is never removed when removing/replacing executable files.
function prepare(store) {
  const bundle=root.match(/^(.*\.app)\/Contents\//)?.[1]
  check(!bundle || !contains(bundle,store.home),'不能在应用包内安装工具。')
  check(privateDir(store.home)===store.home,'资料目录已变化。')
  for (const path of [join(store.home,'ai-tools'),toolRoot(store),profilePath(store)])
    check(privateDir(path)===path,'托管目录不可用。')
}
function plain(path,dir=true) {
  const stat=lstatSync(path,{bigint:true})
  check((dir?stat.isDirectory():stat.isFile() && stat.nlink===1n && (stat.mode & 0o100n)!==0n) &&
    realpathSync(path)===path && stat.uid===BigInt(process.getuid()),'安装文件已变化。')
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')
}
export function installIdentity(store,build) {
  release(build.version)
  const path=directory(store,build)
  plain(path)
  const profile=plain(profilePath(store)).split(':').slice(0,2)
  return createHash('sha256').update(JSON.stringify([profile,...members.map(name=>plain(join(path,name),false))])).digest('hex')
}
// The daemon owns the installation lock. Only remove slots it explicitly
// journaled, never discover candidates by listing the user's directories.
const cleanupKey='tools.codex.cleanup'
export function cleanInstall(store) {
  const slots=store.get(cleanupKey,[])
  if (!slots.length) return
  const {current,previous}=installation(store)
  for (const slot of slots) {
    check(uuid(slot) && slot!==current?.slot && slot!==previous?.slot,'请检查托管目录。')
    for (const prefix of ['install-','build-']) {
      const path=join(toolRoot(store),prefix+slot)
      if (!lstatSync(path,{throwIfNoEntry:false})) continue
      plain(path)
      rmSync(path,{recursive:true})
    }
  }
  store.set(cleanupKey,[])
}
async function download(file,pin,signal,progress) {
  const {url,bytes}=pin
  const response=await fetch(url,{signal,redirect:'error',credentials:'omit'}).catch(()=>{
    throw new InstallError('network','无法连接官方来源。')
  })
  if (response.status!==200) throw new InstallError('network','官方来源不可用。')
  check(response.url===url && !response.redirected,'官方来源不符。')
  const hash=createHash('sha512')
  let size=0
  await pipeline(response.body,async function*(chunks) {
    for await (const chunk of chunks) {
      size+=chunk.length
      check(size<=bytes,'安装文件过大。')
      hash.update(chunk)
      progress(Math.floor(size*100/bytes))
      yield chunk
    }
  },createWriteStream(file,{flags:'wx',mode:0o600}),{signal})
  check(size===bytes && hash.digest('base64')===pins[pin.version].integrity,'下载校验失败。')
}

async function validate(dir,version,signal) {
  const options={signal,timeout:60000,maxBuffer:8192,cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir}}
  for (const [index,name] of members.entries()) {
    const file=join(dir,name)
    plain(file,false)
    const handle=await open(file,'r')
    try {
      const {buffer}=await handle.read(Buffer.alloc(8),0,8,0)
      check(buffer.readUInt32LE()===0xfeedfacf && buffer.readUInt32LE(4)===0x0100000c,'需要 Apple 芯片版本。')
    } finally { await handle.close() }
    const hash=createHash('sha256')
    for await (const chunk of createReadStream(file,{signal})) hash.update(chunk)
    check(hash.digest('hex')===pins[version].files[index],'程序完整性校验失败。')
    check(await officialExecutable(file,signal),'官方签名核对失败。')
  }
  const {stdout}=await run(join(dir,members[0]),['--version'],options)
  check(stdout.trim()==='codex-cli '+version,'安装版本不符。')
}

async function stage(store,build,op) {
  check(supported,'目前仅支持 Apple 芯片 Mac。')
  const temp=join(toolRoot(store),'install-'+build.slot)
  mkdirSync(temp,{mode:0o700})
  try {
    const file=join(temp,'archive.tgz')
    const signal=AbortSignal.any([op.signal,AbortSignal.timeout(600000)])
    op.phase='downloading'
    await download(file,release(build.version),signal,n=>{op.percent=n})
    op.phase='installing'
    const dir=join(temp,'payload')
    mkdirSync(dir,{mode:0o700})
    // The archive is pinned before parsing. Only these three signed Mach-O
    // files are required for local text tasks. No developer tools needed.
    await run('/usr/bin/tar',['-xzf',file,'-C',dir,'--strip-components=3',
      ...members.map(f=>'package/vendor/aarch64-apple-darwin/'+f)],{signal,timeout:120000,
      env:{PATH:'/usr/bin:/bin'},maxBuffer:8192})
    await validate(dir,build.version,signal)
    signal.throwIfAborted()
    renameSync(dir,directory(store,build))
  } finally {
    plain(temp)
    rmSync(temp,{recursive:true})
  }
}

export class InstallError extends Error {
  constructor(state,message) { super(message);this.state=state }
}

export function ensureIdle(store) {
  const busy=store.one(`SELECT id FROM jobs WHERE agent='codex' AND status IN ('queued','running','unverified')
    AND (NOT json_valid(plan) OR json_extract(plan,'$.tool.instance')='codex:managed') LIMIT 1`)
  if (busy) throw new InstallError('busy','请先等待托管任务结束，或核实停止状态。')
  const session=store.one(`SELECT id FROM managed_sessions WHERE agent='codex'
    AND lifecycle!='archived' AND (NOT json_valid(target) OR json_extract(target,'$.tool.instance')='codex:managed') LIMIT 1`)
  if (session) throw new InstallError('busy','请先归档绑定此安装的会话。更换版本后旧会话不能直接续聊。')
}

// Commit a single pointer only after all checks. Waiting on network, hashing,
// and removing an obsolete build never hold a DB write lock.
export async function changeInstall(store,action,version,op) {
  check(['install','update','repair','rollback','uninstall'].includes(action),'不支持的安装操作。')
  const old=installation(store)
  const {current,previous}=old
  const rollback=action==='rollback', remove=action==='uninstall'
  if (action==='install') check(!current,'已安装，请使用更新或修复。')
  else check(current,'请重新检测安装状态。')
  if (action==='update') check(versions.indexOf(version)<versions.indexOf(current.version),'没有更新的已核验版本。')
  if (action==='repair') check(version===current.version,'请修复当前版本。')
  if (rollback) check(previous,'没有可回退的版本。')
  ensureIdle(store)
  prepare(store)
  cleanInstall(store)
  const next=remove?null:rollback?previous:{slot:randomUUID(),version:release(version).version}
  if (next && !rollback) store.set(cleanupKey,[next.slot])
  try {
    if (rollback) {
      check(installIdentity(store,next)===next.identity,'回退文件已改变。')
      await validate(directory(store,next),next.version,op.signal)
    } else if (next) {
      await stage(store,next,op)
      next.identity=installIdentity(store,next)
    }
    const repair=action==='repair'
    store.tx(()=>{
      op.signal.throwIfAborted()
      check(JSON.stringify(installation(store))===JSON.stringify(old),'安装已变化，请重新检测。')
      ensureIdle(store)
      store.set('tools.codex.installation',next?{current:next,previous:repair?previous:current}:{})
      store.set('tools.codex:managed',null)
      const obsolete=remove?[current,previous]:repair?[current]:rollback?[]:[previous]
      store.set(cleanupKey,obsolete.filter(Boolean).map(b=>b.slot))
      // If the process exits after switching, recovery must not offer to
      // perform the same update or rollback a second time.
      const record=store.get('tools.last')
      if (op.id && record?.id===op.id) store.set('tools.last',{...record,state:'done',finishedAt:Date.now()})
    })
  } finally {
    try { cleanInstall(store) }
    catch { throw new InstallError('cleanup','托管目录清理未完成，请检查权限。') }
  }
}
