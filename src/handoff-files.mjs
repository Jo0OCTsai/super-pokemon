// The receiver writes numbered blocks under its own private archive. Git
// only ever applies to a throwaway index in the receiver's bare object DB.
import { join, dirname } from 'node:path'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync, renameSync } from 'node:fs'
import { check, foldedPath } from './common.mjs'
import { changes, current, artifactBytes, verifyArchive } from './artifact-store.mjs'
import { validateCopy, gitFiles } from './worktrees.mjs'
import { archiveRoot, checkSpace, exists, git, identity, inventoryNames, limits, privateChild, publish,
  readSafe, regular, sha, stamp, summaryOf, syncFolder, sensitiveContent, utf8 } from './environment-fs.mjs'
import { uuid } from './targets.mjs'

export const blockSize=120*1024
const digest=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v)
const oid=v=>typeof v==='string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)
const object=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))
export function checkBatch(e,batch) {
  check(object(batch,['id','target','items']) && uuid(batch.id) &&
    object(batch.target,['environment','instance','intent','physical','baseline','revision','snapshot','verification','shared']) &&
    typeof batch.target.verification==='boolean' && typeof batch.target.shared==='boolean' && (batch.target.shared || !batch.items?.length) &&
    Array.isArray(batch.items) && batch.target.shared===!!batch.items.length && batch.items.length<=12,'交接范围无效')
  const dest=batch.target
  check(dest.environment===e.id && dest.instance===e.instance && dest.intent===e.intent &&
    dest.physical===e.physical && dest.physical && dest.baseline===e.resources.baseline && oid(dest.baseline) &&
    dest.revision===(e.plan.source.revision ?? null) && dest.snapshot===e.plan.source.snapshot,'接收目标、物理副本或基线不匹配')
  let bytes=0
  const unique=new Set()
  for (const i of batch.items) {
    if (['summary','evidence','review','report'].includes(i?.kind)) {
      check(!dest.verification && object(i,['id','seal','kind','bytes','sha256']) && uuid(i.id) && !unique.has(i.id) &&
        digest(i.seal) && digest(i.sha256) && Number.isSafeInteger(i.bytes) && i.bytes>0 && i.bytes<=32000 &&
        (bytes+=i.bytes)<=limits.patch,'文本交接范围或大小不正确')
      unique.add(i.id)
      continue
    }
    check(object(i,['id','seal','artifact','bytes','sha256','manifest','tree','baseline']) &&
      uuid(i.id) && uuid(i.artifact) && !unique.has(i.id) && digest(i.seal) && digest(i.sha256) && digest(i.manifest) &&
      oid(i.tree) && i.tree!==dest.baseline && i.baseline===dest.baseline && Number.isSafeInteger(i.bytes) &&
      i.bytes>0 && (bytes+=i.bytes)<=limits.patch,'补丁基线不一致、范围无效或合计超过 32 MiB')
    unique.add(i.id)
  }
  return stamp(batch)
}
export function readPatch(input) {
  verifyArchive(input)
  return artifactBytes(input)
}
const partName=(i,n)=>'part-'+i+'-'+n
function staging(input,create=false) {
  check(uuid(input.batch.id),'暂存标识无效')
  const archive=archiveRoot(input.home,input.id)
  const dir='receive-'+input.batch.id
  if (!create && !exists(join(archive,dir))) return
  return privateChild(archive,dir,create)
}
function marker(dir,name) {
  const path=join(dir,name)
  if (exists(path)) return JSON.parse(readSafe(path,65536))
}
function blockLocation(input) {
  const {index,offset,batch}=input
  check(Number.isInteger(index) && index>=0 && index<batch.items.length && Number.isInteger(offset) && offset>=0 &&
    offset%blockSize===0 && offset<batch.items[index].bytes,'交接分块范围无效')
  return partName(index,offset/blockSize)
}
export function stageBlock(input) {
  const file=blockLocation(input)
  const {index,offset,batch}=input
  const data=Buffer.from(input.data)
  check(data.length===Math.min(blockSize,batch.items[index].bytes-offset) && sha(data)===input.digest,'交接块摘要或长度错误')
  const dir=staging(input,true)
  check(!marker(dir,'prepared'),'已有应用意图，必须先核实目标')
  const path=join(dir,file)
  if (exists(path)) check(sha(readSafe(path,blockSize))===input.digest,'重复交接的字节不一致')
  else {
    checkSpace(dir,data.length)
    // One owner holds the I/O lock. A crash can leave at most one orphan
    // scratch file, never a half-written final block.
    const temp=join(dir,'writing')
    if (exists(temp)) { regular(temp); unlinkSync(temp) }
    publish(temp,data)
    renameSync(temp,path)
    syncFolder(dir)
  }
  return {offset:offset+data.length,digest:input.digest}
}
function readBlocks(input,dir,index,whole=false) {
  const item=input.batch.items[index]
  const hashParts=[]
  let offset=0
  while (offset<item.bytes) {
    const path=join(dir,partName(index,offset/blockSize))
    if (!exists(path)) break
    const data=readSafe(path,blockSize)
    check(data.length===Math.min(item.bytes-offset,blockSize),'暂存块长度不正确')
    hashParts.push(data)
    offset+=data.length
  }
  const data=Buffer.concat(hashParts)
  if (whole) check(offset===item.bytes && sha(data)===item.sha256,'接收未完成或内容摘要错误')
  return whole?data:{offset,sha256:sha(data)}
}
export function clearBlocks(input) {
  const dir=staging(input)
  if (!dir) return true
  for (const name of inventoryNames(dir)) {
    if (!/^(?:part-\d+-\d+|writing)$/.test(name)) continue
    const file=join(dir,name)
    regular(file)
    unlinkSync(file)
  }
  syncFolder(dir)
  return true
}
export function verifyInput(input) {
  validateCopy({...input,executing:true})
  const {content,excluded,head,staged,state}=current(input,false)
  const expected=input.receipt ?? input.resources.receipt
  const linked=input.plan.mode==='worktree'
  check(!excluded && (!linked || (head===input.plan.source.revision && staged===input.plan.source.snapshot)) &&
    content===(expected?.snapshot ?? input.plan.source.snapshot) && (!expected || expected.physical===input.resources.copyId &&
      expected.environment===input.id && (!expected.state || state===expected.state)),'目标副本在交付前后发生变化，已阻止派发')
  return {state,content}
}
function finish(input,dir,prepared) {
  const {state}=verifyInput({...input,receipt:prepared})
  const receipt={...prepared,state}
  const saved=marker(dir,'receipt')
  if (saved) check(stamp(saved)===stamp(receipt),'应用回执与实际副本不符')
  else publish(join(dir,'receipt'),JSON.stringify(receipt))
  return receipt
}
export function inspectBatch(input) {
  const dir=staging(input,true)
  const prepared=marker(dir,'prepared')
  if (prepared) {
    check(prepared.batch===stamp(input.batch),'应用意图与原授权不符')
    // If a crash interrupted materialization, only an exact, complete
    // result may be acknowledged. We never finish a partial write by replay.
    try { return {receipt:finish(input,dir,prepared)} }
    catch { return {unknown:true} }
  }
  return {parts:input.batch.items.map((_,i)=>readBlocks(input,dir,i))}
}

function patched(objects,index,base,patches) {
  check(oid(base),'基线对象无效')
  git(objects,['read-tree',base],{index})
  for (const input of patches) {
    const apply=['apply','--cached','--binary','--whitespace=nowarn']
    git(objects,[...apply,'--check','-'],{index,input})
    git(objects,[...apply,'-'],{index,input})
  }
  const tree=git(objects,['write-tree'],{index})
  check(oid(tree),'无法生成交接快照')
  return {tree,files:gitFiles(objects,tree).files}
}
function affectedPaths(paths,files) {
  for (const f of files) {
    check(!f.symlink && ['A','D','M','R'].includes(f.status),'链接或类型变化需人工集成')
    for (const path of [f.name,f.from].filter(Boolean)) {
      const name=foldedPath(path)
      check(!paths.has(name),'多个补丁改动同一文件，请人工集成后指定已验收成果')
      paths.add(name)
    }
  }
}
function materialize(input,work,old,files) {
  const previous=new Map(old.map(f=>[f.name,f]))
  const next=new Map(files.map(f=>[f.name,f]))
  const wide=input.plan.mode==='docker' && input.plan.template.bindAccess==='private-parent'
  const root=input.resources.copyId
  const touch=name=>{
    check(identity(work)===root,'接收环境身份变化')
    let dir=work
    for (const part of name.split('/').slice(0,-1)) {
      dir=join(dir,part)
      if (!exists(dir)) {
        mkdirSync(dir,{mode:0o700})
        identity(dir)
        if (wide) chmodSync(dir,0o707)
      }
      identity(dir)
    }
    return join(work,name)
  }
  const dirs=new Set()
  for (const [name,f] of previous) {
    const newFile=next.get(name)
    if (newFile?.digest===f.digest && f.mode===newFile.mode) continue
    const path=touch(name)
    check(f.mode!=='120000' && sha(readSafe(path,limits.file))===f.digest,'文件已变化，保留接收现场')
    unlinkSync(path)
    dirs.add(dirname(path))
  }
  for (const [name,f] of next) {
    const oldFile=previous.get(name)
    if (oldFile?.digest===f.digest && f.mode===oldFile.mode) continue
    const path=touch(name)
    check(!exists(path) && f.mode!=='120000','目标含未授权文件或链接')
    const access=f.mode==='100755'?0o700:0o600
    writeFileSync(path,f.data,{mode:access,flag:'wx',flush:true})
    regular(path)
    chmodSync(path,wide?access|(access>>6):access)
    dirs.add(dirname(path))
  }
  for (const dir of dirs) syncFolder(dir)
  syncFolder(work)
}
export function applyBatch(input) {
  const {batch,resources:r}=input
  const dir=staging(input,true)
  if (marker(dir,'prepared')) return inspectBatch(input)
  const {work,objects}=validateCopy({...input,executing:true})
  check(identity(objects)===r.objectsId,'接收方快照对象库已被替换')
  verifyInput(input)
  const patches=[],items=[]
  // Text inputs are delivered to the harness via its approved prompt, never
  // materialized as files. The receiver must witness their exact bytes too.
  for (const [index,item] of batch.items.entries()) {
    const body=readBlocks(input,dir,index,true)
    if (item.kind) {
      const text=utf8(body)
      check(text.length<=8000 && text.trim() && !text.includes('\0') && !sensitiveContent(body),'文本交接不完整或疑似包含凭据')
    } else {
      patches.push(body)
      items.push(item)
    }
  }
  const temp=mkdtempSync(join(dir,'index-'))
  try {
    const base=r.baseline
    const original=gitFiles(objects,base).files
    check(summaryOf(original)===input.plan.source.snapshot,'接收方基线文件摘要不一致')
    const paths=new Set()
    let output={tree:base,files:original}
    for (const [i,item] of items.entries()) {
      output=patched(objects,join(temp,String(i)),base,[patches[i]])
      check(output.tree===item.tree,'应用结果与来源成果树不符')
      const diff=changes(objects,base,item.tree,output.files)
      check(stamp(diff.files)===item.manifest && diff.patch && sha(diff.patch)===item.sha256,'应用结果与指定文件清单不符')
      affectedPaths(paths,diff.files)
    }
    for (const path of paths) {
      let parent=dirname(path)
      while (parent!=='.') {
        check(!paths.has(parent),'交接文件与目录冲突，需要人工集成')
        parent=dirname(parent)
      }
    }
    if (patches.length>1) output=patched(objects,join(temp,'combined'),base,patches)
    if (batch.target.verification && input.plan.reports?.length) {
      // A pre-existing report can be supplied by the repository or the
      // developer's patch. It cannot witness this future verification.
      const existing=new Set(output.files.map(f=>foldedPath(f.name)))
      check(!input.plan.reports.some(path=>existing.has(foldedPath(path))),
        '预期测试报告已存在于输入中，请指定全新输出路径再验证')
    }
    const snapshot=summaryOf(output.files)
    const prepared={batch:stamp(batch),environment:input.id,physical:r.copyId,baseline:base,tree:output.tree,snapshot,
      verification:batch.target.verification,shared:batch.target.shared}
    checkSpace(work,output.files.reduce((n,f)=>n+f.size,0))
    verifyInput(input)
    publish(join(dir,'prepared'),JSON.stringify(prepared))
    materialize(input,work,original,output.files)
    return {receipt:finish(input,dir,prepared)}
  } finally { rmSync(temp,{recursive:true,force:true}) }
}
