import { randomUUID } from 'node:crypto'
import { check, clean, now } from './common.mjs'
import { protectedSpaceRoots, saveSpace } from './spaces.mjs'
import { assessRules } from './router.mjs'
import { discoverySources, readHistory } from './discovery-sources.mjs'
import { discoverInWorker } from './discovery-worker.mjs'
import { validDirectory, limits, pastedPaths } from './discovery-files.mjs'
import { Candidates } from './discovery-candidates.mjs'

const instances=new WeakMap()
const manual=['choose','drop','paste','hint','scan','retry']
const validList=items=>Array.isArray(items) && items.length>0 && items.length<=limits.manual
const sourceView=({id,instance,path,source,version,location,stamp,reason})=>({id,instance,path,source,version,location,stamp,reason})
const progress=op=>({operation:op.id,active:op.active,canceled:op.signal.aborted,type:op.type,
  phase:op.phase,current:op.current,visited:op.visited,records:op.records,skipped:op.skipped,
  issue:op.issue,truncated:op.truncated,results:op.results})

// Each open window gets fresh, in-memory candidates. No durable grants,
// history keys, scans, or recommendations are included in a board snapshot.
class Discovery {
  candidates=new Candidates()
  pending=new Set()
  constructor(store) { this.store=store }
  close() {
    this.op?.controller.abort()
    this.session=null
    this.op=null
    this.candidates.clear()
    this.sources=[]
    return Promise.allSettled(this.pending)
  }
  open() {
    void this.close()
    this.session=randomUUID()
    this.sources=discoverySources(this.store).map(sourceView)
    return {session:this.session,sources:this.sources,limits,rows:[]}
  }
  status() {
    const op=this.op
    return {...(op?progress(op):{active:false}),size:this.candidates.rows.size,
      ...(!op?.active && {rows:this.candidates.list(this.store)})}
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
    if (source) this.candidates.removeSource(source)
    else this.candidates.clear()
    this.op=null
    return this.status()
  }
  start(data) {
    const {type}=data
    let scan,depth,paths,origins,selections,physical
    if (type==='history') {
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
    const run=selections?this.history(op,selections):this.files(op,{paths,scan,depth},origins,physical)
    op.done=run.catch(()=>{if (!op.signal.aborted) op.issue='inaccessible'}).finally(()=>{
      op.active=false
      this.pending.delete(op.done)
    })
    this.pending.add(op.done)
    return this.status()
  }
  async history(op,selections) {
    for (const source of selections) {
      op.signal.throwIfAborted()
      op.phase='history'
      op.current=source.instance
      const seen=new Set(),origins=new Map()
      const result=await readHistory(this.store,source,op.signal,(rows,skipped)=>{
        op.signal.throwIfAborted()
        op.skipped+=skipped
        for (const {cwd,key,at} of rows) {
          if (seen.has(key)) continue
          seen.add(key)
          op.records++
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
      if (!result.issue) this.candidates.removeSource(source.instance,origins)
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
    if (action==='discoveryClear') return this.reset()
    if (action==='discoveryRemove') {
      check(this.sources.some(s=>s.instance===data.source) || manual.includes(data.source),'请选择一个发现来源。')
      return this.reset(data.source)
    }
    if (action==='discoveryStatus' || action==='discoveryCancel') {
      check(this.op && this.op.id===data.operation,'这次发现已结束。')
      if (action==='discoveryCancel' && this.op.active) this.op.controller.abort()
      return this.status()
    }
    check(!this.op?.active,'请等待发现完成，或先取消。')
    switch (action) {
      case 'discoveryRefresh': {
        const sources=discoverySources(this.store).map(sourceView)
        for (const old of this.sources) {
          if (!sources.some(s=>s.instance===old.instance && s.stamp===old.stamp))
            this.candidates.removeSource(old.instance)
        }
        this.sources=sources
        this.op=null
        return {...this.status(),sources}
      }
      case 'discoveryStart': return this.start(data)
      case 'discoveryIgnore': this.candidates.ignore(data.id);return this.status()
      case 'discoveryPreview': return this.candidates.preview(this.store,data.ids)
      case 'discoveryCommit':
        check(data.confirm===true,'请先核对项目清单，再确认添加。')
        return this.candidates.commit(this.store,data.items)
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
    spaces.every(id=>typeof id==='string' && store.space(id)?.kind==='local'),'请选择已登记的本机项目。')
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
