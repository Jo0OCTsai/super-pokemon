// Untrusted repository contents are never used as host command fragments.
// Scans, repository operations and archive writes run in worker threads.
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { linkSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readlinkSync, opendirSync, realpathSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { check, contains, foldedPath, privateDir, redact, redactReferences, which } from './common.mjs'
import { uuid } from './targets.mjs'

export const MiB = 1024 * 1024
export const limits = { paths:20000, file:16*MiB, total:128*MiB, patch:32*MiB, manifest:16*MiB, report:4*MiB }
export const sha = data => createHash('sha256').update(data).digest('hex')
export const stamp = value => sha(JSON.stringify(value))
export const exists = path => lstatSync(path,{throwIfNoEntry:false,bigint:true})
const identityOf = s => s.dev+':'+s.ino+':'+s.birthtimeNs
export function identity(path) {
  const st=exists(path)
  check(st?.isDirectory() && realpathSync.native(path)===path,'物理目录丢失、替换或包含符号链接，请核实原环境')
  return identityOf(st)
}
export function regular(path) {
  const st=exists(path)
  check(st?.isFile() && st.nlink===1n && realpathSync.native(path)===path,'需要普通文件，拒绝链接、路径别名或缺失的文件')
  return identityOf(st)
}

export function readSafe(path,max,known) {
  const prior=known ?? exists(path)
  check(prior?.isFile() && prior.nlink===1n && prior.size<=max && realpathSync.native(path)===path,
    '文件丢失、过大或不安全，请核实硬链接、符号链接与实际路径')
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    function verify() {
      const current=fstatSync(fd,{bigint:true})
      check(identityOf(prior)===identityOf(current) && current.isFile() && current.nlink===1n &&
        current.size===prior.size && current.ctimeNs===prior.ctimeNs && regular(path)===identityOf(prior),'文件在读取期间发生变化')
    }
    verify()
    const data=Buffer.alloc(Number(prior.size))
    let read=0
    while (read<data.length) {
      const bytes=readSync(fd,data,read,data.length-read,null)
      check(bytes>0,'读取期间文件大小发生变化')
      read+=bytes
    }
    verify()
    return data
  } finally { closeSync(fd) }
}
export function syncFolder(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
export function publish(path,data) {
  // Never reuse or overwrite a previously published archive or export.
  writeFileSync(path,data,{flag:'wx',mode:0o600,flush:true})
  syncFolder(dirname(path))
}
export function storageRoot(home,configured) {
  const root=configured ?? home+'-work'
  check(isAbsolute(root) && resolve(root)===root && !/[\p{Cc},"]/u.test(root) && !contains(home,root) &&
    !contains(root,home) && !contains(root,homedir()) && !/\/(?:\.ssh|\.gnupg|\.docker|\.aws|\.git)(?:\/|$)/i.test(root),
  '请为独立副本指定与数据、凭据目录分开的绝对路径')
  const parent=dirname(root)
  const parentId=identity(parent)
  if (exists(root)) {
    check(privateDir(root)===root,'工作副本存储目录必须是物理路径')
    identity(root)
  }
  return {root,parentId}
}
export function freeBytes(path) {
  const {bavail,bsize}=statfsSync(path)
  return bavail*bsize
}
export function checkSpace(path,bytes) {
  const free=freeBytes(exists(path) ? path : dirname(path))
  check(free>=Math.max(64*MiB,bytes*3+16*MiB),'磁盘可用空间不足，请先检查保留的副本与成果')
  return free
}
export function managedPaths(home,id,plan) {
  check(uuid(id),'无效的环境 ID')
  const storage=plan.storage.root
  const parent=join(storage,id)
  return {storage,parent,work:join(parent,'work-'+id),profile:join(parent,'profile'),
    archive:join(home,'artifacts',id),objects:join(home,'artifacts',id,'snapshot.git')}
}
export function privateChild(root,child,create=false) {
  check(!child.includes('/') && child!=='.' && child!=='..' && child,'无效的内部资源标识')
  identity(root)
  const path=join(root,child)
  if (create && !exists(path)) {
    try { mkdirSync(path,{mode:0o700}) } catch (e) { if (e.code!=='EEXIST') throw e }
  }
  identity(path)
  check(privateDir(path)===path,'受管目录已变化')
  return path
}
export function archiveRoot(home,id,create=false) {
  check(uuid(id),'无效的环境 ID')
  return privateChild(privateChild(home,'artifacts',create),id,create)
}

// A separate SQLite lock is held only during operations on a resource. It is
// released by the OS on crash and never blocks the controller's WAL writer.
export function resourceLock(home,key,wait=0) {
  const path=join(privateChild(home,'environment-locks',true),sha(key)+'.lock')
  if (exists(path)) regular(path)
  const db=new DatabaseSync(path,{timeout:wait})
  try { db.exec('BEGIN EXCLUSIVE') }
  catch (error) {
    db.close()
    // Only SQLITE_BUSY / SQLITE_LOCKED establish contention. A damaged
    // lock database or an I/O failure needs inspection, not a capacity wait.
    if ([5,6].includes(error.errcode & 255))
      throw Object.assign(new Error('资源正在准备、收集或回收，请等待当前操作完成'),{code:'capacity'})
    throw new Error('环境操作锁不可用，请核实磁盘空间、权限和本机登记')
  }
  return ()=>db.close()
}

export function git(root,args,{input,buffer=false,optional=false,max=4*MiB,index}={}) {
  const git=check(which('git'),'请在执行节点安装 Git 2.40 或更新版本')
  const env={PATH:dirname(git)+':/usr/bin:/bin',HOME:'/dev/null',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',
    GIT_ATTR_NOSYSTEM:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_LFS_SKIP_SMUDGE:'1',
    GIT_CEILING_DIRECTORIES:dirname(root),...(index?{GIT_INDEX_FILE:index}:{})}
  const result=spawnSync(git,['--no-pager','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',
    '-c','core.untrackedCache=false','-c','core.quotePath=true','-c','protocol.allow=never','-c','gc.auto=0',
    '-c','maintenance.auto=false','-c','submodule.recurse=false','-c','core.autocrlf=false',...args],
  {cwd:root,input,env,shell:false,timeout:30000,maxBuffer:max,killSignal:'SIGKILL'})
  if (result.error?.code==='ENOBUFS') throw new Error('Git 数据超过大小上限，已保留现场')
  check(!result.error && !result.signal,'Git 调用失败或超时，需检查已登记资源')
  if (optional && result.status===1) return null
  check(result.status===0,'Git '+args[0]+' 失败，请核对仓库、基线、可用空间及 Git 版本')
  return buffer ? result.stdout : utf8(result.stdout).replace(/\n$/,'')
}
export function utf8(buffer) {
  const value=buffer.toString('utf8')
  check(Buffer.from(value).equals(buffer),'包含非 UTF-8 路径，无法安全处理')
  return value
}

const secretName=/(?:^|\/)(?:\.env(?:\..*)?|\.envrc|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.my\.cnf|\.authinfo|\.vault-token|\.(?:bash|zsh|python|psql|mysql)_history|\.git-credentials|\.gitconfig|\.docker|\.ssh|\.aws|\.config|\.gnupg|\.kube|\.azure|\.gcloud|\.codex|\.claude|\.pi|\.dsh|\.super-pokemon[^/]*|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials?(?:\..*)?|\.?secrets?(?:\..*)?|auth\.json|[^\x2f]+\.(?:pem|pfx|p12|key|ppk|keystore|jks|kdbx|mobileprovision))(?=\/|$)/i
const ignoredName=/(?:^|\/)(?:node_modules|dist|target|build|\.venv|__pycache__|\.cache|\.next|\.tox|\.DS_Store|\.vscode|\.idea|\.hg|\.svn)(?=\/|$)/i
export const sensitivePath = name=>secretName.test(name) || redact(name)!==name
export function validPath(name) {
  return typeof name==='string' && name.length<=2048 && !/[\0\\\p{Cf}]/u.test(name) &&
    name.split('/').every(p=>p && p!=='.' && p!=='..' && !/^(\.git|git~1)[. ]*$/i.test(p))
}
export function safeLink(name,data) {
  const target=utf8(data)
  if (!target || isAbsolute(target) || target.split('/').includes('..') || /[\\\p{Cc}]/u.test(target)) return false
  const root='/sandbox'
  const path=resolve(root,dirname(name),target)
  return contains(root,path) && validPath(path.slice(root.length+1)) && !sensitivePath(path)
}
export function sensitiveContent(data) {
  // Reject known secrets without treating arbitrary binary as display text.
  // Check large inputs in overlapping windows to bound the regex work.
  for (let pos=0;pos<data.length;pos+=32768) {
    const text=data.subarray(pos,pos+32768+8192).toString('utf8')
    if (redactReferences(text)!==text || /-----BEGIN [^-\n]*PRIVATE KEY-----|(?:^|[^\w])(?:sk-[\w-]{12,}|gh[pousr]_\w{15,}|github_pat_\w{12,}|AKIA[A-Z0-9]{16}|xox[bapr]-[\w-]{12,}|Bearer[ \t]+[a-zA-Z0-9._-]{10,})/i.test(text) ||
      /\b(?:Basic[ \t]+[a-zA-Z0-9+/]{16,}={0,2}|eyJ[\w-]{5,512}\.[\w-]+\.[\w-]+)/i.test(text) ||
      /\b(?:set-)?cookie["']?[ \t]*:[ \t]*["']?[\w.-]{1,128}=[^\s;"']{8,}/i.test(text) ||
      /(?:password|api[_-]?key|(?:access|refresh|session|auth|id)[_-]?token|client[_-]?secret|secret[_-]?key|密钥|密码|令牌)["']?[ \t]*[:=：][ \t]*["']?[a-zA-Z0-9+/_.=-]{8,}/i.test(text) ||
      /(?:https?|ssh|postgres(?:ql)?|redis|mysql|mongodb(?:\+srv)?):\/\/[^/\s@:]+:[^\s/@]+@/i.test(text)) return true
  }
  return false
}
export function entry(name,mode,data) {
  return {name,mode,data,size:data.length,digest:sha(data)}
}
export function summaryOf(files) {
  return stamp(files.map(({name,mode,size,digest})=>[name,mode,size,digest]))
}
export function order(files) {
  return files.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
}

function* boundedEntries(dir) {
  const handle=opendirSync(dir,{encoding:'buffer'})
  try {
    for (let item;(item=handle.readSync());) yield item.name
  } finally { handle.closeSync() }
}

// Only one level of the product's private, identity-checked directories.
export function inventoryNames(root) {
  const id=identity(root)
  check(privateDir(root)===root,'清单目录必须位于私有物理目录内')
  const names=[]
  for (const entry of boundedEntries(root)) {
    check(names.length<limits.paths,'受管目录条目过多，请在节点上分批核实')
    names.push(entry.toString('utf8'))
  }
  check(identity(root)===id,'清单目录在读取时发生变化')
  return names
}

// Do not recurse into another filesystem, even under excluded paths. On
// Linux a bind of the same device is invisible to stat, consult mountinfo.
export function checkMounts(root,{allowRoot=false}={}) {
  if (process.platform==='linux') {
    const mounts=readFileSync('/proc/self/mountinfo','utf8')
    for (const line of mounts.trimEnd().split('\n')) {
      const path=line.split(' ')[4].replace(/\\([0-7]{3})/g,(_,code)=>String.fromCharCode(parseInt(code,8)))
      check((allowRoot && root===path) || !contains(root,path),'目录包含额外挂载，拒绝读取或删除')
    }
  }
}
// For private runtime histories, bind the confirmation to metadata only.
// No filenames or file contents leave the worker.
export function verifyRemovalTree(root,inventory=false) {
  const dev=exists(root)?.dev
  const original=identity(root)
  checkMounts(root)
  const entries=[],counted=new Set()
  let count=0,bytes=0
  function visit(dir,depth) {
    const id=identity(dir)
    const before=exists(dir)
    check(depth<=96 && before.dev===dev,'副本目录过深或包含额外挂载，拒绝删除')
    for (const raw of boundedEntries(dir)) {
      check(++count<=limits.paths*2,'回收范围超过安全上限，请人工核实')
      const path=join(dir,utf8(raw))
      const st=exists(path)
      check(st?.dev===dev,'发现额外挂载或目录被替换，拒绝删除')
      if (inventory) {
        const key=identityOf(st)
        entries.push(stamp([path.slice(root.length),key,String(st.ctimeNs),String(st.mode),String(st.size),String(st.nlink)]))
        if (!counted.has(key)) {
          counted.add(key)
          bytes+=Number(st.blocks)*512
          check(Number.isSafeInteger(bytes),'专用历史目录占用超出上限')
        }
      }
      if (st.isDirectory()) visit(path,depth+1)
    }
    check(identity(dir)===id && before.ctimeNs===exists(dir).ctimeNs,'回收目录已变化')
  }
  visit(root,0)
  checkMounts(root)
  check(identity(root)===original,'回收目录已变化')
  if (inventory) return {bytes,state:stamp([original,entries.sort()])}
}

// Bare repositories (and standalone Git administration directories) have
// no .git marker. Recognize the layout without following any links or
// asking Git to load a nested project's configuration.
export function gitMetadata(dir) {
  return !!(exists(join(dir,'HEAD')) && exists(join(dir,'objects')) &&
    (exists(join(dir,'refs')) || exists(join(dir,'config'))))
}

export function scanDirectory(root,{source=false,worktree=false}={}) {
  const files=[], warnings=new Set(), seen=new Set()
  let count=0,bytes=0,excluded=0
  const original=identity(root),dev=exists(root).dev
  checkMounts(root,{allowRoot:source})
  const skipped=[]
  function exclude(reason,path) {
    const st=exists(path)
    check(st,'扫描时文件已消失')
    skipped.push(stamp([path,identityOf(st),String(st.ctimeNs),String(st.size)]))
    warnings.add(reason)
    excluded++
  }
  function visit(dir,parent='',depth=0) {
    const dirId=identity(dir)
    check(depth<=96,'目录层级过深，已停止读取')
    const before=exists(dir)
    check(before.dev===dev,'发现其他文件系统挂载，拒绝读取或回收')
    if (source && (exists(join(dir,'.git')) || gitMetadata(dir))) {
      check(depth>0,'来源已变为 Git 目录，请核实项目与基线')
      exclude('已跳过整个嵌套 Git 仓库及其未提交内容',dir)
      return
    }
    for (const raw of boundedEntries(dir)) {
      check(++count<=limits.paths,'文件数量超过 20000，已保留现场')
      const part=utf8(raw),name=parent+part,path=join(dir,part)
      if (worktree && name==='.git') continue
      if (source && ignoredName.test(name)) { exclude('已排除缓存、依赖或构建目录',path); continue }
      if (!validPath(name) || seen.has(foldedPath(name))) { exclude('存在嵌套仓库、不安全或大小写冲突的路径',path); continue }
      seen.add(foldedPath(name))
      if (sensitivePath(name)) { exclude('已排除敏感路径',path); continue }
      const st=exists(path)
      check(st && st.dev===dev && identity(dir)===dirId,'目录或挂载在扫描期间发生变化')
      if (st.isDirectory()) { visit(path,name+'/',depth+1); continue }
      if (st.nlink!==1n || (!st.isSymbolicLink() && !st.isFile())) { exclude('已排除硬链接或特殊文件',path); continue }
      if (st.size>limits.file || bytes+Number(st.size)>limits.total) {
        exclude('单文件超过 16 MiB 或总量超过 128 MiB',path)
        continue
      }
      const data=st.isSymbolicLink()?readlinkSync(path,{encoding:'buffer'}):readSafe(path,limits.file,st)
      if (st.isSymbolicLink() && !safeLink(name,data)) { exclude('已排除指向外部或不安全的符号链接',path); continue }
      if (sensitiveContent(data)) { exclude('已排除疑似包含凭据的内容',path); continue }
      bytes+=data.length
      files.push(entry(name,st.isSymbolicLink()?'120000':st.mode&0o111n?'100755':'100644',data))
    }
    check(identity(dir)===dirId && exists(dir).ctimeNs===before.ctimeNs,'目录在读取期间发生变化，已停止')
  }
  visit(root)
  checkMounts(root,{allowRoot:source})
  check(identity(root)===original,'源目录已经改变')
  return {files:order(files),bytes,excluded,skipped:stamp(skipped.sort()),warnings:[...warnings].sort()}
}

export function exportBytes(folder,file,data,expected=identity(folder)) {
  check(identity(folder)===expected,'导出位置已替换，请重新核对')
  check(basename(file)===file && file!=='.' && file!=='..','导出文件名无效')
  // A fully flushed file is linked into place only if the destination
  // doesn't already exist. No partially written file can look complete.
  const staging=join(folder,'.spm-'+randomUUID()+'.tmp')
  const output=join(folder,file)
  const digest=sha(data)
  const fd=openSync(staging,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600)
  const created=identityOf(fstatSync(fd,{bigint:true}))
  try {
    writeFileSync(fd,data)
    fsyncSync(fd)
    check(identity(folder)===expected && regular(staging)===created,'导出过程中临时文件或目录已替换')
    check(!exists(output),'导出文件已存在，拒绝覆盖')
    linkSync(staging,output)
    syncFolder(folder)
  } finally {
    closeSync(fd)
    const current=exists(staging)
    if (current && identityOf(current)===created && identity(folder)===expected) unlinkSync(staging)
  }
  check(identity(folder)===expected && regular(output)===created && sha(readSafe(output,data.length))===digest,
    '导出文件校验失败，已保留原始成果')
  syncFolder(folder)
  return {path:output,bytes:data.length,sha256:digest}
}

// On-demand estimates for owned directory trees only. Never follow a
// symlink, read a file body or request a global Docker disk-usage report.
export function allocation(path,expected) {
  const original=identity(path)
  check(!expected || original===expected,'统计目录与原资源不一致')
  checkMounts(path)
  const device=exists(path).dev
  const seen=new Set()
  let allocated=0,entries=0,truncated=false
  function walk(dir,depth) {
    const id=identity(dir)
    if (depth>96) {truncated=true;return}
    for (const raw of boundedEntries(dir)) {
      if (entries>=50000) {truncated=true;break}
      const file=join(dir,utf8(raw))
      const st=exists(file)
      check(st?.dev===device,'资源包含其他挂载或路径正在变化，请再次检查')
      const key=identityOf(st)
      if (seen.has(key)) continue
      seen.add(key)
      entries++
      allocated+=Number(st.blocks)*512
      check(Number.isSafeInteger(allocated),'占用量超过统计上限')
      if (st.isDirectory()) walk(file,depth+1)
    }
    check(id===identity(dir),'目录身份已变化')
  }
  walk(path,0)
  check(identity(path)===original,'统计时目录已替换')
  return {allocated,entries,truncated}
}
