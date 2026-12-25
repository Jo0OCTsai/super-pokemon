import { randomUUID } from 'node:crypto'
import { check, clean, now } from './common.mjs'
import { protectedSpaceRoots, saveSpace } from './spaces.mjs'
import { assessRules } from './router.mjs'
import { discoverySources, readHistory } from './discovery-sources.mjs'
import { discoverInWorker } from './discovery-worker.mjs'
import { validDirectory, limits, pastedPaths } from './discovery-files.mjs'
import { connectDiscovery, discoveryTarget, listContainers, remoteIssue, sshHosts, targetKey, targetName } from './discovery-targets.mjs'
import { remotePaths, scanRemote, verifyRemote, remoteCatalog, readRemoteHistory } from './discovery-remote.mjs'
import { hashOf } from './session-spec.mjs'
import { Candidates } from './discovery-candidates.mjs'

const instances=new WeakMap()
const manual=['choose','drop','paste','hint','scan','retry']
const validList=items=>Array.isArray(items) && items.length>0 && items.length<=limits.manual
const sourceView=({id,instance,path,source,version,location,stamp,reason,sdk})=>({
  id,instance,path,source,version,location,stamp,reason,...(sdk && {usesSdk:true}),
})
const progress=op=>({operation:op.id,active:op.active,canceled:op.signal.aborted,type:op.type,
  phase:op.phase,current:op.current,visited:op.visited,records:op.records,skipped:op.skipped,
  issue:op.issue,truncated:op.truncated,results:op.results,containers:op.containers})

function pendingHints(hints,rows) {
  const present=(hint,path)=>rows.some(row=>{
    const target=row.target
    if (!target || row.issue || row.root!==path) return false
    if (hint.ssh) return hint.port===22 && target.kind==='ssh' && target.ssh===hint.ssh
    return target.kind==='docker' && [target.container,target.containerId].includes(hint.container)
  })
  return hints.map(h=>({...h,paths:h.paths.filter(path=>!present(h,path))})).filter(h=>h.paths.length)
}

// Each open window gets fresh, in-memory candidates. No durable grants,
// history keys, scans, or recommendations are included in a board snapshot.
class Discovery {
  candidates=new Candidates()
  hints=[]
  external=new Map()
  pending=new Set()
  constructor(store) { this.store=store }
  close() {
    this.verifying?.abort()
    this.verifying=null
    this.op?.controller.abort()
    this.session=null
    this.op=null
    this.candidates.clear()
    this.hints=[]
    this.external.clear()
    this.sources=[]
    return Promise.allSettled(this.pending)
  }
  open() {
    void this.close()
    this.session=randomUUID()
    this.sources=discoverySources(this.store).map(sourceView)
    return {session:this.session,sources:this.sources,limits,rows:[],hints:[],external:[],remoteCatalog}
  }
  status() {
    const op=this.op
    const status={...(op?progress(op):{active:false}),size:this.candidates.rows.size}
    if (status.active) return status
    const rows=this.candidates.list(this.store)
    return {...status,rows,hints:pendingHints(this.hints,rows),external:[...this.external.values()]}
  }
  requireSession(data) {
    check(this.session && data.session===this.session,'本次发现已关闭，请重新打开。')
  }
  async reset(source) {
    const session=this.session
    const op=this.op
    if (op?.active) {
      op.controller.abort()
      await op.done
      this.requireSession({session})
      check(this.op===op,'发现操作已变化。')
    }
    this.hints=this.hints.filter(h=>source && h.source!==source)
    if (source) {
      this.external.delete(source)
      this.candidates.removeSource(source)
    } else {
      this.external.clear()
      this.candidates.clear()
    }
    this.op=null
    return this.status()
  }
  start(data) {
    const type=data.type==='scan' && data.target?'remoteScan':data.type
    let scan,depth,paths,origins,selections,physical,target,host
    if (type==='containers') {
      check(data.confirm===true && typeof data.ssh==='string','请确认在哪台主机列出运行中的容器。')
      host=data.ssh?discoveryTarget({kind:'ssh',ssh:data.ssh}).ssh:''
    } else if (type==='remoteHistory') {
      check(data.confirm===true && validList(data.sources) && new Set(data.sources).size===data.sources.length,
        '请明确选择并允许读取目标环境中的记录。')
      target=discoveryTarget(data.target)
      selections=data.sources.map(id=>check(remoteCatalog.find(source=>source.id===id),'来源无效，请重新选择。'))
    } else if (['remoteScan','remotePaths'].includes(type)) {
      check(data.confirm===true,'请先确认要连接的执行环境。')
      target=discoveryTarget(data.target)
      const recursive=type==='remoteScan'
      paths=remotePaths(recursive?data.path:data.text,recursive)
      depth=recursive?data.depth??limits.depth:0
      check(!recursive || Number.isInteger(depth) && depth>=1 && depth<=limits.depth,'查找深度为 1 至 4 层。')
    } else if (type==='history') {
      check(data.confirm===true && validList(data.sources) && data.sources.length<=this.sources.length,'请明确选择并允许读取所选历史位置。')
      const seen=new Set()
      selections=data.sources.map(selection=>{
        const source=this.sources.find(s=>s.instance===selection?.instance)
        check(source?.stamp && source.stamp===selection.stamp && !seen.has(source.instance),'发现来源或位置有变，请重新选择。')
        seen.add(source.instance)
        return source
      })
    } else if (type==='scan') {
      const roots=typeof data.path==='string'?pastedPaths(data.path):[]
      scan=roots.length===1?roots[0]:null
      depth=data.depth??limits.depth
      check(validDirectory(scan) && Number.isInteger(depth) && depth>=1 && depth<=limits.depth,'请指定一个开发目录，深度为 1 至 4 层。')
    } else if (type==='retry') {
      const prior=this.candidates.retry(data.id)
      target=prior.target
      check(!target || data.confirm===true,'请确认重新连接此执行环境。')
      origins=prior.origins
      physical=prior.physical
      paths=[...origins.keys()]
    } else {
      check(manual.includes(type),'未知的发现来源。')
      if (type==='hint') {
        const hint=this.store.get('directoryHint')
        check(hint?.until>now() && hint.path===data.path,'目录建议已过期，请重新选择。')
        paths=[hint.path]
      } else paths=type==='paste'?pastedPaths(data.text):data.paths
      check(validList(paths) && paths.every(p=>typeof p==='string' && p.length<=4096),'每次请提供 1 至 100 个目录。')
    }
    const controller=new AbortController()
    const op=this.op={id:randomUUID(),type,controller,signal:controller.signal,active:true,
      results:[],skipped:0,records:0,visited:0,phase:'directories',truncated:false}
    const remote=target || type==='containers'
    if (remote) op.phase='connecting'
    const run=type==='containers'?listContainers(this.store,host,op.signal).then(result=>Object.assign(op,result)):
      target?this.remote(op,{target,paths,depth,origins,physical,selections}):
      selections?this.history(op,selections):this.files(op,{paths,scan,depth},origins,physical)
    op.done=run.catch(error=>{
      if (!op.signal.aborted) op.issue=remote?remoteIssue(error):'inaccessible'
    }).finally(()=>{
      op.active=false
      this.pending.delete(op.done)
    })
    this.pending.add(op.done)
    return this.status()
  }
  sourceFor(target,kind,label) {
    const instance='remote:'+hashOf([targetKey(target),kind])
    this.external.set(instance,{instance,label:targetName(target)+' · '+label})
    return instance
  }
  async remote(op,{target,paths,depth,origins,physical,selections}) {
    const connection=await connectDiscovery(this.store,target,op.signal)
    op.signal.throwIfAborted()
    if (selections) {
      for (const selection of selections) {
        op.signal.throwIfAborted()
        op.phase='history'
        op.current=selection.id
        const source=this.sourceFor(connection.target,selection.id,selection.label)
        try {
          const history=await readRemoteHistory(connection,selection)
          op.signal.throwIfAborted()
          op.phase='directories'
          const {origins,records,truncated,skipped}=history
          const result=origins.size?await scanRemote(connection,[...origins.keys()]):{items:[],visited:0,skipped:0}
          op.signal.throwIfAborted()
          op.visited+=result.visited
          op.records+=records
          op.skipped+=skipped+result.skipped
          op.truncated||=truncated
          op.results.push({source,records,truncated})
          this.candidates.removeSource(source,origins)
          for (const item of result.items) {
            if (!this.candidates.merge(item,new Map([[source,origins.get(item.path)]]))) op.truncated=true
          }
        } catch (error) {
          op.signal.throwIfAborted()
          op.results.push({source,records:0,issue:remoteIssue(error)})
        }
      }
      return
    }
    op.phase='directories'
    const result=await scanRemote(connection,paths,depth)
    op.signal.throwIfAborted()
    const source=this.sourceFor(connection.target,depth?'scan':'paths',depth?'目录查找':'指定路径')
    op.visited=result.visited
    op.skipped=result.skipped
    op.truncated=result.truncated
    op.issue=result.issue
    for (const item of result.items) {
      const prior=(!physical || item.physical===physical) && origins?.get(item.path)
      if (!this.candidates.merge(item,prior || new Map([[source,{}]]))) op.truncated=true
    }
  }
  // Keep local-only actions synchronous. Remote checks must finish before
  // opening a registration transaction and cannot outlive this window.
  withVerified(data,commit) {
    const items=commit?data.items:data.ids
    const rows=this.candidates.remoteBatch(items,commit)
    const apply=verified=>commit?this.candidates.commit(this.store,items,verified):this.candidates.preview(this.store,items,verified)
    if (!rows.length) return apply()
    const controller=this.verifying=new AbortController()
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(16000)])
    const pending=verifyRemote(this.store,rows,signal).then(verified=>{
      this.requireSession(data)
      signal.throwIfAborted()
      return apply(verified)
    }).catch(error=>{
      if (signal.aborted) throw new Error('本次核对已取消或连接超时，请重新检查。')
      throw error
    }).finally(()=>{
      if (this.verifying===controller) this.verifying=null
      this.pending.delete(pending)
    })
    this.pending.add(pending)
    return pending
  }
  async history(op,selections) {
    for (const source of selections) {
      op.signal.throwIfAborted()
      op.phase='history'
      op.current=source.instance
      const seen=new Set(),origins=new Map(),hints=new Map()
      const result=await readHistory(this.store,source,op.signal,(rows,skipped)=>{
        op.signal.throwIfAborted()
        op.skipped+=skipped
        for (const {cwd,key,at,hint} of rows) {
          if (seen.has(key)) continue
          seen.add(key)
          op.records++
          if (hint) {
            const target=JSON.stringify(hint)
            if (!hints.has(target)) hints.set(target,{source:source.instance,...hint,paths:[]})
            const {paths}=hints.get(target)
            if (!paths.includes(cwd)) paths.push(cwd)
            continue
          }
          if (!origins.has(cwd)) origins.set(cwd,new Map([[source.instance,{count:0,at:null}]]))
          const meta=origins.get(cwd).get(source.instance)
          meta.count++
          if (at && at>meta.at) meta.at=at
        }
      })
      op.signal.throwIfAborted()
      op.skipped+=result.skipped || 0
      op.truncated||=!!result.truncated
      op.results.push({source:source.instance,records:seen.size,issue:result.issue,truncated:result.truncated})
      if (result.issue==='changed') continue
      if (!result.issue) {
        this.hints=this.hints.filter(h=>h.source!==source.instance)
        for (const {paths,...hint} of hints.values()) {
          for (let i=0;i<paths.length;i+=limits.manual) this.hints.push({...hint,paths:paths.slice(i,i+limits.manual)})
        }
        this.candidates.removeSource(source.instance,origins)
      }
      if (origins.size) await this.files(op,{paths:[...origins.keys()]},origins)
    }
  }
  async files(op,request,origins,physical) {
    op.signal.throwIfAborted()
    op.phase='directories'
    const roots=protectedSpaceRoots(this.store)
    const privateRoots=this.sources.filter(s=>s.location && s.id!=='codex').map(s=>s.location)
    const {visited,skipped}=op
    const update=({visited:n,skipped:s,item,truncated})=>{
      if (this.op!==op || op.signal.aborted) return
      if (n!==undefined) op.visited=visited+n
      if (s!==undefined) op.skipped=skipped+s
      if (truncated) op.truncated=true
      if (item) {
        const prior=(!physical || item.physical===physical) && origins?.get(item.path)
        const details=prior || new Map([[op.type,{}]])
        if (!this.candidates.merge(item,details)) op.truncated=true
      }
    }
    const result=await discoverInWorker({kind:'discovery',roots,privateRoots,...request},op.signal,update,limits.scanMs)
    update(result)
    if (result.issue) op.issue=result.issue
  }
  perform(action,data) {
    if (action==='discoveryOpen') return this.open()
    if (action==='discoveryClose' && !data.session) return this.close()
    this.requireSession(data)
    if (action==='discoveryClose') return this.close()
    if (action==='discoveryAbortCheck') return this.verifying?.abort()
    check(!this.verifying,'请等待目标核对完成。')
    if (action==='discoveryClear') return this.reset()
    if (action==='discoveryRemove') {
      check(this.sources.some(s=>s.instance===data.source) || manual.includes(data.source) || this.external.has(data.source),'请选择一个发现来源。')
      return this.reset(data.source)
    }
    if (action==='discoveryStatus' || action==='discoveryCancel') {
      check(this.op && this.op.id===data.operation,'这次发现已结束。')
      if (action==='discoveryCancel' && this.op.active) this.op.controller.abort()
      return this.status()
    }
    check(!this.op?.active,'请等待发现完成，或先取消。')
    switch (action) {
      case 'discoveryHosts':
        check(data.confirm===true,'请确认读取 SSH 配置中的主机别名。')
        return sshHosts(this.store)
      case 'discoveryRefresh': {
        const sources=discoverySources(this.store).map(sourceView)
        for (const old of this.sources) {
          if (!sources.some(s=>s.instance===old.instance && s.stamp===old.stamp)) {
            this.candidates.removeSource(old.instance)
            this.hints=this.hints.filter(h=>h.source!==old.instance)
          }
        }
        this.sources=sources
        this.op=null
        return {...this.status(),sources}
      }
      case 'discoveryStart': return this.start(data)
      case 'discoveryIgnore': this.candidates.ignore(data.id);return this.status()
      case 'discoveryPreview': return this.withVerified(data,false)
      case 'discoveryCommit':
        check(data.confirm===true,'请先核对项目清单，再确认添加。')
        return this.withVerified(data,true)
      default: throw new Error('未知的发现操作。')
    }
  }
}

export function discoveryApi(store,action,data) {
  check(!store.demo && process.env.SUPER_POKEMON_WORKER!=='1','请在本机工作台中发现项目。')
  if (!instances.has(store)) instances.set(store,new Discovery(store))
  return instances.get(store).perform(action,data)
}
export function stopDiscovery(store) {
  return instances.get(store)?.close()
}

export function projectRecommend(store,{spaces,prompt}) {
  check(Array.isArray(spaces) && spaces.length>0 && spaces.length<=limits.candidates && new Set(spaces).size===spaces.length &&
    spaces.every(id=>typeof id==='string' && store.space(id)),'请选择已登记的项目。')
  const {route,scored}=assessRules(store,clean(prompt,6000),null,new Set(spaces))
  const match=({space,reason,score})=>({space,reason,score})
  return {code:route.code,...match(route),matches:scored.filter(r=>r.score>0).map(match)}
}

export function projectUpdate(store,{id,touched,summary,keywords}) {
  check(!store.demo && process.env.SUPER_POKEMON_WORKER!=='1','请在本机工作台修改项目。')
  const s=store.requireSpace(id)
  check(s.kind==='local' && s.touched===touched && typeof summary==='string' && typeof keywords==='string',
    '项目已更新，请重新打开后编辑。')
  return saveSpace(store,{id,summary,keywords},true)
}
