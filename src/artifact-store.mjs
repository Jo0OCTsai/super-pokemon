// A private, bare object store per environment permits tree-to-tree Git
// diffs without touching the Agent's index, refs, attributes or filters.
// Patches and selected reports live independently from both working trees.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { check, redact } from './common.mjs'
import { uuid } from './targets.mjs'
import { commit, gitFiles, validateCopy } from './worktrees.mjs'
import { inventoryNames, allocation, freeBytes, archiveRoot, exists, git, identity, limits, managedPaths, privateChild, publish, readSafe,
  scanDirectory, verifyRemovalTree, sha, stamp, summaryOf, syncFolder, utf8, validPath } from './environment-fs.mjs'

const oid=s=>/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s)
const variants=['cumulative','turn','index','committed']
const textLimit=96*1024

function tree(root,files) {
  // File contents go through controlled numbered names in the private
  // staging directory. Only update-index receives the real names, with -z.
  const staging=mkdtempSync(join(root,'input-'))
  try {
    const names=files.map((file,i)=>{
      writeFileSync(join(staging,String(i)),file.data,{flag:'wx',mode:0o600})
      return staging.slice(root.length+1)+'/'+i+'\n'
    })
    const ids=git(root,['hash-object','--no-filters','-w','--stdin-paths'],{input:names.join('')}).split('\n')
    const options={index:join(staging,'index')}
    const index=files.map(({name,mode},i)=>{
      check(oid(ids[i]) && validPath(name),'快照对象或路径无效')
      return mode+' '+ids[i]+'\t'+name+'\0'
    }).join('')
    git(root,['update-index','-z','--index-info'],{...options,input:index})
    const tree=git(root,['write-tree'],options)
    check(oid(tree),'快照不完整')
    return tree
  } finally { rmSync(staging,{recursive:true,force:true}) }
}

export function prepareSnapshot(input) {
  const {id,home,plan}=input
  const {work,objects}=validateCopy(input)
  const archive=archiveRoot(home,id,true)
  const format=plan.source.revision?.length===64?'sha256':'sha1'
  if (!exists(objects)) git(archive,['init','--bare','--template=','--object-format='+format,'--quiet','snapshot.git'])
  check(git(objects,['rev-parse','--show-object-format'])===format,'快照对象格式不符，请核实原始基线')
  const objectsId=identity(objects)
  const {files,excluded}=scanDirectory(work,{worktree:plan.mode==='worktree'})
  check(!excluded && summaryOf(files)===plan.source.snapshot,'初始快照内容已变更')
  return {objectsId,baseline:tree(objects,files)}
}

export function current(input,withContents) {
  const {plan,resources}=input
  const {work}=validateCopy(input)
  const linked=plan.mode==='worktree'
  const scan=scanDirectory(work,{worktree:linked})
  const head=linked ? commit(work) : null
  const index=linked ? gitFiles(work,null,{stage:true,filter:true}) : null
  const committed=linked && head!==plan.source.revision && withContents ? gitFiles(work,head,{filter:true}) : null
  const content=summaryOf(scan.files)
  const staged=index && summaryOf(index.files)
  const excluded=scan.excluded+(index?.excluded||0)+(committed?.excluded||0)
  const warnings=[...new Set([...scan.warnings,...(index?.warnings||[]),...(committed?.warnings||[])])]
  const state=stamp([plan.source.snapshot,resources.copyId,content,head,staged,scan.excluded,scan.skipped,
    index?.filteredIndex ?? index?.excluded])
  const changed=content!==plan.source.snapshot || !!excluded || (linked && (head!==plan.source.revision || staged!==content))
  return {head,state,scan,index,committed,changed,warnings,excluded,content,staged}
}
export function inspectChanges(input) {
  const {state,head,changed,excluded,warnings,scan}=current(input,false)
  const result={state,head,changed,excluded,warnings,bytes:scan.bytes,files:scan.files.length}
  // A discard can include excluded subdirectories. Names and contents of
  // private files stay out of the archive, but a later edit inside such a
  // directory must still invalidate an earlier confirmation.
  if (input.discard) {
    const {work}=validateCopy(input)
    result.state=stamp([state,verifyRemovalTree(work,true).state])
  }
  if (input.measure) {
    const r=input.resources
    const {work,profile}=managedPaths(input.home,input.id,input.plan)
    result.usage={
      work:allocation(work,r.copyId),
      archive:r.objectsId?allocation(archiveRoot(input.home,input.id)):null,
      profile:r.profileId && !r.profileRemoved?allocation(profile,r.profileId):null,
      free:Math.min(freeBytes(work),freeBytes(input.home)),
    }
  }
  return result
}
export function changes(root,base,next,files) {
  check(oid(base) && oid(next),'成果基线丢失')
  const diff=opts=>git(root,['diff-tree','-r','--no-commit-id','--no-color','--no-ext-diff','--no-textconv',
    '-M','-l500','--no-abbrev',...opts,base,next,'--'],{buffer:true,max:limits.patch})
  const raw=utf8(diff(['--raw','-z'])).split('\0')
  const stats=utf8(diff(['--numstat','-z'])).split('\0')
  const map=new Map(files.map(f=>[f.name,f]))
  let i=0,j=0
  const list=[]
  while (i<raw.length-1) {
    const [oldMode,mode,oldOid,newOid,action]=raw[i++].slice(1).split(' ')
    const from=action.startsWith('R')?raw[i++]:null
    const name=raw[i++]
    const stat=stats[j++].match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/)
    check(stat && (from ? stat[3]==='' && stats[j++]===from && stats[j++]===name : stat[3]===name),
      '文件清单与增删行数不一致')
    const binary=stat[1]==='-'
    const file=map.get(name)
    list.push({name,from,status:action[0],oldMode,mode,oldOid,newOid,bytes:file?.size ?? 0,sha256:file?.digest ?? null,
      binary,added:binary?null:Number(stat[1]),removed:binary?null:Number(stat[2]),symlink:[mode,oldMode].includes('120000')})
  }
  check(stats.length===j+1,'文件清单不完整')
  let patch
  try {
    patch=diff(['-p','--binary','--full-index','--src-prefix=a/','--dst-prefix=b/'])
  } catch (error) {
    if (!error.message.includes('大小上限')) throw error
    return {files:list,patch:null}
  }
  let offset=0
  for (const file of list) {
    // A type change is a single raw entry but Git emits both a deletion
    // and an addition. A hunk's content always has a prefix, even when the
    // original source line starts with the literal "diff --git ".
    let end=offset
    for (let n=file.status==='T'?2:1;n>0;n--) {
      check(patch.subarray(end,end+11).toString()==='diff --git ','补丁与文件清单不一致')
      const pos=patch.indexOf('\ndiff --git ',end)
      end=pos===-1?patch.length:pos+1
    }
    file.offset=offset
    file.length=end-offset
    file.truncated=file.length>textLimit
    offset=end
  }
  check(offset===patch.length,'补丁范围无效')
  return {files:list,patch}
}

export function saveVariant(directory,name,changes) {
  const {files,patch}=changes
  const manifest=Buffer.from(JSON.stringify(files))
  check(manifest.length<=limits.manifest,'文件清单过大，已保留现场')
  publish(join(directory,name+'.json'),manifest)
  if (patch) publish(join(directory,name+'.patch'),patch)
  const sum=key=>files.reduce((total,f)=>total+(f[key]||0),0)
  return {files:files.length,added:sum('added'),removed:sum('removed'),binary:sum('binary'),
    bytes:patch?.length ?? null,sha256:patch?sha(patch):null,manifest:sha(manifest),truncated:files.some(f=>f.truncated)}
}

// Only extract bounded counters from a selected JSON report. No untrusted
// strings, assertions, scripts, or test names become evidence of success.
export function reportedTests(name,data) {
  if (!/\.json$/i.test(name) || data.length>1024*1024) return null
  try {
    const obj=JSON.parse(utf8(data))
    if (!obj || typeof obj!=='object' || Array.isArray(obj)) return null
    const isCount=n=>Number.isSafeInteger(n) && n>=0 && n<=10000000
    const jest=Object.hasOwn(obj,'numTotalTests')
    const passed=jest?obj.numPassedTests:obj.passed
    const failed=jest?obj.numFailedTests:obj.failed
    const skipped=jest?(obj.numPendingTests ?? 0):(obj.skipped ?? 0)
    const todo=jest?(obj.numTodoTests ?? 0):(obj.todo ?? 0)
    if (![passed,failed,skipped,todo].every(isCount)) return null
    const total=passed+failed+skipped+todo
    if (!isCount(total) || (jest?obj.numTotalTests:(obj.total ?? total))!==total) return null
    return {passed,failed,skipped,todo,total}
  } catch { return null }
}
export function saveReports(directory,paths,files) {
  const reports=[]
  for (const path of paths) {
    const file=files.find(f=>f.name===path)
    if (!file) continue
    check(file.mode!=='120000' && file.size<=limits.report,'选定的报告不是普通文件或超过 4 MiB，已保留现场')
    publish(join(directory,'file-'+reports.length),file.data)
    const tests=reportedTests(path,file.data)
    reports.push({name:path,bytes:file.size,sha256:file.digest,tests,binary:file.data.includes(0) || !Buffer.from(file.data.toString()).equals(file.data)})
  }
  return reports
}

export function collectFiles(input) {
  const {home,id,plan,resources,artifactId,previous}=input
  check(uuid(artifactId),'成果 ID 无效')
  const archive=archiveRoot(home,id)
  const folder=join(archive,artifactId)
  const {objects}=managedPaths(home,id,plan)
  check(identity(objects)===resources.objectsId,'快照对象库已被替换')
  if (exists(folder)) {
    const receipt=JSON.parse(readSafe(join(folder,'receipt.json'),65536))
    check(receipt.id===artifactId && receipt.environment===id && receipt.runId===input.runId &&
      receipt.copyId===resources.copyId,'成果回执与本次收集不符')
    verifyArchive({...input,summary:receipt.summary})
    return receipt.summary
  }
  const {scan,head,index,committed,state,content,staged,excluded,warnings}=current(input,true)
  const staging=mkdtempSync(join(archive,'.collect-'))
  const views={}
  const final=tree(objects,scan.files)
  const compare=(key,base,tip,files)=>{
    const result=changes(objects,base,tip,files)
    views[key]=saveVariant(staging,key,result)
    if (!result.patch) warnings.push('补丁超过 32 MiB，无法完整预览或导出，请保留现场')
  }
  compare('cumulative',resources.baseline,final,scan.files)
  if (previous) compare('turn',previous.tree,final,scan.files)
  if (index && staged!==content && staged!==plan.source.snapshot)
    compare('index',resources.baseline,tree(objects,index.files),index.files)
  if (committed && summaryOf(committed.files)!==content)
    compare('committed',resources.baseline,tree(objects,committed.files),committed.files)
  const reports=saveReports(staging,plan.reports ?? [],scan.files)
  if (reports.length<(plan.reports?.length || 0)) warnings.push('部分指定的报告未生成或已被过滤，请核对实际产物')
  const summary={state,tree:final,head,bytes:scan.bytes,excluded,warnings,reports,views,
    complete:!excluded && Object.values(views).every(v=>!!v.sha256),previous:previous?.id ?? null}
  // Re-scan before publishing. Files may have changed after the process group
  // exited. A later manual edit also invalidates the cleanup preview.
  check(inspectChanges(input).state===state,'收集期间副本内容发生变化，请重新收集')
  publish(join(staging,'receipt.json'),JSON.stringify({id:artifactId,environment:id,runId:input.runId,copyId:resources.copyId,summary}))
  renameSync(staging,folder)
  syncFolder(archive)
  return summary
}
function part({home,id,artifactId,summary},view,kind,index) {
  const root=privateChild(archiveRoot(home,id),check(uuid(artifactId) && artifactId,'成果 ID 无效'))
  const record=summary.views[view]
  check(variants.includes(view) && record,'没有该差异版本')
  let path,digest,max
  if (kind==='report') {
    check(Number.isSafeInteger(index) && index>=0 && index<summary.reports.length,'没有该报告')
    path='file-'+index
    digest=summary.reports[index].sha256
    max=limits.report
  } else if (kind==='patch') {
    check(record.sha256,'补丁不完整，无法导出')
    path=view+'.patch'
    digest=record.sha256
    max=limits.patch
  } else {
    path=view+'.json'
    digest=record.manifest
    max=limits.manifest
  }
  const data=readSafe(join(root,path),max)
  check(sha(data)===digest,'成果文件的完整性摘要不符，请保留副本并检查备份')
  return data
}
export function verifyArchive(input) {
  const {home,id,artifactId,summary,runId,copyId=input.resources?.copyId}=input
  const path=privateChild(archiveRoot(home,id),check(uuid(artifactId) && artifactId,'成果 ID 无效'))
  const receipt=JSON.parse(readSafe(join(path,'receipt.json'),65536))
  check(receipt.id===artifactId && receipt.environment===id && receipt.copyId===copyId &&
    (receipt.runId ?? null)===(runId ?? null) && stamp(receipt.summary)===stamp(summary),
  '成果收集回执与登记不一致，请检查归档与备份')
  for (const [key,v] of Object.entries(summary.views)) {
    part(input,key,'manifest')
    if (v.sha256) part(input,key,'patch')
  }
  for (let i=0;i<summary.reports.length;i++) part(input,'cumulative','report',i)
  return true
}

// The archive remains useful after the copy has gone. Inventory checks
// report only UUIDs and fixed issue codes, never filenames or contents.
export function auditArchives({home,id,copyId,objectsId,saved}) {
  const root=archiveRoot(home,id)
  const issues=[]
  if (objectsId) {
    try { check(identity(join(root,'snapshot.git'))===objectsId,'快照目录发生变化') }
    catch { issues.push({id,issue:'snapshot_changed'}) }
  }
  const names=inventoryNames(root)
  const known=new Set(saved.map(a=>a.artifactId))
  if (names.some(name=>name.startsWith('.collect-'))) issues.push({id,issue:'staging'})
  for (const name of names) if (uuid(name) && !known.has(name))
    issues.push({id,artifactId:name,issue:'unregistered_result'})
  for (const item of saved) {
    try { verifyArchive({home,id,copyId,...item}) }
    catch { issues.push({id,artifactId:item.artifactId,issue:'archive_changed'}) }
  }
  return issues
}

export function artifactBytes(input,{view='cumulative',report}={}) {
  check(input.summary.complete,'成果有未收录内容，禁止作为完整补丁导出，请保留副本')
  return part(input,view,report==null?'patch':'report',report)
}
export function artifactManifest(input,view='cumulative') {
  return JSON.parse(part(input,view,'manifest'))
}
export function previewText(data,binary=false) {
  if (binary) return {binary:true,text:'二进制文件，已保留原始字节。',truncated:false}
  let text=data.subarray(0,textLimit).toString('utf8')
  const truncated=data.length>textLimit
  const clean=redact(text)
  return {text:clean,truncated,redacted:clean!==text,binary:false}
}
export function artifactDiff(input,{view='cumulative',file,report}={}) {
  if (report!=null) return previewText(part(input,'cumulative','report',report),input.summary.reports[report].binary)
  if (!input.summary.views[view]?.sha256) return {truncated:true,text:'补丁超出大小限制，现场已保留。'}
  const patch=part(input,view,'patch')
  if (file==null) return previewText(patch)
  const manifest=artifactManifest(input,view)
  check(Number.isSafeInteger(file) && file>=0 && file<manifest.length,'文件编号无效')
  const {offset,length,binary}=manifest[file]
  return previewText(patch.subarray(offset,offset+length),binary)
}
