import { check } from './common.mjs'
import { localDate } from './progress-time.mjs'
import { reportEntries } from './progress.mjs'
import { during } from './progress-evidence.mjs'

const literal=s=>String(s).replace(/[\\\x60*_{}\[\]()<>#!|~]/g,'\\$&').replace(/[\n\r]/g,' ')
const labels={job:'任务',mission:'超级任务',session:'交互会话',proposal:'目标提议',artifact:'独立成果',observation:'外部活动',note:'项目知识'}
const evidenceTypes=new Set(['developed','accepted','artifact','edit','testPass','testFail','testRan','testUnknown','reviewChanges','reviewPass','toolTest','step'])
function origin(i) {
  if (i.kind==='mission') return '目标 '+i.id.slice(0,8)+' · v'+i.revision
  if (i.kind==='session') return '第 '+i.position+' 轮 · #'+i.job
  if (i.kind==='job') return '任务 #'+i.job+(i.attempts?' · '+i.attempts+' 次尝试':'')
  if (i.kind==='observation') return '本机观察'
  return labels[i.kind]+' '+String(i.id).slice(0,8)
}
function sourceText(i,f) {
  const code=[f.step?'步骤 '+f.step:'',f.ordinal?'尝试 '+f.ordinal:'',f.job?'#'+f.job:'',
    f.artifact?'成果 '+f.artifact.slice(0,8):'',f.seq?'事件 '+f.seq:'',
    ...((f.inputs || []).map(id=>'输入成果 '+id.slice(0,8)))].filter(Boolean)
  return code.length?' · '+literal(code.join(' / ')):''
}

// Sharing builds fresh lines from a small closed vocabulary. Never attempt
// to scrub a finished personal report with a list of known secret patterns.
export function progressReport(db,input={}) {
  check(input.share===undefined || typeof input.share==='boolean','请选择报告用途')
  return db.read(()=>{
    const {range,projects,items}=reportEntries(db,input)
    const share=input.share===true
    // Keep project numbers stable while reviewing a report. Activity in a
    // different project can reorder the catalog between consecutive previews.
    const catalog=new Map(projects.map(p=>[p.id,p]))
    const order=input.spaces?input.spaces.map(id=>catalog.get(id)):projects
    const aliases=new Map(order.map((p,n)=>[p.id,share?'项目 '+(n+1):literal(p.label)+'（'+literal(p.id)+'）']))
    const rows=share?items.filter(i=>!i.partial && i.spaces.length && !i.simulated && i.kind!=='note'):items
    const complete=rows.filter(i=>during(range,i.completedAt))
    const started=rows.filter(i=>i.inFlight || i.state==='running')
    const blocked=rows.filter(i=>['blocked','record','unverified'].includes(i.state))
    const pending=rows.filter(i=>i.needsApproval || i.state==='returned')
    const missing=rows.filter(i=>i.state!=='cancelled' && (i.needsVerify || i.needsReview))
    const uncertain=rows.filter(i=>['activity','insufficient','record'].includes(i.state))
    const lines=['# '+(range.period==='today' || range.period==='yesterday'?'工作日报':
      ['week','lastWeek'].includes(range.period)?'工作周报':'工作进展')+' · '+range.from+(range.to===range.from?'':' 至 '+range.to),'',
      share?'分享预览 · 项目已编号，省略标题、标识、路径、知识、演示与范围外的联合目标。':
        '个人核对版 · 含本机标题与来源，转发前请切换分享预览。','',
      '按本机日期统计。期间完成 '+complete.length+' 项，当前进行中 '+started.length+' 项，受阻或待核实 '+blocked.length+' 项。',
      '完成仅指用户核对本次要求或最终验收。当前状态可能在所选日期之后发生，分类可重叠。未核实发布状态。']
    const seen=new Set(),sources=[]
    const rowNumber=new Map(rows.map((i,n)=>[i,n+1]))
    function banner(i) {
      const project=i.spaces.map(s=>aliases.get(s)).join(' / ') || '尚未指定项目'
      if (share) return project+' · '+labels[i.kind]+' '+rowNumber.get(i)
      if (!seen.has(i.key) && sources.length<150) {
        sources.push({key:i.key,kind:i.kind,id:i.id,job:i.job,session:i.session,position:i.position,
          step:i.step,environment:i.environment,label:origin(i),title:i.title,spaces:i.spaces})
        seen.add(i.key)
      }
      return project+' · '+(i.simulated?'演示 · ':'')+literal(i.title)+'（'+literal(origin(i))+'）'
    }
    function section(heading,list,render) {
      lines.push('','## '+heading,'')
      if (!list.length) lines.push('未找到相应记录。')
      else {
        for (const i of list.slice(0,40)) lines.push('- '+render(i))
        if (list.length>40) lines.push('- 另有 '+(list.length-40)+' 项，可缩小项目或时间范围逐一查看。')
      }
    }
    section('期间已完成',complete,i=>localDate(i.completedAt)+' · '+banner(i)+' · '+(i.kind==='mission'?'最终验收':'核对本次要求'))
    const evidence=rows.flatMap(i=>i.facts?.filter(f=>evidenceTypes.has(f.kind)).map(f=>({i,f})) || []).sort((a,b)=>b.f.at-a.f.at)
    section('期间成果、测试与审查',evidence,({i,f})=>localDate(f.at)+' · '+banner(i)+' · '+f.text+(share?'':sourceText(i,f)))
    const activity=rows.filter(i=>!during(range,i.completedAt) && !['observation','note'].includes(i.kind))
    section('期间其他活动',activity,i=>localDate(i.at)+' · '+banner(i)+' · '+(i.facts.find(f=>
      ['started','created','failure','queued','cancelled','answer','exit','plan','goal','history'].includes(f.kind))?.text || '有活动记录'))
    const current=i=>banner(i)+' · '+i.label+(share?'':' · '+literal(i.reason))
    section('当前进行中',started,current)
    section('当前阻碍和待核实',blocked,current)
    section('当前待确认与待核对',pending,current)
    section('当前验证和审查缺口',missing,i=>banner(i)+' · '+[i.needsVerify?'未见本版受控测试通过':'',i.needsReview?'未见独立审查通过':''].filter(Boolean).join('，'))
    section('下一步建议',rows.filter(i=>i.suggestion && !i.hidden).sort((a,b)=>a.suggestion.rank-b.suggestion.rank),
      i=>banner(i)+' · '+i.suggestion.action+' · '+(share?i.label:literal(i.suggestion.reason)))
    const active=new Set(rows.flatMap(i=>i.spaces))
    section('信息不足',[
      ...projects.filter(p=>!active.has(p.id)).map(p=>aliases.get(p.id)+' · 本期缺少可列出的记录，无法判断进度。'),
      ...uncertain.map(i=>banner(i)+' · '+i.label),
    ],s=>s)
    if (!share) section('本期已确认知识',rows.filter(i=>i.kind==='note'),i=>banner(i)+' · 请复核来源时效')
    lines.push('','当前事项限于这段时间有记录的工作。跨期遗留请在工作概览选择「全部当前待办」。',
      '资料以本机保留的记录为限，缺少记录不代表未开展工作。','')
    return {markdown:lines.join('\n'),share,range,count:rows.length,sources,projectCount:projects.length,
      ...share?{}:{scopeIds:[...aliases.keys()]}}
  })
}
