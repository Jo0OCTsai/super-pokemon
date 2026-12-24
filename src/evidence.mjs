import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { check, now, redact, registeredRoot } from './common.mjs'
import { reference } from './agent-events.mjs'

// Model text can suggest a lookup, never authorize one. Preserve only bounded
// metadata at settlement. Opening a numbered claim requires a local action.
const maxBytes=512*1024, maxClaims=12, maxLines=80, maxChars=12000
const key=randomBytes(32)
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const identity=st=>[st.dev,st.ino,st.birthtimeNs].join(':')
const revision=st=>[identity(st),st.size,st.mtimeNs,st.ctimeNs].join(':')
const options={bigint:true}
const unsupported='未能在获准的本机原目录定位，待确认。'
const moved='项目目录已移动、替换或不可访问，请先核对工作区。'
const replaced='文件或上级目录已替换，不能按原依据打开。'
const blocked='文件类型、大小、路径或内容不适合在此显示，待确认。'
const stale='原始依据已变化或无法核对，已暂停召回。'
const missing=e=>e.code==='ENOENT'?'文件已删除或不存在，待确认。':e.code?'文件无法安全访问，待确认。':e.message

export function rootIdentity(root) {
  try {
    const canonical=registeredRoot(root)
    if (!canonical) return null
    const st=lstatSync(canonical,options)
    if (st.isDirectory()) return hash([canonical,identity(st)])
  } catch { /* A disconnected directory has no usable identity. */ }
  return null
}

const allowed=/\.(?:[cm]?[jt]sx?|swift|py|pyi|rs|go|java|kt|kts|m|mm|h|hpp|c|cc|cpp|cs|php|rb|dart|vue|svelte|css|scss|less|html?|xml|sql|mdx?|rst|txt|toml|json|ya?ml|sh|bash|zsh|lua|scala|gradle|mod|exs?)$/i
const sensitive=/(?:^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/)|(?:auth|login|session|passw|keystore|client[_-]?id|private|service[_-]?account|密钥|凭据|隐私|密码|令牌)|(?:^|\/)(?:settings|config|env)(?:\.|\/)/iu
function pathFor(raw,root) {
  const path=reference(raw,root)
  if (!path || !allowed.test(path) || sensitive.test(path) || path.split('/').length>12 ||
    /(?:^|\/)(?:profiles?|accounts?|keychain|kubeconfig|cert(?:ificate)?s?)\.(?:toml|json|ya?ml|txt|xml|sh)$/iu.test(path)) return
  return path
}
// Archived changes are addressed by a sealed manifest, never by opening
// a filename supplied by the client. Apply the same display rules to them.
export function evidencePathAllowed(name) {
  return !!name && pathFor(name)===name
}
export function evidenceTextAllowed(text) {
  return !/[\x00-\x08\x0b\x0c\x0e-\x1f\p{Bidi_Control}]/u.test(text) && redact(text)===text &&
    !/-----BEGIN [^\n]*KEY-----|(?:access|secret)[_ -]?key\s*[=:]|\b[A-Za-z0-9+/=_-]{80,}\b/iu.test(text)
}

// Only recognize whole path tokens. Never salvage a basename from an absolute
// path, URL or traversal. Backticks support paths with spaces.
export function claimsIn(text,root) {
  const rows=[],seen=new Set()
  const tokens=/(?:^|[\s(（\[「，,：。])(?:\x60([^\x60\n]{1,640})\x60|([^\s\x60,，。；;:：()（）[\]「」<>#]{1,600}\.[a-zA-Z]{1,10}(?:[:#]L?\d+(?:(?:-|:|–)L?\d+)?)?))(?=$|[\s\x60,，。；;:：)）\]」#])/gu
  // Markdown emphasis can surround an entire citation. Never strip path
  // characters or extract a trusted suffix from an untrusted prefix.
  text=text.replace(/(^|[\s(（\[「，,：。])\*\*([^*\n]{1,640})\*\*(?=$|[\s,，。；;:：)）\]」#])/gu,'$1$2')
  for (const match of text.matchAll(tokens)) {
    const raw=match[1] || match[2]
    const parts=/^(.+\.[a-zA-Z]{1,10})(?:[:#]L?(\d+)(?:(-|:|–)L?(\d+))?)?$/u.exec(raw)
    if (!parts || !allowed.test(parts[1])) continue
    const path=pathFor(parts[1],root)
    const tail=text.slice(match.index+match[0].length,match.index+match[0].length+96)
    const range=!parts[2] && (/^\s*(?:[:#]L?)(\d+)(?:[-–]L?(\d+))?/u.exec(tail) ||
      /^[\s，,·：:]*?(?:[\w.]+\(\)[\s，,·：:]*)?第?\s*(\d+)\s*(?:[-–至到~]\s*(\d+)\s*)?行/u.exec(tail))
    const start=Number(parts[2] ?? range?.[1] ?? 1)
    const end=Number((parts[3]!==':' && parts[4]) || range?.[2] || start)
    const explicit=!!(parts[2] || range)
    const valid=path && start>0 && end>=start && end<=maxBytes
    const item=valid?{path,start,end,explicit}:{unavailable:blocked}
    const id=JSON.stringify(item)
    if (seen.has(id)) continue
    seen.add(id)
    rows.push(item)
    if (rows.length>=maxClaims) break
  }
  return rows
}

export function authorizedRoot(store,job) {
  const plan=JSON.parse(job.plan)
  const space=store.space(job.space)
  check(plan?.kind==='local' && !job.environment && !plan.environment && !plan.runner && plan.space===job.space &&
    !!plan.local?.directory && !store.demo,unsupported)
  check(space?.kind==='local' && space.root===plan.root && plan.local.directory===rootIdentity(plan.root),moved)
  return plan.root
}
function inspect(root,claim) {
  check(claim.path && pathFor(claim.path,root)===claim.path,blocked)
  const segments=claim.path.split('/')
  let path=root,st
  const chain=[]
  for (let i=0;i<segments.length;i++) {
    path=join(path,segments[i])
    st=lstatSync(path,options)
    const last=i===segments.length-1
    check(last?st.isFile() && st.nlink===1n && st.size>0n && st.size<=maxBytes:st.isDirectory(),blocked)
    chain.push(identity(st))
  }
  check(realpathSync.native(path).normalize('NFC')===path.normalize('NFC'),blocked)
  const file=hash(chain)
  if (claim.file) check(claim.file===file,replaced)
  return {path,file,stamp:hash([file,revision(st)]),st}
}
export function finishEvidence(store,job,text,time) {
  const plan=JSON.parse(job.plan)
  if (!plan?.local?.directory || job.environment) return
  const rows=claimsIn(text,plan.root)
  if (!rows.length) return
  const claims=rows.map(item=>{
    if (!item.path) return item
    try {
      const {file,stamp}=inspect(authorizedRoot(store,job),item)
      return {...item,file,stamp}
    } catch (e) { return {...item,unavailable:missing(e)} }
  })
  store.run('INSERT INTO job_evidence(job,recorded,claims) VALUES(?,?,?)',job.id,time,JSON.stringify(claims))
}
const rowFor=(store,id)=>store.one('SELECT * FROM job_evidence WHERE job=?',id)
function facts(store,job,index) {
  check(job.status==='succeeded' && Number.isSafeInteger(index) && index>=0,'只能核对已完成任务中的依据。')
  const row=check(rowFor(store,job.id),unsupported)
  const claim=check(JSON.parse(row.claims)[index],unsupported)
  check(!claim.unavailable && claim.file && claim.stamp,claim.unavailable || unsupported)
  const root=authorizedRoot(store,job)
  const value=inspect(root,claim)
  return {...value,claim,recorded:row.recorded,changed:claim.stamp!==value.stamp}
}
const proofOf=(job,index,stamp)=>createHmac('sha256',key).update(JSON.stringify([job,index,stamp])).digest('hex')
function readWindow(store,job,index) {
  const {claim,recorded,st,path,stamp,changed}=facts(store,job,index)
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  let text
  try {
    const same=()=>check(revision(fstatSync(fd,options))===revision(st) && facts(store,job,index).stamp===stamp,replaced)
    same()
    const buf=Buffer.alloc(Number(st.size))
    let offset=0
    while (offset<buf.length) offset+=check(readSync(fd,buf,offset,buf.length-offset,offset),replaced)
    same()
    text=new TextDecoder('utf-8',{fatal:true}).decode(buf).replace(/\r\n/g,'\n')
  } finally { closeSync(fd) }
  check(evidenceTextAllowed(text),blocked)
  const all=text.replace(/\n$/,'').split('\n')
  check(claim.end<=all.length,'回答引用的行号超出当前文件范围，待确认。')
  const from=Math.max(1,claim.start-3)
  const to=Math.min(all.length,from+maxLines-1,claim.explicit?claim.end+3:30)
  const lines=[]
  let left=maxChars
  for (let i=from;i<=to;i++) {
    const line=all[i-1]
    if (line.length>left) break
    lines.push(line)
    left-=line.length+1
  }
  const last=from+lines.length-1
  check(last>=claim.start,'单行内容过长，无法安全展示，待确认。')
  const partial=last<(claim.explicit?claim.end:all.length)
  return {index,path:claim.path,start:claim.start,end:claim.explicit?claim.end:last,explicit:claim.explicit,from,lines,partial,
    recorded,opened:now(),changed,proof:last>=claim.end?proofOf(job.id,index,stamp):null}
}
export function openEvidence(store,{id,index}) {
  check(process.env.SUPER_POKEMON_WORKER!=='1','仅限本机用户核对依据。')
  const job=store.job(id)
  try { return readWindow(store,job,index) }
  catch (e) { return {index,unavailable:missing(e)} }
}

export function verifySource(store,job,{index,proof}) {
  const {stamp,claim,changed}=facts(store,job,index)
  check(proof===proofOf(job.id,index,stamp),'请重新打开原文，核对当前版本后再确认。')
  // A citation without line numbers describes only the displayed window.
  const window=!claim.explicit && readWindow(store,job,index)
  if (window) check(window.proof===proof,'文件又有变化，请重新打开原文。')
  return {index,stamp,path:claim.path,start:claim.start,end:window?window.end:claim.end,checked:now(),changed}
}
export function noteSource(store,note) {
  if (!note.job || note.scope==='personal') return
  const row=store.one('SELECT evidence FROM note_sources WHERE note=?',note.id)
  if (!row) return
  const {index,path,start,end,stamp,checked,changed}=JSON.parse(row.evidence)
  let valid=false
  try {
    const job=store.job(note.job)
    const current=facts(store,job,index)
    valid=job.space===note.scope && current.stamp===stamp && current.claim.path===path
  } catch { /* Keep provenance visible when a source disappears. */ }
  return {index,path,start,end,checked,changed,...(!valid?{stale}:{})}
}

// This projection never interprets commands, "tests passed", or numbers
// written in the answer as structured execution or independent verification.
export function resultFacts(store,job) {
  const row=rowFor(store,job.id)
  const claims=row?JSON.parse(row.claims).map(({file,stamp,...item},index)=>{
    if (item.unavailable) return {...item,index}
    try { return {...item,index,changed:facts(store,job,index).changed} }
    catch (e) { return {...item,index,unavailable:missing(e)} }
  }):[]
  const run=store.one('SELECT run_id,simulated FROM execution_runs WHERE job=? ORDER BY id DESC LIMIT 1',job.id)
  const events=run?store.many("SELECT seq,type,status,summary,metadata FROM execution_events WHERE run_id=? AND type IN ('file_changed','tool_completed') ORDER BY seq",run.run_id)
    .map(({metadata,...row})=>({...row,action:JSON.parse(metadata || '{}')?.action})):[]
  const plan=JSON.parse(job.plan || 'null')
  return {claims,recorded:row?.recorded,events,simulated:!!run?.simulated,canCompare:!!plan?.local?.directory && !run?.simulated,
    mode:plan?.mode,references:!plan?.transfer && plan?.policy==='hybrid'?plan.refs:[],overview:plan?.transfer?'':plan?.summary || ''}
}
