import { check, clean } from './common.mjs'

const labels={today:'今天',yesterday:'昨天',week:'本周',lastWeek:'上周',seven:'最近 7 天',custom:'自定义'}
export const localDate=t=>{
  const d=new Date(t)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
function dateOf(s) {
  check(typeof s==='string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(s),'请选择起止日期')
  const [y,m,d]=s.split('-').map(Number)
  const t=new Date(y,m-1,d)
  check(localDate(t)===s,'日期无效，请重新选择')
  return t
}
// Local civil days, including the boundary on a DST transition.
export function timeRange({period='seven',from,to}={},now=Date.now()) {
  check(typeof period==='string' && Object.hasOwn(labels,period),'时间范围无效')
  const d=new Date(now)
  const day=(offset,start=d)=>+new Date(start.getFullYear(),start.getMonth(),start.getDate()+offset)
  const monday=-((d.getDay()+6)%7)
  const [start,end]=period==='custom'?[+dateOf(from),day(1,dateOf(to))]:
    ({today:[0,1],yesterday:[-1,0],seven:[-6,1],week:[monday,monday+7],lastWeek:[monday-7,monday]})[period].map(n=>day(n))
  check(end>start,'结束日期不能早于起始日期')
  return {period,label:labels[period],start,end,from:localDate(start),to:localDate(end-1)}
}

const roles=[
  [/移动端|手机端|客户端|\bmobile\b/iu,/移动端|手机端|安卓|苹果手机|\b(mobile|android|ios)\b/iu],
  [/管理台|控制台|运营后台|(?<!服务)后台|\bconsole\b/iu,/后台|管理台|控制台|\b(console|admin|dashboard)\b/iu],
  [/服务端|后端|\bbackend\b/iu,/后端|服务端|订单服务|\b(backend|server)\b/iu],
  [/网页端|前端|\bweb\b/iu,/前端|网页端|\b(web|frontend)\b/iu],
]
function mentioned(text,projects) {
  const selected=new Set(),ambiguous=new Set()
  const names=new Map()
  for (const p of projects) {
    for (const n of [p.label,p.id]) {
      const key=n.normalize('NFKC').toLowerCase().trim()
      if (!key || !(/^[a-z0-9_-]+$/.test(key)?new RegExp('(?<![a-z0-9_-])'+key+'(?![a-z0-9_-])','i').test(text):
        key.length>1 && text.includes(key))) continue
      if (!names.has(key)) names.set(key,new Set())
      names.get(key).add(p.id)
    }
  }
  for (const [key,ids] of names) {
    if ([...names.keys()].some(k=>k!==key && k.includes(key) && !text.replaceAll(k,'').includes(key))) continue
    for (const id of ids) (ids.size===1?selected:ambiguous).add(id)
  }
  let missing=false
  for (const [ask,match] of roles) {
    if (!ask.test(text)) continue
    let candidates=projects.filter(p=>match.test((p.id+' '+p.label).replaceAll(/[_-]/g,' ')))
    if (!candidates.length) candidates=projects.filter(p=>match.test(p.keywords+' '+p.summary))
    if (!candidates.length) missing=true
    else if (candidates.length===1) selected.add(candidates[0].id)
    else if (!candidates.some(p=>selected.has(p.id))) for (const p of candidates) ambiguous.add(p.id)
  }
  return {ids:[...selected],ambiguous:[...ambiguous],missing}
}

// This runs before similarity, memory, semantic routing or an execution preview.
// Return a proposed local filter. Never convert a question into a Job.
export function progressIntent(db,{prompt,space,batch}={}) {
  const text=clean(prompt,6000).normalize('NFKC').toLowerCase()
  if (!text) return null
  const contract=/接口|api\b|契约/.test(text) && /同步|兼容|联调|影响/.test(text) && /检查|核对|需要|是否|哪些|比较|调整/.test(text)
  const plan=/(?:安排|组织|推进|制定|规划|分配)/.test(text) && /开发|实现|修复/.test(text) && /测试|验证/.test(text) && /审查|复核|评审/.test(text)
  const continuing=/(?:继续|接着|恢复).{0,15}(?:昨天|昨日|上周|未完成|没有完成|没做完|没完成|上次).{0,15}(?:工作|任务|事项|待办|草稿|没做完|未完成)/.test(text)
  const report=/周报|日报|工作(?:的)?(?:小结|总结|报告|回顾)|总结.{0,16}(?:工作|进展)|整理.{0,10}(?:工作|进展)/.test(text)
  const next=/优先(?:做|处理|跟进|继续)|(?:今天|现在|接下来|下一步).{0,8}(?:该|可以|先|建议).{0,8}(?:什么|哪些)|下一步建议/.test(text)
  const tests=/测试|验证|用例/.test(text) && /失败|没(?:有)?通过|未通过|没过/.test(text)
  const verify=/待验证|没(?:有)?(?:被)?验证|尚?未验证|需要验证|还要验证|没有测试|未测试|没测/.test(text)
  const review=/审查|评审|复核|review/.test(text) && /待|需|未|没|哪些|什么/.test(text)
  const incomplete=/(?:未|没(?:有)?|尚未)(?:做|完|处理完|结束|解决)|还剩|待办|遗留|还有什么/.test(text)
  const finished=/完成了(?:什么|哪些)|(?:已经|已)完成|做完了什么|交付了什么/.test(text)
  const running=/正在(?:执行|运行|进行|做)|进行中|运行中|在跑/.test(text)
  const pending=/待(?:我|用户|本人)?(?:确认|审批|批准|验收)|等待授权|需要我|等(?:待)?我/.test(text)
  const unverified=/执行状态待核实|失联|尚?未核实(?:的)?(?:任务|执行)|没(?:有)?停止依据/.test(text)
  const blocked=/失败|受阻|卡住|阻塞|出(?:了)?问题/.test(text)
  const progress=/进展|进度|做到哪|工作情况|做了什么|做了哪些|最近.{0,8}(?:活动|动态|变化)|任务状态/.test(text)
  const asks=/看看|查看|查询|列出|帮我看|哪些|什么|多少|有没有|怎么样|如何|在哪|[?？]|(?:昨天|今天|上周|本周|最近|昨日|今日)|^待|^执行状态待核实/.test(text)
  const operations=/(?:请|先|再|然后|帮我|直接|并|顺便|^)\s*(?:帮我)?(?:执行|运行|重跑|跑一下|提交|推送|发布|发送|部署|修改|修复|实现|开发|新增|添加|编写|创建|删除|重试|分析源码|扫描|排查|定位|检查代码|审查代码|生成代码|设计|优化|重构)/.test(text)
  const inspect=/(?:分析|扫描|读取|查看|核对|查阅|检查).{0,6}(?:项目说明|仓库代码|当前实现|源码|源代码|readme|git\s*(?:状态|日志)|目录中的文件)/.test(text)
  if (!contract && !plan && (inspect || operations && !continuing || !report && !continuing && !next &&
     !(progress && (asks || text.length<=28) || asks && (tests || verify || review || incomplete || finished || running || pending || unverified ||
       blocked && /任务|工作流|工作|项目|步骤/.test(text))))) return null
  if (batch!=null) check(Array.isArray(batch) && batch.length && batch.every(x=>typeof x==='string'),'请核对本批项目')
  const projects=db.many('SELECT id,label,keywords,summary FROM spaces ORDER BY touched DESC,id')
    .filter(p=>!batch || batch.includes(p.id))
  if (space) check(projects.some(p=>p.id===space),'请核对选定项目')
  const {ids,ambiguous,missing}=mentioned(text,projects)
  const dates=[...text.matchAll(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/g)]
    .map(([,y,m,d])=>[y,m.padStart(2,'0'),d.padStart(2,'0')].join('-'))
  const period=dates.length?'custom':/上周|上个星期|上星期/.test(text)?'lastWeek':/本周|这周|这个星期|周报/.test(text)?'week':
    /昨天|昨日/.test(text)?'yesterday':/今天|今日|日报/.test(text)?'today':'seven'
  const when=dates.length?{period,from:dates[0],to:dates[1] || dates[0]}:{period}
  const dated=period!=='seven' || /最近|近\s*[7七]\s*天/.test(text)
  const all=/所有项目|全部项目|各个项目|所有工作区/.test(text)
  const recent=/最近(?:使用|活跃|在用)?的?(?:几个|几项)?项目/.test(text)
  const chosen=space?[space]:ids.length?ids:batch || undefined
  const filter=report?'all':continuing?'open':next?'suggestions':tests?'testFailed':unverified?'unverified':verify?'verify':review?'review':
    incomplete && !finished?'open':finished && !incomplete?'completed':running?'running':pending?'confirm':blocked?'blocked':'all'
  const view=(next || !dated && ['open','confirm','running','blocked','unverified','verify','review','suggestions'].includes(filter))?'current':'period'
  const options={...when,view,filter,scope:chosen?'selected':recent?'recent':'all',spaces:chosen}
  const type=contract?'contract':plan?'delivery':report?'report':'query'
  // Don't silently widen an unknown explicit name to all workspaces. Ignore
  // common time and question words when looking for a name before 项目.
  const prefix=text.replace(/(?:请|帮我|我的|看看|查看|查询|列出|今天|今日|昨天|昨日|上周|本周|这周|最近|近七天|有哪些|哪些|多少|几个|各个|当前|有关|所有|全部|我|的|各|个|这|那)/g,' ')
  const namedUnknown=!chosen && !recent && !all && (/(?:只(?:查|看)|指定|项目[「"《]|#[a-z]|[a-z]{2,}\s*项目)/.test(text) ||
    /\p{Script=Han}{2,}\s*项目/u.test(prefix))
  const unspecified=!chosen && !recent && !all && /(?:这|那)(?:几|两|[一二三四五六七八九十\d]+)个项目/.test(text)
  const clarify=missing || ambiguous.length || namedUnknown || unspecified || dates.length>2 || space && (all || ids.some(id=>id!==space))
  return {type,options,clarify:clarify?'项目或时间线索不够明确，请先核对范围。':'',candidates:ambiguous,
    title:contract?'分项目检查接口变更':plan?'安排开发、验证与独立审查':report?'在本机整理工作报告':continuing?'继续未完成的工作':'查看本机工作记录'}
}
