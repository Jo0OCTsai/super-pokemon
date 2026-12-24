import { check, clean } from './common.mjs'
import { trusted } from './environment-ledger.mjs'
import { stamp } from './environment-fs.mjs'
import { projectCatalog, selectProjects, activityGroups } from './progress-activity.mjs'
import { during, extraItems, jobItems, progressLabels, shortTitle } from './progress-evidence.mjs'
import { workflowItems } from './progress-workflows.mjs'
import { timeRange } from './progress-time.mjs'

const cache=new WeakMap()
const attention=new Set(['unverified','blocked','record'])
const workItem=i=>!['note','observation','artifact'].includes(i.kind)
const filters={
  all:()=>true,
  open:(i,c)=>i.open || !c.current && i.kind==='session' && i.lifecycle==='open' && i.state==='returned',
  confirm:i=>i.needsApproval,
  completed:(i,c)=>!!i.completedAt && (c.current || during(c.range,i.completedAt)),
  running:i=>i.state==='running' || i.inFlight,
  verify:i=>i.needsVerify && i.state!=='cancelled',
  review:i=>i.needsReview && i.state!=='cancelled',
  blocked:i=>attention.has(i.state),
  unverified:i=>i.state==='unverified',
  testFailed:(i,c)=>i.testFailed && (c.current || i.facts.some(f=>f.kind==='testFail' && during(c.range,f.at))),
  artifact:i=>i.artifactPending && i.state!=='cancelled',
  suggestions:i=>i.suggestion && !i.hidden,
  hidden:i=>i.hidden,
  returned:i=>i.state==='returned',
  activity:i=>['activity','insufficient','knowledge'].includes(i.state),
}
const suggestionFor=(i,now)=>{
  if (!i.open && !i.priority) return
  const deps=i.dependents?.length?i.dependents:[]
  const why=deps.length?' 下游 '+deps.slice(0,3).join('、')+' 等待这一步。':''
  let rank,action
  if (i.state==='unverified') [rank,action]=[1,'核实原执行']
  else if (i.state==='record') [rank,action]=[2,'核对依据']
  else if (i.expires>now) [rank,action]=[3,'回应会话']
  else if (deps.length && !i.inFlight) [rank,action]=[4,'查看阻塞步骤']
  else if (i.artifactPending) [rank,action]=[5,'核对成果']
  else if (i.needsApproval && !i.draft) [rank,action]=[6,'处理确认']
  else if (i.state==='blocked') [rank,action]=[7,'查看恢复选项']
  else if (i.state==='verify') [rank,action]=[8,'核对变更']
  else if (i.state==='review') [rank,action]=[9,'安排复核']
  else if (i.draft) [rank,action]=[now-i.currentAt>=3*86400000?10:11,'继续草稿']
  else if (i.priority) [rank,action]=[12,'查看工作']
  else return
  const reason=(i.priority?'你已置顶。':'')+(rank===10?'草稿已有三天未更新。':'')+i.reason+why
  return {action,reason,rank:i.priority?0:rank}
}
function annotate(i,ctx,choice) {
  i.at=ctx.current?i.currentAt:i.at
  i.facts.sort((a,b)=>b.at-a.at)
  i.priority=!!choice?.priority && !['cancelled','completed','archived'].includes(i.state)
  i.suggestion=suggestionFor(i,ctx.now)
  // A stable condition, not a clock tick, identifies a suggestion. Changes
  // in the actual step, attempt, approval or outcome invalidate an old choice.
  i.condition=stamp([i.key,i.job,i.position,i.revision,i.step,i.stepStatus,i.status,i.state,i.expires,
    i.artifactPending,i.testFailed,i.needsVerify,i.needsReview,i.dependents,i.currentAt])
  i.hidden=!!(i.suggestion && choice?.dismissed===i.condition && (!choice.until || choice.until>ctx.now))
  if (i.hidden) i.until=choice.until
}
function projection(db,input) {
  const view=input.view || 'period',scope=input.scope ?? (input.spaces===undefined?'all':'selected')
  check(['current','period'].includes(view),'请选择时间视图')
  check(scope==='selected' || input.spaces===undefined,'请核对项目范围与选择')
  const now=Date.now(),current=view==='current'
  const range=timeRange(current?{}:input,now)
  const key=JSON.stringify([view,range.start,range.end,scope,scope==='selected'?input.spaces:null])
  const revision=db.version()
  let pages=cache.get(db)
  if (!pages || pages.version!==revision) {
    pages={version:revision,entries:new Map()}
    cache.set(db,pages)
  }
  const cached=pages.entries.get(key)
  if (cached && cached.until>now) return cached
  const catalog=pages.catalog ||= projectCatalog(db)
  const {projects,ids}=selectProjects(catalog,{scope,spaces:input.spaces})
  const ctx={view,scope,ids,projects,range,now,current,version:revision,until:now+30000,items:[]}
  const choices=new Map(db.many('SELECT * FROM progress_choices').map(r=>[r.item,r]))
  const {groups,missions}=activityGroups(db,ctx,({id,space,agent,dispatched,title,atTime,simulated})=>{
    const key='job:'+id
    if (choices.has(key)) return false
    ctx.items.push({key,kind:'job',id,job:id,at:atTime,spaces:space?[space]:[],title:shortTitle(title),
      simulated:!!(db.demo || simulated),tools:dispatched && agent?[agent]:[],deferred:true,state:'returned',label:progressLabels.returned})
    return true
  })
  const light=ctx.items.length
  const items=[...jobItems(db,ctx,groups),...workflowItems(db,ctx,missions),...extraItems(db,ctx)]
  for (const i of items) {
    annotate(i,ctx,choices.get(i.key))
    if (current && !(i.open || i.priority || filters.verify(i) || filters.review(i) || filters.artifact(i))) continue
    if (i.expires) ctx.until=Math.min(ctx.until,i.expires)
    if (i.until) ctx.until=Math.min(ctx.until,i.until)
    ctx.items.push(i)
  }
  if (ctx.items.length-light<=5000 && ctx.items.length<=150000) {
    if (ctx.items.length>5000) for (const [k,v] of pages.entries) if (v.items.length>5000) pages.entries.delete(k)
    pages.entries.set(key,ctx)
    while (pages.entries.size>3) pages.entries.delete(pages.entries.keys().next().value)
  }
  return ctx
}

function totals(items,ctx) {
  const counts={work:0}
  const keys=Object.keys(filters)
  for (const key of keys) counts[key]=0
  for (const i of items) {
    if (workItem(i)) counts.work++
    if (i.deferred) {counts.all++;counts.returned++;continue}
    for (const key of keys) if (filters[key](i,ctx)) counts[key]++
  }
  return counts
}
function projectsFor(ctx,items,offset,limit) {
  const rows=ctx.projects.slice(offset,offset+limit)
  if (!rows.length) return []
  const grouped=new Map(rows.map(p=>[p.id,[]]))
  for (const i of items) for (const id of i.spaces) grouped.get(id)?.push(i)
  return rows.map(p=>{
    const entries=grouped.get(p.id)
    const recent=entries.reduce((a,b)=>a && a.at>b.at?a:b,null)
    const tools=new Set()
    for (const item of entries) for (const t of item.tools) {
      if (item.spaces.length===1) tools.add(t)
    }
    return {...p,counts:totals(entries,ctx),tools:[...tools].slice(0,8),
      latest:recent && {key:recent.key,title:recent.title,at:recent.at,label:recent.label},
      explanation:!recent?(ctx.current?'没有找到当前待处理记录。':p.last?
        '这段时间缺少可核对的活动。可以调整日期，或单次检查本机 Git。':
        '暂无足够信息。仅有登记资料，未保留发现时的历史授权。可单次核对 Git 或发起分析。'):
        !entries.some(workItem)?'只有资料或活动线索，无法判断任务完成度。':''}
  })
}
const orders={
  recent:(a,b)=>b.at-a.at,
  oldest:(a,b)=>a.at-b.at,
  project:(a,b)=>(a.spaces[0] || '').localeCompare(b.spaces[0] || '') || b.at-a.at,
  priority:(a,b)=>(!a.hidden && a.suggestion?.rank!=null?a.suggestion.rank:99)-
    (!b.hidden && b.suggestion?.rank!=null?b.suggestion.rank:99) || b.at-a.at,
}
const order=sort=>(a,b)=>orders[sort](a,b) || (a.key<b.key?-1:a.key>b.key?1:0)
const secondary=new Set(['executionArchive','timeline','goal','plan','history','stepActive'])
function compact(i,ctx,limit=36) {
  const facts=i.facts.filter(f=>ctx.current || during(ctx.range,f.at))
  // On a long workflow, keep receipts and outcomes ahead of bookkeeping.
  // The report has its own per-section limit independent of the detail sheet.
  if (i.kind==='mission' && limit!==Infinity) facts.sort((a,b)=>Number(secondary.has(a.kind))-Number(secondary.has(b.kind)))
  const sources=facts.slice(0,limit)
  if (!sources.length) sources.push({kind:'activity',at:i.at,text:'本期记录有更新，请核对原始时间线。',job:i.job,session:i.session,position:i.position})
  return {...i,facts:sources,moreFacts:Math.max(0,facts.length-sources.length)}
}
function hydrate(db,ctx,rows) {
  const pending=new Map()
  for (const {key,id,at,deferred} of rows) {
    if (deferred) pending.set(key,{key,kind:'job',id,job:id,at,history:[]})
  }
  if (!pending.size) return rows
  for (const item of jobItems(db,ctx,pending)) {
    annotate(item,ctx)
    pending.set(item.key,item)
  }
  return rows.map(i=>pending.get(i.key) || i)
}
function number(n,min,max) {
  return check(Number.isSafeInteger(n) && n>=min && n<=max,'分页范围无效') && n
}
export function progressQuery(db,input={}) {
  trusted()
  return db.read(()=>{
    const filter=input.filter || 'all',sort=input.sort || (filter==='suggestions'?'priority':'recent')
    check(Object.hasOwn(filters,filter) && Object.hasOwn(orders,sort),'筛选或排序无效')
    const ctx=projection(db,input)
    const q=clean(input.search,100).toLowerCase()
    const items=q?ctx.items.filter(i=>[i.title,i.key,i.job?'#'+i.job:'',...i.spaces].some(t=>t.toLowerCase().includes(q))):ctx.items
    const reuse=!q && ctx.ordered?.sort===sort && ctx.ordered.filter===filter
    const rows=reuse?ctx.ordered.rows:items.filter(i=>filters[filter](i,ctx)).sort(order(sort))
    if (!q && !reuse) ctx.ordered={filter,sort,rows}
    const limit=number(input.limit ?? 18,1,60)
    const offset=number(input.projectOffset ?? 0,0,1000000)
    const projectLimit=number(input.projectLimit ?? 6,0,50)
    const key=stamp([ctx.view,ctx.scope,ctx.ids,ctx.range.start,ctx.range.end,filter,sort,q])
    const cursor=input.cursor
    const start=cursor && cursor.key===key?rows.findIndex(i=>i.key===cursor.after)+1:0
    const page=hydrate(db,ctx,rows.slice(start,start+limit))
    const next=start+page.length<rows.length?{key,after:page.at(-1).key}:null
    const counts=q?totals(items,ctx):(ctx.counts ||= totals(items,ctx))
    return {view:ctx.view,range:ctx.current?null:ctx.range,scope:ctx.scope,counts:{...counts},filter,sort,
      projects:projectsFor(ctx,items,offset,projectLimit),projectCount:ctx.projects.length,projectOffset:offset,
      total:rows.length,items:page.map(i=>compact(i,ctx)),next,offset:start,reset:!!cursor && !start,version:ctx.version}
  })
}
export function progressHome(db) {
  trusted()
  return db.read(()=>{
    const open=progressQuery(db,{view:'current',filter:'suggestions',limit:3,projectLimit:0})
    const recent=progressQuery(db,{period:'seven',limit:3,projectLimit:0})
    const pick=({key,kind,id,spaces,title,job,label,state,at,suggestion,step,priority,session,position,simulated})=>
      ({key,kind,id,spaces,title,job,label,state,at,suggestion,step,priority,session,position,simulated})
    return {counts:open.counts,attention:open.items.map(pick),recent:recent.items.map(pick),completed:recent.counts.completed}
  })
}
export function progressChoice(db,{options={},key,condition,decision}={}) {
  trusted()
  return db.tx(()=>{
    // A scheduling preference only applies to a live condition. Recheck the
    // current work set under the write lock, never a multi-year read.
    const item=projection(db,{...options,view:'current'}).items.find(i=>i.key===key)
    check(item && item.condition===condition && (item.open || item.priority),'事项已变化，请刷新后重新核对')
    check(['pin','unpin','dismiss','later','never','restore'].includes(decision),'选择无效')
    const pin=decision==='pin' || item.priority && decision!=='unpin'
    const hide=['dismiss','later','never'].includes(decision)
    check(!hide || item.suggestion,'没有待处理建议')
    const now=Date.now()
    const until=decision==='dismiss'?now+3600000:decision==='later'?now+86400000:null
    db.run(`INSERT INTO progress_choices(item,priority,dismissed,until,updated) VALUES(?,?,?,?,?)
      ON CONFLICT(item) DO UPDATE SET priority=excluded.priority,dismissed=excluded.dismissed,until=excluded.until,updated=excluded.updated`,
      key,Number(pin),hide?condition:null,until,now)
    return {key,priority:!!pin,until,hidden:hide}
  })
}

// Internal only, used by the local Markdown renderer in the same read snapshot.
export function reportEntries(db,input) {
  trusted()
  const ctx=projection(db,{...input,view:'period'})
  // Report sections have a fixed display limit. Plain returns can't provide
  // change, acceptance or test facts, so only expand potentially visible lines.
  const rows=ctx.items.slice().sort(order('recent'))
  const visible=rows.filter(i=>i.deferred && (!input.share || !i.simulated && i.spaces.length)).slice(0,40)
  const expanded=new Map(hydrate(db,ctx,visible).map(i=>[i.key,i]))
  return {range:ctx.range,projects:ctx.projects,items:rows.map(i=>i.deferred && !expanded.has(i.key)?i:compact(expanded.get(i.key) || i,ctx,Infinity))}
}
