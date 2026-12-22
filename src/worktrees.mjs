// Worktree is a working-directory boundary. Git objects, most refs and
// repository configuration remain shared. A source copy has no .git at all.
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { check, contains, foldedPath, privateDir, redact } from './common.mjs'
import { checkMounts, checkSpace, entry, exists, git, gitMetadata, identity, limits, managedPaths, MiB, order, publish,
  readSafe, regular, resourceLock, safeLink, scanDirectory, sensitiveContent, sensitivePath,
  stamp, storageRoot, summaryOf, syncFolder, utf8, validPath, verifyRemovalTree } from './environment-fs.mjs'

const hash=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const gitPath=(dir,name)=>git(dir,['rev-parse','--path-format=absolute',name])
const nul=list=>list ? list.split('\0').slice(0,-1) : []
const lockReason=id=>'super-pokemon:'+id

function configCheck(root,dir,common) {
  for (const path of [join(common,'config'),join(dir,'config.worktree'),join(common,'config.worktree')]) {
    if (!exists(path)) continue
    const before=regular(path)
    check(exists(path).size<=MiB,'Git 配置文件过大，拒绝自动准备')
    const names=nul(git(root,['config','--file',path,'--no-includes','--name-only','-z','--list']))
    check(before===regular(path),'Git 配置读取时发生变化')
    check(!names.some(k=>/^(?:include(?:if)?\.|filter\.|core\.(?:worktree|sshcommand|sparsecheckout|fsmonitor)|extensions\.(?:partialclone|relativeworktrees)|remote\..*\.promisor|diff\..*\.(?:command|textconv)|submodule\..*\.update)/i.test(k)),
      '仓库含自定义 filter、外部配置、稀疏检出或不兼容设置，拒绝自动准备')
  }
  for (const file of ['HEAD','index','commondir','gitdir']) {
    const path=join(dir,file)
    if (exists(path)) regular(path)
  }
  for (const name of ['objects','objects/pack','objects/info','refs','worktrees']) {
    const path=join(common,name)
    if (exists(path)) identity(path)
  }
  check(!exists(join(common,'objects','info','alternates')),'不支持共享对象替代路径')
}
function readPointer(file) {
  const value=utf8(readSafe(file,8192)).replace(/\n$/,'')
  check(!/[\r\n\0]/.test(value),'Git 指针无效')
  return value
}
export function repository(root) {
  identity(root)
  const dot=join(root,'.git')
  check(exists(dot),'请选择已有 Git 仓库的顶层目录')
  const linked=exists(dot).isFile()
  let dir=dot,common=dot
  if (linked) {
    const pointer=readPointer(dot)
    check(pointer.startsWith('gitdir: '),'Git 工作树指针无效')
    dir=resolve(root,pointer.slice(8))
    identity(dir)
    common=resolve(dir,readPointer(join(dir,'commondir')))
    check(dirname(dir)===join(common,'worktrees') && resolve(dir,readPointer(join(dir,'gitdir')))===dot,
      'Git linked worktree 的双向指针不一致')
  }
  const adminId=identity(dir),commonId=identity(common)
  check(basename(common)==='.git' && exists(join(common,'objects'))?.isDirectory() &&
    (!exists(join(common,'worktrees')) || identity(join(common,'worktrees'))),'Git 公共目录不符合要求')
  configCheck(root,dir,common)
  check(gitPath(root,'--show-toplevel')===root && gitPath(root,'--absolute-git-dir')===dir &&
    gitPath(root,'--git-common-dir')===common,'Git 顶层目录或公共目录已变化')
  return {dir,adminId,common,commonId,linked}
}
function members(root) {
  return git(root,['worktree','list','--porcelain','-z']).split('\0\0').filter(Boolean)
    .map(part=>Object.fromEntries(part.split('\0').filter(Boolean).map(field=>{
      const i=field.indexOf(' ')
      return i<0?[field,true]:[field.slice(0,i),field.slice(i+1)]
    })))
}
export function commit(root,ref='HEAD') {
  const result=git(root,['rev-parse','--verify','--end-of-options',ref+'^{commit}'])
  check(hash.test(result),'需要已存在的本地 commit')
  return result
}
function baseline(root,base) {
  if (!base || base==='HEAD') return commit(root)
  check(typeof base==='string' && base.length<=240 && redact(base)===base && !/[\p{Cc}\p{Bidi_Control}]/u.test(base),'基线格式无效')
  if (/^[0-9a-fA-F]{7,64}$/.test(base)) {
    const branch=git(root,['show-ref','--verify','--quiet','refs/heads/'+base],{optional:true})
    if (branch===null || hash.test(base)) {
      check(git(root,['cat-file','-t',base])==='commit','只能选择本地 commit 或分支')
      return commit(root,base)
    }
  }
  const ref=base.startsWith('refs/heads/') ? base : 'refs/heads/'+base
  check(!base.startsWith('-') && !base.startsWith('refs/remotes/') &&
    git(root,['check-ref-format',ref],{optional:true})!==null,'请指定本地分支、HEAD 或 commit SHA')
  return commit(root,ref)
}
const specialStates=['MERGE_HEAD','rebase-merge','rebase-apply','CHERRY_PICK_HEAD','REVERT_HEAD',
  'BISECT_START','sequencer','index.lock','HEAD.lock']
function status(root,repo) {
  const list=nul(git(root,['status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=all']))
  let untracked=0,staged=0,unstaged=0
  for (let i=0;i<list.length;i++) {
    const record=list[i]
    if (record.startsWith('?? ')) untracked++
    else {
      if (record[0]!==' ') staged++
      if (record[1]!==' ') unstaged++
      if (/[RC]/.test(record.slice(0,2))) i++
    }
  }
  const branch=git(root,['symbolic-ref','--quiet','--short','HEAD'],{optional:true})
  return {head:commit(root),branch:branch && redact(branch),untracked,staged,unstaged,
    dirty:!!list.length,special:specialStates.filter(name=>exists(join(repo.dir,name)))}
}

// Read raw objects. Do not checkout through repository filters, smudge LFS,
// recurse into submodules, or run an after-checkout hook. NUL-delimited names
// never enter the line-oriented cat-file input, only full object IDs do.
export function gitFiles(root,revision,{filter=false,stage=false}={}) {
  const list=nul(git(root,stage?['ls-files','--stage','-z']:['ls-tree','-rz','--full-tree',revision],{max:limits.manifest}))
  check(list.length<=limits.paths,'仓库文件超过 20000 个，请缩小范围')
  const items=[],seen=new Set(),warnings=new Set()
  let excluded=0,bytes=0
  for (const line of list) {
    const i=line.indexOf('\t')
    const [mode,type,oid]=line.slice(0,i).split(' ')
    const name=line.slice(i+1)
    check(i>0 && mode!=='160000','暂不自动处理 Git 子模块，请先准备不含子模块的源码快照')
    check(['100644','100755','120000'].includes(mode) && (stage?oid==='0':type==='blob') &&
      hash.test(stage?type:oid),'Git 索引存在冲突或特殊对象，需先核实')
    check(validPath(name) && !seen.has(foldedPath(name)),'仓库存在不安全或大小写冲突的文件名')
    seen.add(foldedPath(name))
    if (sensitivePath(name)) {
      check(filter,'存在敏感路径，已阻止写入，请改用筛选后的独立源码副本')
      excluded++; warnings.add('已排除敏感路径'); continue
    }
    items.push({name,mode,oid:stage?type:oid})
  }
  const input=items.map(item=>item.oid+'\n').join('')
  const sizes=git(root,['cat-file','--batch-check=%(objectsize)'],{input}).split('\n')
  let total=0
  for (const [i,item] of items.entries()) {
    const size=Number(sizes[i])
    check(Number.isSafeInteger(size) && size>=0 && size<=limits.file && (total+=size)<=limits.total,
      '仓库缺少本地对象、单文件超过 16 MiB 或总量超过 128 MiB')
    item.size=size
  }
  const blobs=git(root,['cat-file','--batch'],{input,buffer:true,max:limits.total+4*MiB})
  const files=[]
  let pos=0
  for (const {name,mode,oid,size} of items) {
    const end=blobs.indexOf(10,pos)
    check(end>pos && blobs.toString('ascii',pos,end)===oid+' blob '+size && blobs[end+1+size]===10,'Git 对象响应不完整')
    const data=blobs.subarray(end+1,end+1+size)
    pos=end+size+2
    check(!data.subarray(0,100).toString().startsWith('version https://git-lfs.github.com/spec/'),'暂不自动下载或物化 Git LFS 对象')
    if (sensitiveContent(data) || (mode==='120000' && !safeLink(name,data))) {
      check(filter,'仓库含疑似凭据或越界链接，请改用筛选后的独立源码副本')
      excluded++; warnings.add('已排除疑似凭据或越界链接'); continue
    }
    bytes+=data.length
    files.push(entry(name,mode,data))
  }
  check(pos===blobs.length,'Git 对象流长度异常')
  // A filtered index can change without a filesystem edit. Only keep a
  // digest of ls-files' modes, paths and object IDs for the state check.
  const filteredIndex=stage && excluded?stamp(list):undefined
  return {files:order(files),bytes,excluded,warnings:[...warnings],filteredIndex}
}
function inspect({home,root,storage,mode,base='HEAD'}) {
  const location=storageRoot(home,storage)
  const sourceId=identity(root)
  check(!contains(root,homedir()) && !contains(root,home) && !contains(home,root) &&
    !contains(root,location.root) && !contains(location.root,root) &&
    !/^(?:\/(?:Users|home|private|tmp|var|root|etc|opt|usr|Volumes|System|Library))?\/?$/.test(root) &&
    !sensitivePath(root),'来源目录不能是主目录、系统、凭据、受管副本或工作台数据目录')
  const version=git(root,['--version']).match(/\b(\d+)\.(\d+)\.(\d+)/)
  check(version && (+version[1]>2 || (+version[1]===2 && +version[2]>=40)),'请使用 Git 2.40 或更新版本')
  let repo=null,state=null,revision=null,scan
  if (exists(join(root,'.git'))) {
    repo=repository(root)
    check(!contains(repo.common,home) && !contains(home,repo.common) && !contains(repo.common,location.root) &&
      !contains(location.root,repo.common),'共享 Git 元数据与管理目录重叠')
    check(members(root).some(item=>item.worktree===root),'该目录未登记为 Git 工作树')
    state=status(root,repo)
    check(!state.special.length,'仓库正在合并、变基或更新索引，请先核实 '+state.special.join('、'))
    revision=baseline(root,base)
    scan=gitFiles(root,revision,{filter:mode!=='worktree'})
  } else {
    check(mode!=='worktree','Git Worktree 需要选择 Git 仓库顶层目录')
    check(!base || base==='HEAD','非 Git 项目只能使用当前筛选后的文件快照')
    // Never misclassify a subdirectory of a repository as a non-Git tree.
    for (let parent=dirname(root);parent!==dirname(parent);parent=dirname(parent))
      check(!exists(join(parent,'.git')) && !gitMetadata(parent),'请登记 Git 顶层目录，拒绝复制未提交的子目录')
    scan=scanDirectory(root,{source:true})
  }
  const snapshot=summaryOf(scan.files)
  check(identity(root)===sourceId,'源目录已变更')
  const source={root,sourceId,repo,state,base:revision?base:'files',revision,snapshot,bytes:scan.bytes,
    files:scan.files.length,excluded:scan.excluded,warnings:scan.warnings,git:version[0]}
  const free=Math.min(checkSpace(location.root,scan.bytes),checkSpace(home,scan.bytes))
  return {source,storage:location,free,files:scan.files}
}
export function inspectSource(input) {
  const {files,...info}=inspect(input)
  return info
}
function materialize(work,files,insidePrivateParent=false) {
  // Desktop and rootless bind mounts may map host-owned files to UID 0.
  // Only the explicit private-parent template allows this layout. The
  // parent is always 0700 and is never mounted or traversable by other users.
  if (insidePrivateParent) {
    check(privateDir(dirname(work))===dirname(work),'上级目录必须私有')
    chmodSync(work,0o707)
  }
  const made=new Set()
  for (const {name,data,mode} of files) {
    const path=join(work,name)
    let dir=work
    for (const part of name.split('/').slice(0,-1)) {
      dir=join(dir,part)
      if (!made.has(dir)) {
        mkdirSync(dir,{mode:0o700})
        if (insidePrivateParent) chmodSync(dir,0o707)
        identity(dir)
        made.add(dir)
      }
    }
    check(!exists(path),'副本文件路径冲突')
    if (mode==='120000') symlinkSync(utf8(data),path)
    else {
      const access=mode==='100755'?0o700:0o600
      writeFileSync(path,data,{mode:access,flag:'wx'})
      chmodSync(path,insidePrivateParent ? access|(access>>6) : access)
    }
  }
  syncFolder(work)
}
function requireSource(plan) {
  const {source}=plan
  check(identity(source.root)===source.sourceId,'来源目录身份已变化')
  if (source.repo) check(stamp(repository(source.root))===stamp(source.repo),'来源 Git 仓库已替换')
  else check(!exists(join(source.root,'.git')),'来源已变为 Git 仓库，请重新核对')
}

function checkMember(id,plan,work,expected) {
  const repo=repository(work)
  check(repo.linked && repo.common===plan.source.repo.common && repo.commonId===plan.source.repo.commonId &&
    repo.dir===join(repo.common,'worktrees',basename(work)) && (!expected || stamp(repo)===stamp(expected)),
    '工作树管理记录或公共目录已替换')
  const m=members(work).find(item=>item.worktree===work)
  check(m?.detached && m.locked===lockReason(id) && !m.prunable && m.HEAD===commit(work),
    '工作树分支、锁定原因或登记状态异常，请保留现场核实')
  return repo
}

export function validateOwner({home,id,plan,resources}) {
  const paths=managedPaths(home,id,plan)
  const {storage,parent,work}=paths
  check(identity(storage)===resources.storageId && identity(parent)===resources.parentId &&
    privateDir(storage)===storage && privateDir(parent)===parent && resources.work===work,
    '工作副本目录身份不符，拒绝继续或删除')
  const receipt=JSON.parse(readSafe(join(parent,'owner.json'),16384))
  check(receipt.id===id && receipt.intent===stamp(plan) && receipt.copyId===resources.copyId &&
    receipt.parentId===resources.parentId && receipt.storageId===resources.storageId && receipt.work===work &&
    stamp(receipt.repo ?? null)===stamp(resources.repo ?? null),'副本所有权凭证不一致')
  return paths
}

export function validateCopy(input) {
  const {id,plan,resources}=input
  const paths=validateOwner(input)
  const {work}=paths
  check(identity(work)===resources.copyId,'工作副本目录身份不符，拒绝继续或删除')
  if (input.executing) {
    checkMounts(work)
    requireSource(plan)
    if (plan.mode!=='worktree') check(!exists(join(work,'.git')),'源码副本出现额外的 Git 元数据，请先核实')
  }
  if (plan.mode==='worktree') {
    if (!input.executing) requireSource(plan)
    checkMember(id,plan,work,resources.repo)
  }
  return paths
}
export function createCopy({home,id,plan}) {
  const {storage,parent,work}=managedPaths(home,id,plan)
  const release=resourceLock(home,'git:'+ (plan.source.repo?.commonId ?? plan.source.sourceId),30000)
  try {
    const {source,storage:next,files}=inspect({home,root:plan.source.root,mode:plan.mode,storage,
      base:plan.source.repo?plan.source.base:'HEAD'})
    check(stamp(source)===stamp(plan.source) && stamp(next)===stamp(plan.storage),'源目录、基线、未提交状态或存储位置已变化，请重新预览')
    check(privateDir(storage)===storage && identity(dirname(storage))===plan.storage.parentId,'存储位置已经替换')
    const storageId=identity(storage)
    mkdirSync(parent,{mode:0o700})
    const parentId=identity(parent)
    const info={storageId,parentId,work}
    // Issued only once. A lost completion is reconciled by exact membership
    // and directory IDs, never by retrying add with a new name or --force.
    if (plan.mode==='worktree') {
      check(!exists(join(source.repo.common,'worktrees',basename(work))),'已存在同标识工作树登记，拒绝覆盖')
      git(source.root,['worktree','add','--no-checkout','--detach','--lock','--reason',lockReason(id),'--',work,source.revision])
      info.repo=checkMember(id,plan,work)
      check(commit(work)===source.revision,'工作树创建基线不符')
    } else mkdirSync(work,{mode:0o700})
    info.copyId=identity(work)
    // This private receipt also survives a crash before the SQLite result.
    publish(join(parent,'owner.json'),JSON.stringify({id,intent:stamp(plan),...info}))
    if (plan.mode==='worktree') git(work,['read-tree',source.revision])
    materialize(work,files,plan.mode==='docker' && plan.template.bindAccess==='private-parent')
    const scan=scanDirectory(work,{worktree:plan.mode==='worktree'})
    check(!scan.excluded && summaryOf(scan.files)===source.snapshot,'副本物化内容不一致，请保留现场核实')
    validateCopy({home,id,plan,resources:info})
    return info
  } finally { release() }
}
// The requester supplies a digest. All paths are derived from the node
// policy, including when HEAD changed since the original preview.
export function checkMissingCopy({home,id,root,storage,mode,proof}) {
  const location=storageRoot(home,storage)
  const source={root,sourceId:identity(root),repo:exists(join(root,'.git'))?repository(root):null}
  check(stamp([location,source.sourceId,source.repo])===proof && !exists(join(storage,id)) &&
    !exists(join(home,'artifacts',id)),'来源、存储位置或登记现场不一致')
  check(recoverCopy({home,id,plan:{mode,source,storage:location}}).neverCreated,'不能确认工作副本缺失')
  return true
}

export function recoverCopy({home,id,plan}) {
  const {parent,work,storage}=managedPaths(home,id,plan)
  if (!exists(parent)) {
    // The envelope was saved before mkdir. Absence is only conclusive
    // before a copy receipt or a Docker intent has ever been registered.
    requireSource(plan)
    check(identity(dirname(storage))===plan.storage.parentId,'存储位置已经替换')
    if (exists(storage)) identity(storage)
    if (plan.mode==='worktree') {
      const {source}=plan
      const unlock=resourceLock(home,'git:'+source.repo.commonId,30000)
      try {
        check(!exists(join(source.repo.common,'worktrees',basename(work))) &&
          !members(source.root).some(m=>m.worktree===work || m.locked===lockReason(id)),
        'Git 仍有该工作树的管理记录，不能推断为未创建')
      } finally { unlock() }
    }
    check(!exists(parent),'资源正在变化，需再次核实')
    return {neverCreated:true}
  }
  identity(parent)
  const receipt=JSON.parse(readSafe(join(parent,'owner.json'),16384))
  check(receipt.id===id && receipt.intent===stamp(plan),'副本创建回执不完整，不能接管')
  const {id:_,intent,...resources}=receipt
  validateCopy({home,id,plan,resources})
  const scan=scanDirectory(work,{worktree:plan.mode==='worktree'})
  if (scan.excluded || summaryOf(scan.files)!==plan.source.snapshot) return {...resources,incomplete:true}
  return resources
}

export function removeCopy(input,verifyState) {
  const {home,id,plan,resources}=input
  const release=resourceLock(home,'git:'+(plan.source.repo?.commonId ?? plan.source.sourceId),30000)
  try {
    const {parent,work}=validateCopy(input)
    verifyRemovalTree(work)
    // Another management operation can hold this repository lock for
    // seconds. Compare the approved contents after acquiring it.
    verifyState?.()
    check(identity(work)===resources.copyId,'待回收目录已替换')
    if (plan.mode==='worktree') {
      // This environment owns exactly one detached and locked member. No
      // branch, stash, common objects or unrelated registrations are pruned.
      check(!specialStates.some(name=>exists(join(resources.repo.dir,name))),'工作树仍有 Git 操作，不能回收')
      git(plan.source.root,['worktree','unlock','--',work])
      try {
        check(identity(work)===resources.copyId && stamp(repository(work))===stamp(resources.repo),'工作树已替换')
        git(plan.source.root,['worktree','remove','--force','--',work])
      } catch (e) {
        if (exists(work) && identity(work)===resources.copyId)
          git(plan.source.root,['worktree','lock','--reason',lockReason(id),'--',work])
        throw e
      }
      check(!exists(work) && !exists(resources.repo.dir),'未确认工作树回收')
    } else {
      const removing=join(parent,'.removing-'+id)
      check(!exists(removing),'回收目录异常，需核实上一次清理')
      renameSync(work,removing)
      check(identity(removing)===resources.copyId,'回收时目录被替换')
      verifyRemovalTree(removing)
      rmSync(removing,{recursive:true})
    }
    syncFolder(parent)
  } finally { release() }
}

// The container HOME can outlive both its container and its working copy.
// It is never a source for the artifact collector.
export function inspectProfile(input) {
  const {profile}=validateOwner(input)
  check(input.plan.mode==='docker' && input.resources.removed && !input.resources.profileRemoved &&
    identity(profile)===input.resources.profileId && !exists(profile+'.removing'),
    '容器尚未回收，或专用历史目录身份已变化')
  return verifyRemovalTree(profile,true)
}
export function removeProfile(input) {
  check(inspectProfile(input).state===input.expected,'专用历史目录在预览后有变化，请重新核对')
  const {profile,parent}=validateOwner(input)
  const quarantine=profile+'.removing'
  check(identity(profile)===input.resources.profileId && !exists(quarantine),'历史目录已替换')
  renameSync(profile,quarantine)
  check(identity(quarantine)===input.resources.profileId && verifyRemovalTree(quarantine,true).state===input.expected,
    '专用历史目录发生变化，已保留现场')
  rmSync(quarantine,{recursive:true})
  syncFolder(parent)
  return true
}

// A crashed cleanup may have removed the member or only released its lock.
// Resolve the original intent under the same Git lock. Recovery never calls
// worktree add/remove, never prunes other entries, and never retries rm.
export function reconcileRemoval(input) {
  const {id,home,plan,resources,scope}=input
  const release=resourceLock(home,'git:'+(plan.source.repo?.commonId ?? plan.source.sourceId),30000)
  try {
    const {work,profile,parent}=validateOwner(input)
    const isProfile=scope==='profile'
    check(isProfile || scope==='copy','不支持的目录回收范围')
    const path=isProfile?profile:work
    const previous=isProfile?profile+'.removing':join(parent,'.removing-'+id)
    const key=isProfile?resources.profileId:resources.copyId
    if (exists(previous)) {
      // This rename only restores the *same* owned inode to its original
      // private parent. A second cleanup requires another content preview.
      check((isProfile || plan.mode!=='worktree') && identity(previous)===key && !exists(path),
        '回收中间目录不属于原资源或已经有新目录，已保留')
      verifyRemovalTree(previous)
      check(identity(parent)===resources.parentId && !exists(path),'回收目录被替换')
      renameSync(previous,path)
      syncFolder(parent)
    }
    if (exists(path)) check(identity(path)===key,'回收时目录身份发生变化')
    if (!isProfile && plan.mode==='worktree') {
      requireSource(plan)
      const member=members(plan.source.root).find(m=>m.worktree===work)
      if (!exists(work)) {
        check(!member && !exists(resources.repo.dir),'工作树或 Git 登记仍有残留，拒绝推断回收完成')
      } else {
        check(member?.detached && !member.prunable && stamp(repository(work))===stamp(resources.repo),
          '原工作树已被替换')
        if (!member.locked) git(plan.source.root,['worktree','lock','--reason',lockReason(id),'--',work])
        checkMember(id,plan,work,resources.repo)
      }
    }
    return {removed:!exists(path)}
  } finally { release() }
}
