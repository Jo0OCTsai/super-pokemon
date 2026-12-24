import { join } from 'node:path'
import { check, line, redact } from './common.mjs'
import { exists, git, identity, readSafe, regular, sensitiveContent, sensitivePath, stamp, validPath } from './environment-fs.mjs'
import { repository } from './worktrees.mjs'

// Restrict this optional inspection to a self-contained ordinary checkout.
// Before Git can discover a repository, parse only the names of local keys
// outside the work tree, without expanding any includes.
function safeCheckout(root,directory) {
  check(identity(root)===directory,'项目目录身份发生变化，请重新核对')
  const dir=join(root,'.git')
  check(exists(dir)?.isDirectory(),'需要本机普通 Git 仓库的顶层目录，不能使用外部工作树指针')
  const admin=identity(dir)
  for (const name of ['commondir','gitdir','config.worktree','objects/info/alternates','objects/info/http-alternates'])
    check(!exists(join(dir,name)),'仓库引用了其他目录，无法限制到本次授权范围')
  for (const name of ['objects','objects/info','objects/pack','refs','refs/heads','info']) {
    if (exists(join(dir,name))) identity(join(dir,name))
  }
  for (const name of ['HEAD','index','packed-refs','shallow','info/exclude','info/attributes']) {
    if (exists(join(dir,name))) regular(join(dir,name))
  }
  const config=readSafe(join(dir,'config'),1024*1024)
  const keys=git('/',['config','--no-includes','--file','-','--name-only','-z','--list'],{input:config})
  check(!keys.split('\0').some(k=>/^(?:include(?:if)?\.|filter\.|core\.(?:worktree|sshcommand|sparsecheckout|fsmonitor|attributesfile|excludesfile|hookspath|alternaterefscommand)|extensions\.|remote\..*\.promisor|diff\..*\.(?:command|textconv)|submodule\..*\.update|log\.showsignature)/i.test(k)),
    '仓库含外部配置、过滤程序或不支持的 Git 设置，本次不读取')
  check(repository(root).adminId===admin,'仓库身份变化，请重新核对')
  return stamp([admin,config.toString('base64')])
}
const subject=s=>sensitiveContent(Buffer.from(s)) || redact(s)!==s?'已隐藏敏感标题':line(s,120)
export function readProgressGit({root,directory}) {
  const before=safeCheckout(root,directory)
  const status=git(root,['status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=all','--no-renames'])
  const paths=[],counts={staged:0,unstaged:0,untracked:0,conflicts:0,total:0}
  for (const entry of status.split('\0')) {
    if (!entry) continue
    const code=entry.slice(0,2),name=entry.slice(3)
    check(entry[2]===' ' && /^[ MADTUC?]{2}$/.test(code),'无法识别 Git 工作区状态')
    if (code==='??') counts.untracked++
    else if (/U|AA|DD/.test(code)) counts.conflicts++
    else {
      if (code[0]!==' ') counts.staged++
      if (code[1]!==' ') counts.unstaged++
    }
    counts.total++
    if (paths.length<40) paths.push({code,name:!validPath(name) || sensitivePath(name) || /[\p{Cc}]/u.test(name)?
      '已隐藏敏感路径':line(name,200)})
  }
  const head=git(root,['rev-parse','--verify','--quiet','HEAD^{commit}'],{optional:true})
  const commits=[]
  if (head) {
    check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head),'无法核对本地版本')
    const records=git(root,['log','-12','--no-show-signature','--no-notes','--no-decorate','--no-patch',
      '--no-ext-diff','--no-textconv','-z','--format=%H %ct %s',head,'--'])
    for (const row of records.split('\0')) {
      if (!row) continue
      const parts=check(row.match(/^([a-f0-9]{40,64}) (\d{1,12}) (.*)$/s),'无法核对提交记录')
      commits.push({hash:parts[1],at:Number(parts[2])*1000,subject:subject(parts[3])})
    }
  }
  check(before===safeCheckout(root,directory) && head===git(root,['rev-parse','--verify','--quiet','HEAD^{commit}'],{optional:true}),
    '读取期间仓库发生变化，请重新检查')
  return {counts,paths,commits,checked:Date.now(),release:'未知，未查询发布服务或远端仓库'}
}
