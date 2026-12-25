import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { check, foldedPath, line, now, registeredRoot } from './common.mjs'
import { directoryIdentity } from './harness.mjs'
import { inspectProject, addProject, projectId } from './onboarding.mjs'
import { destination } from './targets.mjs'
import { targetKey } from './discovery-targets.mjs'
import { saveSpace, separateSpace } from './spaces.mjs'
import { limits } from './discovery-files.mjs'

const keyOf=info=>targetKey(info.target)+(info.physical?':inode:'+info.physical:':path:'+info.root)
const atPath=(target,root)=>targetKey(target)+':'+root
const byId=(rows,id)=>check(rows.get(id),'候选已移除，请重新发现。')
const sourcesOf=row=>[...new Set([...row.paths.values()].flatMap(path=>[...path.keys()]))]
function projectView(space) {
  const {id,label,keywords,summary,touched,mode,personal,agent,policy,refs,output}=space
  return {id,label,keywords,summary,touched,mode,personal,agent,policy,refs,output,...destination(space)}
}

function remoteMatches(spaces,target,root) {
  return spaces.filter(s=>s.ssh===target.ssh && s.root===root &&
    (s.container===target.container || target.containerId && s.containerId===target.containerId))
}
const changed=(s,target)=>s.containerId && s.containerId!==target.containerId

function inspectRemote(store,{root,target,label,type,markers,gitFile}) {
  separateSpace(store,{...target,root})
  // A batch may include a hundred directories. Fetch the full registration
  // only on a match, including when a pinned container was renamed.
  const nearby=store.many('SELECT id,ssh,container,containerId,root FROM spaces WHERE ssh=? AND root=?',target.ssh,root)
  const matches=remoteMatches(nearby,target,root)
  check(matches.length<=1 && !matches.some(s=>changed(s,target)),'目标已变化，请重新检查。')
  return {root,target,label:line(label,60),type,markers,gitFile,basis:markers,summary:'',keywords:'',
    policy:'vault',refs:[],existing:matches[0] && store.requireSpace(matches[0].id)}
}

function view(row) {
  const {id,info,paths}=row
  const sources=sourcesOf(row)
  let at=null,count=0
  for (const values of paths.values()) for (const detail of values.values()) {
    if (detail.at && detail.at>at) at=detail.at
    count+=detail.count || 0
  }
  const {label,root,markers,type,gitFile,issue,target}=info
  const aliases=[...paths.keys()].filter(path=>path!==root)
  return {id,label,root,markers,type,issue,sources,count,at,...(target && {target}),
    alias:aliases[0],aliases:aliases.length,gitFile,notes:[]}
}

// Resolve only registrations sharing the literal candidate spelling (or a
// legacy case variant). A remote registration never makes a local stat call.
function annotate(rows,spaces) {
  const local=new Map(),labels=new Map(),remote=new Set(),byRoot=new Map()
  const index=(map,key,val)=>{
    if (!map.has(key)) map.set(key,[])
    map.get(key).push(val)
  }
  for (const s of spaces) {
    const isLocal=!s.ssh && !s.container
    if (isLocal) index(local,foldedPath(s.root),s)
    else {
      index(byRoot,s.root,s)
      remote.add(foldedPath(s.root))
      remote.add(foldedPath(s.label))
    }
    index(labels,foldedPath(s.label),atPath(isLocal?null:s,s.root))
  }
  const folders=new Set()
  for (const row of rows) {
    const same=local.get(foldedPath(row.root)) || []
    const matches=row.target?remoteMatches(byRoot.get(row.root) || [],row.target,row.root):
      same.filter(s=>s.root===row.root || registeredRoot(s.root)===row.root)
    if (matches.length===1) {
      if (row.target && changed(matches[0],row.target)) row.issue='containerChanged'
      else {
        row.existing=matches[0].id
        row.label=matches[0].label
      }
    } else if (matches.length>1) row.issue='ambiguous'
    index(labels,foldedPath(row.label),atPath(row.target,row.root))
    if (!row.issue) folders.add(atPath(row.target,row.root))
  }
  const parents=new Set()
  for (const row of rows) {
    if (labels.get(foldedPath(row.label)).some(root=>root!==atPath(row.target,row.root))) row.notes.push('同名，核对路径')
    if (!row.target && (remote.has(foldedPath(row.root)) || remote.has(foldedPath(row.label)))) row.notes.push('另有远端项目，本机独立')
    if (row.gitFile) row.notes.push('Git 工作树或子模块，单独管理')
    if (row.aliases) row.notes.push('已解析路径别名')
    for (let path=dirname(row.root);path!=='/';path=dirname(path)) {
      const parent=atPath(row.target,path)
      if (folders.has(parent) || (row.target?remoteMatches(byRoot.get(path) || [],row.target,path).length:local.get(foldedPath(path))?.some(s=>s.root===path))) {
        row.notes.push('嵌套目录，可单独添加')
        parents.add(parent)
        break
      }
    }
  }
  for (const row of rows) if (parents.has(atPath(row.target,row.root))) row.notes.push('包含其他候选项目')
  const age=now()
  const score=r=>(r.at?10/(1+Math.max(0,age-r.at)/604800000):0)+Math.log2(1+r.count)
  const frequent=rows.filter(r=>!r.issue && !r.existing && (r.at || r.count>1))
    .sort((a,b)=>score(b)-score(a)).slice(0,3)
  for (const r of frequent) r.recommended=r.count>1?'多条会话记录':'按最近更新'
  return rows
}

function verifyDirectory(row,verified) {
  if (row.info.target) {
    check(!row.info.issue && verified?.has(row.id),'目标环境、目录或工程标记已变化或无法访问，请重新检查。')
    return
  }
  const {root,physical,issue}=row.info
  let valid=false
  try {
    valid=!issue && physical && directoryIdentity(root)===physical &&
      [...row.paths.keys()].every(path=>realpathSync.native(path)===root)
  } catch { /* Directory or alias disappeared. */ }
  check(valid,'目录或别名已变化，请返回列表重新检查。')
}

function batch(items,select) {
  check(Array.isArray(items) && items.length && items.length<=limits.manual,'请每批选择 1 至 100 个项目。')
  const ids=items.map(select)
  check(ids.every(i=>typeof i==='string' && i.length<=40) && new Set(ids).size===ids.length,'请勿重复选择或使用无效候选。')
  return ids
}

export class Candidates {
  rows=new Map()
  ignored=new Set()
  clear() {
    this.rows.clear()
    this.ignored.clear()
  }
  list(store) {
    if (!this.rows.size) return []
    const spaces=store.many('SELECT id,label,root,ssh,container,containerId FROM spaces')
    return annotate([...this.rows.values()].map(view),spaces)
  }
  ignore(id) {
    const row=byId(this.rows,id)
    this.ignored.add(keyOf(row.info))
    this.rows.delete(id)
  }
  removeSource(source,keep) {
    for (const row of this.rows.values()) {
      for (const [path,details] of row.paths) {
        if (keep?.has(path)) continue
        if (details.delete(source)) row.preview=null
        if (!details.size) row.paths.delete(path)
      }
      if (!row.paths.size) this.rows.delete(row.id)
      else if (!row.paths.has(row.info.path)) row.info.path=row.paths.keys().next().value
    }
  }
  retry(id) {
    const row=byId(this.rows,id)
    row.preview=null
    const physical=row.info.physical
    const origins=new Map([...row.paths].map(([path,details])=>[path,new Map(details)]))
    return {physical,origins,target:row.info.target}
  }
  merge(info,details) {
    const key=keyOf(info)
    let found
    for (const row of this.rows.values()) {
      if (targetKey(row.info.target)!==targetKey(info.target)) continue
      const same=keyOf(row.info)===key
      if (same && row.info.root===info.root) {found=row;continue}
      // A rename can preserve the inode. A new directory can also take
      // over the previous root. Both need a fresh candidate and selection.
      if (same || row.info.root===info.root && info.physical && row.info.physical) {
        this.rows.delete(row.id)
        continue
      }
      // A previously missing directory now exists or its alias has moved.
      // Never carry approval or history to a replacement physical directory.
      if (row.paths.delete(info.path)) {
        row.preview=null
        if (!row.paths.size) this.rows.delete(row.id)
      }
    }
    if (this.ignored.has(key)) return true
    if (!found) {
      if (this.rows.size>=limits.candidates) return false
      found={id:randomUUID(),paths:new Map()}
      this.rows.set(found.id,found)
    }
    found.info=info
    found.preview=null
    const origins=found.paths.get(info.path) || new Map()
    for (const [source,meta] of details) origins.set(source,meta)
    found.paths.set(info.path,origins)
    return true
  }
  remoteBatch(items,commit) {
    const ids=batch(items,item=>commit?item?.id:item)
    return ids.map(id=>this.rows.get(id)).filter((row,i)=>row?.info.target && !row.info.issue &&
      (!commit || row.preview && row.preview.token===items[i].token && row.preview.until>now()))
  }
  preview(store,ids,verified) {
    batch(ids,id=>id)
    return ids.map(id=>{
      try {
        const row=byId(this.rows,id)
        row.preview=null
        verifyDirectory(row,verified)
        const {stamp,existing,...info}=row.info.target?inspectRemote(store,row.info):inspectProject(store,row.info.root,true)
        check(info.root===row.info.root,'changed')
        verifyDirectory(row,verified)
        if (existing) return {id,existing:projectView(existing)}
        const token=randomUUID()
        row.preview={token,stamp,until:now()+900000}
        return {id,token,...info,sources:sourcesOf(row)}
      } catch { return {id,retryDirectory:true,error:'目录不可用、受保护或已变化，请重新检查并选择。'} }
    })
  }
  commit(store,items,verified) {
    batch(items,item=>item?.id)
    return items.map(({id,token,label,summary,keywords})=>{
      try {
        const row=byId(this.rows,id)
        const result=store.tx(()=>{
          const preview=row.preview
          check(preview && preview.token===token && preview.until>now(),'预览已过期或已更新，请重新预览。')
          verifyDirectory(row,verified)
          // A lost reply, another window, or repeated confirmation must
          // never upsert, even when the requested edits are different.
          const remote=row.info.target && inspectRemote(store,row.info)
          const existing=(remote || inspectProject(store,row.info.root,true)).existing
          if (existing) return {id,existing:true,project:projectView(existing)}
          check(!preview.used,'请重新预览后再添加。')
          check([label,summary,keywords].every(x=>x===undefined || typeof x==='string') &&
            (label?.length??0)<=64 && (summary?.length??0)<=800 && (keywords?.length??0)<=360,'请缩短项目资料。')
          const project=remote?saveSpace(store,{...remote.target,root:remote.root,id:projectId(store,remote.label),
            label:label || remote.label,summary,keywords,policy:remote.policy,refs:[],mode:'plan',personal:false}):
            addProject(store,{path:row.info.root,stamp:preview.stamp,label,summary,keywords},true)
          check(project.root===row.info.root,'目录已变化，请重新预览。')
          verifyDirectory(row,verified)
          return {id,project:projectView(project)}
        })
        row.preview.used=true
        return result
      } catch (e) {
        const known=/^(目录或别名|目标环境|目标已变化|预览已|请重新预览|请缩短|文件夹或项目资料|请移除工作区|工作区不可与)/u.test(e.message)
        return {id,retryDirectory:/^(目录或别名|目标)/u.test(e.message),error:known?e.message:'添加失败，请检查目录或重新预览。'}
      }
    })
  }
}
