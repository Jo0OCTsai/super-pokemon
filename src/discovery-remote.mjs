import { readFileSync } from 'node:fs'
import { basename, posix } from 'node:path'
import { check, contains } from './common.mjs'
import { limits, privateDir, skip, validDirectory } from './discovery-files.mjs'
import { markerNames, markerInfo } from './project-files.mjs'
import { recordTime } from './discovery-protocol.mjs'
import { connectDiscovery, protectedRemote } from './discovery-targets.mjs'

const scanner=readFileSync(new URL('./discovery-scan.sh',import.meta.url),'utf8')
const validPath=path=>validDirectory(path) && posix.normalize(path)===path && !path.endsWith('/') && !path.includes('\uFFFD')
const inputError='请使用目标环境中的绝对路径或 ~/ 下的具体目录，每行一个。'

export function remotePaths(text,scan=false) {
  check(typeof text==='string' && text.length<=210000,inputError)
  const paths=text.split(/\r\n?|\n/u).map(s=>s.trim()).filter(Boolean)
  check(paths.length && paths.length<=(scan?1:limits.manual),scan?'请指定一个开发目录。':'每次请提供 1 至 100 个目录。')
  return [...new Set(paths.map(line=>{
    const path=line.replace(/^(["'])(.*)\1$/u,'$2').replace(/\/+$/u,'')
    const value=path.startsWith('~/')?path.slice(1):path
    check(validPath(value) && !privateDir.test(value),inputError)
    return path
  }))]
}

function scanItem(path,physical,reason,tags,target,roots) {
  check(['','scope','inaccessible','missing','outside'].includes(reason),'protocol')
  const list=tags.split(' ').filter(Boolean)
  check(list.length<=markerNames.length && list.every(t=>markerNames.includes(t) || t==='gitFile'),'protocol')
  const markers=list.map(t=>t==='gitFile'?'.git':t)
  const issue=privateDir.test(path)?'private':protectedRemote(roots,path)?'protected':reason || undefined
  if (!issue) check(/^\d{1,24}:\d{1,24}$/u.test(physical),'protocol')
  return {path,root:path,label:basename(path),target,physical:issue?undefined:physical,issue,...markerInfo(markers,list.includes('gitFile'))}
}

// Remote output is untrusted. Reconcile each path with the requested roots,
// check depth and marker names again, and keep transport diagnostics private.
export async function scanRemote(connection,paths,depth=0) {
  check(paths.length>0 && paths.length<=300 && paths.every(p=>validPath(p.startsWith('~/')?p.slice(1):p)),'scope')
  const {execute,target,roots}=connection
  check(roots.length<=2000 && roots.every(validDirectory),'scope')
  const input=[roots.length,...roots,...paths,''].join('\n')
  const args=[depth,limits.dirs,limits.entries,limits.candidates,markerNames.join(' '),[...skip].join(' '),limits.scanMs/1000].map(String)
  const output=await execute(['sh','-c',scanner,'spm-scan',...args],input)
  if (output==='runtime') throw new Error('stat')
  if (output==='scope') throw new Error('scope')
  const parts=output.split('\0')
  const [end,n,s,t,issue,empty]=parts.splice(-6)
  const [magic,home]=parts.splice(0,2)
  const visited=Number(n),skipped=Number(s)
  check(magic==='spm1' && end==='done' && empty==='' && parts.length%4===0 && parts.length<=limits.candidates*4 &&
    Number.isInteger(visited) && visited>=0 && visited<=limits.dirs && Number.isInteger(skipped) && skipped>=0 && skipped<=visited &&
    ['0','1'].includes(t) && ['','scope','outside','missing','inaccessible','timeout'].includes(issue),'protocol')
  if (paths.some(p=>p.startsWith('~/'))) check(validPath(home),'scope')
  const expected=paths.map(p=>p.startsWith('~/')?home+p.slice(1):p)
  check(expected.every(validPath),'scope')
  if (!depth) check(visited===paths.length && parts.length===4*paths.length,'protocol')
  const items=[]
  let invalid=0
  for (let i=0;i<parts.length;i+=4) {
    const path=parts[i]
    if (!validPath(path)) {invalid++;continue}
    if (depth) {
      const root=expected[0]
      check(contains(root,path) && path.split('/').length-root.split('/').length<=depth,'protocol')
      const children=posix.relative(root,path).split('/')
      if (children.some(name=>name.startsWith('.') || skip.has(name.toLowerCase()))) {invalid++;continue}
    } else check(path===expected[i/4],'protocol')
    const item=scanItem(path,parts[i+1],parts[i+2],parts[i+3],target,roots)
    if (depth && (!item.markers.length || item.issue)) invalid++
    else items.push(item)
  }
  return {items,visited,skipped:skipped+invalid,truncated:t==='1',issue:issue || undefined}
}

// One bounded probe per execution environment, outside any DB transaction.
// Revalidate the pinned container, device/inode and project markers twice,
// at review and immediately before registration.
export async function verifyRemote(store,rows,signal) {
  const groups=Map.groupBy(rows,r=>JSON.stringify(r.info.target))
  const verified=new Set()
  const queue=[...groups.values()]
  async function run() {
    while (queue.length) {
      signal.throwIfAborted()
      const batch=queue.shift()
      try {
        const connection=await connectDiscovery(store,batch[0].info.target,signal)
        const {items}=await scanRemote(connection,batch.map(r=>r.info.root))
        const byRoot=new Map(items.map(item=>[item.root,item]))
        for (const row of batch) {
          const {root,physical,markers,gitFile}=row.info
          const current=byRoot.get(root)
          if (physical && current?.physical===physical && current.gitFile===gitFile &&
              JSON.stringify(current.markers)===JSON.stringify(markers)) verified.add(row.id)
        }
      } catch {
        // One unavailable node should not block the rest of the batch.
        signal.throwIfAborted()
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(3,groups.size)},run))
  return verified
}

// The selected node, including the default Docker user, owns ~. Never
// forward local paths, provider settings, shell snippets or credentials.
export const remoteCatalog=Object.freeze([
  {id:'codex',label:'Codex',location:'~/.codex/state_5.sqlite'},
  {id:'claude',label:'Claude Code',location:'~/.claude/projects'},
  {id:'zcode',label:'ZCode',location:'~/.zcode/cli/db/db.sqlite'},
  {id:'pi',label:'Pi',location:'~/.pi/agent/sessions'},
  {id:'dsh',label:'DeepSeek Harness',location:'~/.dsh/sessions'},
])

const launchReader=[
  'unset CDPATH; cd / || exit 1',
  'case "$HOME" in /*) ;; *) printf scope; exit ;; esac',
  'node=$(command -v node) || { printf runtime; exit; }',
  'case "$node" in /*) ;; *) printf runtime; exit ;; esac',
  'exec /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin "$node" --no-warnings --input-type=module - "$@"',
].join('\n')

function reader(id) {
  const index=id==='codex' || id==='zcode'
  const script=readFileSync(new URL(index?'./discovery-index.mjs':'./discovery-headers.mjs',import.meta.url),'utf8')
  return script+'\n'+[
    'import {homedir} from "node:os"',
    'const [kind,suffix]=process.argv.slice(2), root=homedir()+suffix',
    'try {',
    '  if (realpathSync.native(root)!==root) throw new Error("scope")',
    index?'  const result=indexRows(kind,root)':
      '  const rows=[],result={...sessionHeaders(kind,root,false,row=>rows.push(row)),rows}',
    '  result.rows=result.rows.filter(row=>!row.remote).map(({cwd,key,at})=>({cwd,key,at}))',
    '  console.log(JSON.stringify(result))',
    '} catch (e) {',
    '  console.log(e.code==="ENOENT"?"absent":e.code==="EACCES"?"inaccessible":',
    '    ["scope","runtime"].includes(e.message)?e.message:"index")',
    '}',
  ].join('\n')
}

export async function readRemoteHistory(connection,source) {
  const {id,location}=source
  const raw=await connection.execute(['sh','-c',launchReader,'spm-history',id,location.slice(1)],reader(id))
  if (['runtime','scope','absent','inaccessible','index'].includes(raw)) throw new Error(raw)
  let result
  try { result=JSON.parse(raw) } catch {throw new Error('protocol')}
  const {rows,truncated,skipped=0}=result || {}
  check(Array.isArray(rows) && rows.length<=300 && typeof truncated==='boolean' &&
    Number.isInteger(skipped) && skipped>=0 && skipped<=5000,'protocol')
  const seen=new Set(),origins=new Map()
  let invalid=0
  for (const row of rows) {
    if (!validPath(row?.cwd) || privateDir.test(row.cwd) || !/^[a-f0-9]{64}$/.test(row.key)) {invalid++;continue}
    if (seen.has(row.key)) continue
    seen.add(row.key)
    if (!origins.has(row.cwd)) origins.set(row.cwd,{count:0,at:null})
    const meta=origins.get(row.cwd)
    meta.count++
    const at=recordTime(row.at)
    if (at && at>meta.at) meta.at=at
  }
  return {origins,records:seen.size,truncated,skipped:skipped+invalid}
}
