'use strict'
const Missions=(()=>{
  const names={draft:'草稿',planning:'正在规划',awaiting_review:'待审计划',approved:'已批准',running:'执行中',paused:'已暂停',
    cancelling:'正在取消',cancelled:'已取消',awaiting_acceptance:'待最终验收',completed:'已验收',archived:'已归档',
    waiting_dependencies:'等待依赖',waiting_approval:'待授权执行',awaiting_decision:'待选择',preparing:'准备副本',
    waiting_handoff:'待授权交接',delivering:'核对输入',queued:'排队中',verifying:'收集成果',awaiting_artifact:'待验收成果',
    succeeded:'已完成',skipped:'已跳过',blocked:'已阻塞',unverified:'待核实',failed:'未通过',requested:'待确认',
    received:'已接收',revoked:'已撤销',transferring:'传输中',expired:'已过期'}
  const labels={patch:'累计补丁',summary:'确认摘要',review:'审查意见',evidence:'实测证据',report:'指定测试报告'}
  const tone=k=>['completed','succeeded','received','approved'].includes(k)?'good':
    ['failed','blocked','unverified','revoked'].includes(k)?'bad':
    ['draft','waiting_dependencies','cancelled','archived','skipped'].includes(k)?'':
    ['planning','running','queued','preparing','delivering','verifying'].includes(k)?'sky':'warm'
  const tag=k=>chip(names[k] || k,tone(k))
  const short=v=>String(v || '').slice(0,8)
  const btn=(key,label,cls='ghost',ic='',attrs='')=>action('mission/'+key,label,cls,ic,attrs)
  const close=()=>action('dismiss','关闭')
  const nodeName=n=>n==='demo-lab'?'演示机器':!n || n==='local'?'本机':n
  function usageText(sample) {
    const fields=[['inputTokens','输入'],['outputTokens','输出'],['cacheReadTokens','读缓存'],['cacheWriteTokens','写缓存'],
      ['contextTokens','上下文'],['contextWindow','窗口']]
    const values=fields.filter(([key])=>Number.isSafeInteger(sample?.[key])).map(([key,label])=>label+' '+sample[key])
    return values.length?'最近一次上报（Token）'+values.join(' · '):'用量未知'
  }
  const output=s=>({
    analysis:'只读分析结论',summary:'只读汇总结论',implementation:'有实际变更的完整累计成果，等你验收',
    integration:'集成后的完整累计成果，等你验收',review:'结构化审查意见和待核实问题',
    test:'验证版本、程序退出状态、停止依据和指定报告',approval:'你的决定',artifact:'固定版本的已验收成果',
  })[s.kind]
  const attn=c=>['warm','bad'].includes(tone(c.status))
  const resultTag=c=>c.status==='succeeded' && c.current?.evidence?.expected===1 && c.current.evidence.matched?chip('已复现','warm'):
    c.status==='succeeded' && c.current?.evidence && !c.current.evidence.passed?chip('实测未通过','bad'):
    c.status==='succeeded' && c.current?.review?.verdict==='changes'?chip('建议修改','warm'):tag(c.status)
  const note=(name,v)=>`<div class="mc-fact"><b>${esc(name)}</b><span>${esc(v)}</span></div>`
  let active,focus,loading,version=0,shown,archive=null,observed,redraw=false
  function leave() { active=null;focus=null;shown=null;loading=null;redraw=false;observed=null;version++;archive=null }
  async function listPage(pages) {
    const n=++version
    const items=await rpc('missions',{archive:true,before:pages.at(-1),limit:61})
    if (n!==version || page!=='plans') return
    archive={pages,items:items.slice(0,60),more:items.length>60}
    render()
    $('#main').scrollTop=0
  }
  function row(m,description='',badge='') {
    return `<button class="row mc-row" data-action="mission/open/${m.id}">${round('branch',tone(m.status))}
      <span class="grow"><span class="title ell">${esc(m.title)}</span>${hint(description || m.reason || [m.total?'完成 '+m.done+' / '+m.total+' 步':'未保存版本',
        m.running?m.running+' 步运行中':'',m.waiting?m.waiting+' 步待处理':''].filter(Boolean).join(' · '))}</span>
      ${badge || tag(m.status)}${hint(relative(m.updated))}${icon('next',14)}</button>`
  }
  const pending=()=> (state.missions?.requests || []).map(p=>['mc-goal-'+p.event,
    `<div class="rows mc-approval"><button class="row mc-row" data-action="event/${p.event}">${round('branch','warm')}
     <span class="grow"><span class="title ell">${esc(sourceLabel(p.source))} · 目标提议 #${p.event}</span>
     ${hint('核对内容和范围，决定是否创建或规划')}</span>${chip('待确认','warm')}${icon('next',14)}</button></div>`])
    .concat((state.missions?.pending || []).map(m=>{
    const needs=m.needs || [],first=needs[0]
    const description=m.status==='awaiting_review'?'批准计划后仍需单独启动':
      m.status==='awaiting_acceptance'?'核对报告与风险，验收后保留环境':
      m.reason || (first?[first.step,first.reason,needs.length>1?'另有 '+(needs.length-1)+' 步待处理':''].filter(Boolean).join(' · '):'等待核实')
    const badge=m.status==='running' && first?tag(first.status):tag(m.status)
    return ['mc-'+m.id,`<div class="rows mc-approval">${row(m,description,badge)}</div>`]
  }))
  const grants={plan:'批准计划',execute:'执行步骤',decision:'方案选择',auto_rework:'有限返工',auto_retry:'安全重试',
    rework:'手动返工',read:'读取来源',transfer:'传输成果',input:'作为输入',final:'最终验收'}
  const decisions=list=>list.map(x=>{
    const text=['v'+x.revision,grants[x.kind] || x.kind,x.subject===x.id?'':short(x.subject)].filter(Boolean).join(' · ')
    const time=x.revoked || x.granted
    return ['mc-grant-'+x.grantId,`<div class="rows mc-approval">${row({...x,updated:time},text,x.revoked?chip('已失效'):chip('已确认','good'))}</div>`,time]
  })
  function list() {
    const rows=archive?.items ?? state.missions?.items ?? []
    const canCreate=state.spaces.some(s=>!s.container && (!s.ssh || s.runner))
    const old=state.plans.map(p=>`<button class="row" data-action="plan/${p.id}">${round('branch',planTheme(p)[2])}
      <span class="grow ell">${esc(p.goal)}</span>${hint(p.accepted+' / '+p.total+' 步')}${chip(planTheme(p)[1],planTheme(p)[2])}${icon('next',14)}</button>`)
    return `<section class="mc-list col">
      ${rows.length?`<div class="between"><h2>${archive?'任务历史':'最近的目标'}</h2>${btn('archiveList',archive?'返回当前任务':'包括归档','link','archive')}</div>
        <div class="rows">${rows.map(m=>row(m)).join('')}</div>`:
        `<div class="mc-empty panel">${round('branch','good')}<h2>从一个可验收的目标开始</h2>
          <p>让不同 Agent 独立工作。你可以先审核计划，<br>再决定把哪一份成果交给测试和审查。</p>
          ${canCreate?btn('new',state.demo?'体验批量归档案例':'创建第一个目标','btn','plus'):action('spaceNew','登记来源工作区','btn','plus')}
          ${btn('archiveList',archive?'返回当前任务':'查看历史','link')}</div>`}
      ${archive?`<div class="mc-actions">${archive.pages.length?btn('recent','上一页','ghost','back'):''}
        ${hint('第 '+(archive.pages.length+1)+' 页 · 本页 '+rows.length+' 项')}<span class="grow"></span>
        ${archive.more?btn('more','下一页','ghost','next'):''}</div>`:''}
      <div class="between mc-legacy"><div><h3>智能分工</h3>${hint('单次任务逐项确认，保留原有分工记录。')}</div>
        ${state.spaces.length?action('planNew','拆分目标','ghost','branch'):''}</div>
      ${old.length?`<div class="rows">${old.join('')}</div>`:''}</section>`
  }
  function demoBar(m) {
    if (!m.demoOptions || m.terminal) return ''
    const {offline,fast,firstPass}=m.demoOptions
    const order=m.spec.scope.spaces.some(s=>['backend','console','mobile'].includes(s))
    const canFail=!order && !m.history.some(h=>h.kind==='implementation')
    return `<div class="mc-demo">${chip('隔离演示','sky')}<span class="grow">${offline?'模拟断线 · 仍跟随原执行':order?'订单接口 · 全部为模拟数据':'批量归档 · 全部为模拟数据'}</span>
      ${canFail?btn('demo/firstPass',firstPass?'改为首次失败':'改为一次通过','link'):''}
      ${m.spec.scope.nodes.includes('demo-lab')?btn('demo/offline',offline?'恢复连接':'模拟断线','link'):''}
      ${btn('demo/fast',fast?'恢复常速':'加速演示','link')}</div>`
  }
  function top(m) {
    const actions=[]
    const expired=m.started && Date.now()>=m.started+m.spec.limits.seconds*1000
    const budgetWarning=['paused','approved','awaiting_review'].includes(m.status) && (expired?
      '总时长已到。请核实活动步骤是否已停止，再修订总时长或取消任务。':
      m.spec.limits.tokens || m.spec.limits.costCents?'缺少可靠的用量和费用计量。请修订硬上限后再启动。':'')
    if (['draft','paused','approved','awaiting_review','awaiting_acceptance'].includes(m.status))
      actions.push(btn('editor',m.proposal?'编辑建议':m.plan?'修订计划':'手动编排','ghost','edit'))
    if (['draft','paused'].includes(m.status)) actions.push(btn('plan',m.proposal?'重新生成':'智能生成','btn','branch'))
    if (m.status==='awaiting_review') actions.push(btn('approve','审核计划','btn','shield'))
    if (m.status==='approved' && !budgetWarning) actions.push(btn('start','启动','btn','play'))
    if (m.status==='running') actions.push(btn('pause','暂停','ghost','pause'))
    if (m.status==='paused' && m.plan && !budgetWarning) actions.push(btn('resume','恢复','btn','play'))
    if (['running','paused','approved'].includes(m.status)) actions.push(btn('revoke','撤销授权','link'))
    if (!m.terminal && m.status!=='cancelling') actions.push(btn('cancel','取消任务','link'))
    if (['completed','cancelled'].includes(m.status)) actions.push(btn('archive','归档','ghost','archive'))
    if (m.source?.shared) actions.push(btn('unshare','停止共享进度','link'))
    if (m.history.some(a=>a.environment)) actions.push(btn('resources','环境与成果','ghost','layers'))
    if (m.plan) actions.push(btn('report',m.reportDigest?'交付报告':'阶段报告',m.reportDigest?'btn':'ghost','document'))
    if (m.steps.some(s=>s.status==='succeeded' && s.current?.kind==='summary' && !s.current.stale))
      actions.push(btn('delivery','安排后续开发','ghost','branch'))
    const count=k=>m.steps.filter(s=>k.includes(s.status)).length
    const measured=m.steps.filter(s=>s.current?.usage).length
    const stats=m.steps.length?`<div class="mc-stats">
      <span>已完成 <b>${count(['succeeded'])} / ${m.steps.length}</b></span>
      <span>运行中 <b>${count(['running'])}</b></span><span>待处理 <b>${m.steps.filter(s=>['warm','bad'].includes(tone(s.status))).length}</b></span>
      <span>耗时 <b>${m.started?duration(m.started,m.finished):'未启动'}</b></span>
      <span>返工 <b>${m.reworks} / ${m.spec.limits.reworks}</b></span>${hint(measured?measured+' 步有用量记录 · 总量与费用未知':'用量与费用未知')}</div>`:''
    return `<div class="mc-bar">${btn('back','全部任务','link','back')}${tag(m.status)}${hint((m.revision?'v'+m.revision+' · ':'')+MissionEditor.modeNames[m.spec.mode])}
      <span class="grow"></span>${m.plan?btn('history','版本和记录','link','wait'):''}</div>
      <div class="mc-head"><h2 title="${esc(m.title)}">${esc(m.title)}</h2>${m.title!==m.goal || m.goal.length>40?
        `<details class="mc-goal"><summary>完整目标与验收条件</summary><p>${esc(m.goal)}</p>${note('目标验收',m.spec.acceptance.join(' · '))}</details>`:''}
      <div class="mc-actions">${actions.join('')}</div>${stats}</div>
      ${m.discards.map(x=>notice('v'+x.revision+' · '+esc(x.step)+' 的交接暂存未清除。'+esc(x.reason)+
        btn('discard/'+x.id,'核实并重试清理','link'),'shield')).join('')}
      ${demoBar(m)}${m.source?hint('提议来源 · '+sourceLabel(m.source.source)+' #'+m.source.event+(m.source.shared?' · 仅原工作区可查进度':'')):''}${budgetWarning?notice(esc(budgetWarning),'shield','warm'):m.reason?notice(esc(m.reason),'shield',tone(m.status)):''}`
  }
  function graph(m) {
    const list=m.plan?.workflow.steps || m.proposal?.steps || []
    if (!list.length && m.terminal) return notice('任务在保存工作流前结束，尚无执行步骤。','branch')
    if (!list.length) return notice(m.status==='planning'?'正在等待规划 Agent 返回可审核的步骤。':'选择手动编排或生成建议，然后核实基线与权限。','branch')
    const levels=new Map()
    function level(s) {
      if (!levels.has(s.id)) levels.set(s.id,1+Math.max(0,...s.dependsOn.map(d=>level(list.find(x=>x.id===d)))))
      return levels.get(s.id)
    }
    list.forEach(level)
    const phase=n=>`<section class="mc-phase"><span>${String(n).padStart(2,'0')}</span><div>${list.filter(s=>level(s)===n).map(s=>{
      const c=m.steps.find(c=>c.step===s.id)
      const dest=m.plan?.targets[s.id]?.plan.node || s.demoNode || space(s.workspace)?.runner
      const details=[s.id+' · '+MissionEditor.kinds[s.kind],[s.agent?agentLabel(s.agent):'',
        s.workspace || dest?nodeName(dest):''].filter(Boolean).join(' · ')]
      const caption=s.dependsOn.length>3?s.dependsOn.slice(0,2).join(' + ')+' 等 '+s.dependsOn.length+' 步':s.dependsOn.join(' + ')
      return `<button type="button" class="mc-vertex ${focus===s.id?'chosen':''}" aria-pressed="${focus===s.id}" data-action="mission/step/${esc(s.id)}">
        <span class="between"><strong class="ell">${esc(s.title)}</strong>${c?resultTag(c):''}</span>
        <small class="mc-node">${details.filter(Boolean).map(t=>`<span>${esc(t)}</span>`).join('')}</small>
        ${caption?`<small class="mc-edge" title="${esc(s.dependsOn.join(' + '))}">← ${esc(caption)}</small>`:''}</button>`
    }).join('')}</div></section>`
    return `<div class="mc-graph">${Array.from({length:Math.max(...levels.values())},(_,i)=>phase(i+1)).join('')}</div>`
  }
  function executionMode(m,s) {
    if (!s.agent) return ''
    if (m.simulated) return '隔离演示'
    if (s.kind==='test') return '固定验证程序'
    return s.interactive?'原生交互会话 · 工具请求单独审批':'单次执行 · 无法中途审批'
  }
  function stepCard(m) {
    const steps=(m.plan?.workflow || m.proposal)?.steps || []
    const s=steps.find(s=>s.id===focus)
    if (!s) return ''
    const c=m.steps.find(c=>c.step===s.id),a=c?.current,target=m.plan?.targets[s.id],p=target?.plan
    const run=c?.status==='running',r=a?.review,e=a?.evidence
    const buttons=[]
    if (m.status==='running' && ['blocked','failed'].includes(c?.status) && s.agent && (!a || a.ordinal<m.spec.limits.attempts))
      buttons.push(btn('retry','新建尝试','ghost','retry'))
    if (m.status==='running' && c?.status==='unverified' && !a?.job && m.effects.some(o=>o.attempt===c.attempt && o.status==='unknown'))
      buttons.push(btn('reconcile','核实原操作','btn','search'))
    if (a?.session && state.managedSessions.some(t=>t.id===a.session && t.requestId))
      buttons.push(action('page/approvals','处理原生请求','btn','shield'))
    if (c?.status==='waiting_approval' && m.status==='running') buttons.push(btn('execute','授权本步执行','btn','shield'))
    if (c?.status==='awaiting_decision' && m.status==='running')
      s.choices.forEach((x,i)=>buttons.push(btn('decide/'+i,s.compare?.includes(x)?'选择方案 '+(i+1):esc(x),'small-btn')))
    if (a?.code) buttons.push(btn('result',c.status==='awaiting_artifact'?'看差异与验收':'查看成果',c.status==='awaiting_artifact'?'btn':'ghost','document'))
    if (a?.job) buttons.push(action('job/'+a.job,'任务 #'+a.job,'small-btn','activity'))
    if (a?.session) buttons.push(action('chat/open/'+a.session,'原生会话','small-btn','chat'))
    if (a?.environment && a.node) buttons.push(action('env/open/'+a.environment,'环境','small-btn','layers'))
    const latest=run && state.monitor.running.find(j=>j.id===a.job && j.kind==='job')?.activity?.latest
    const later=steps.filter(x=>x.dependsOn.includes(s.id)).map(x=>x.id)
    const links=(heading,ids)=>ids.length?`<div class="mc-fact"><b>${heading}</b><div class="mc-refs">${ids.map(id=>{
      const title=steps.find(x=>x.id===id).title
      return btn('step/'+id,esc(id),'link','','title="'+esc(title)+'"')
    }).join('')}</div></div>`:''
    const fix=c?.rework
    const choosing=s.compare && c?.status==='awaiting_decision'
    return `<aside class="mc-detail panel" data-step="${esc(s.id)}"><div class="between"><b>${esc(s.id)}</b>${c?resultTag(c):tag('draft')}</div>
      ${steps.length>8?`<select id="mcJump" aria-label="跳转到指定步骤">${options(steps.map((x,i)=>[x.id,
        (i+1)+' / '+steps.length+' · '+x.id+' · '+x.title]),s.id)}</select>`:''}
      <h3>${esc(s.title)}</h3>${hint([MissionEditor.kinds[s.kind],s.agent?agentLabel(s.agent):'',s.workspace?labelOf(s.workspace):''].filter(Boolean).join(' · '))}
      ${c?.reason && !choosing?notice(esc(c.reason),tone(c.status)==='bad'?'error':'shield',tone(c.status)):''}
      ${a && !choosing?`<div class="mc-attempt">第 ${a.ordinal} 次${a.started?' · '+duration(a.started,a.dispatch?.released):''}${c.inherited?' · 沿用 v'+c.inherited:''}
        ${a.continued?' · 原会话续接':''}${a.stale?' · 已过期':''}</div>`:''}
      ${fix?`<div class="mc-fix"><h3>返工建议 · ${esc(fix.step)}</h3>
          <p>${esc(fix.blocked || fix.manual || fix.message)}</p>
          ${hint('修正后重新核实 '+fix.affected.join('、'))}
          ${!fix.blocked && m.status==='running'?btn('rework','查看并确认返工','btn','retry'):''}</div>`:''}
      ${s.choices && !a?note('可选决定',s.choices.join(' / ')):''}
      ${decisionPanel(m,s)}
      ${buttons.length?`<div class="mc-actions">${buttons.join('')}</div>`:''}
      ${latest?hint(latest.title || latest.kind):''}
      ${a?.usage?note('用量',usageText(a.usage)):''}
      ${(a?.handoffs || []).map(h=>`<button class="mc-handoff" data-action="mission/handoff/${h.id}">
        <span>${esc(h.scope.source.step)} → ${esc(labels[h.kind])}</span>${tag(h.status)}${icon('next',13)}</button>`).join('')}
      ${e?`<div class="mc-record">${note(e.simulated?'演示测试':'受控验证',e.program+' · '+(e.matched?e.expected?'已复现':'通过':'未通过'))}
        ${note('退出依据','预期 '+e.expected+' · 实际 '+(e.exitCode ?? '未知')+' · '+e.basis)}${note('输入树',e.tree)}
        <details><summary>测试输出与附件</summary><pre>${esc(e.output || '没有可用的标准输出')}</pre>${e.reports.map(t=>note('附件',t.name)).join('')}</details></div>`:''}
      ${r?`<div class="mc-record">${note('AI 审查',r.summary)}${r.findings.map(f=>note(f.severity==='blocking'?'阻塞':'建议',[f.file,f.location,f.evidence,f.suggestion].join(' · '))).join('')}
        ${r.unresolvedQuestions.map(x=>note('疑问',x)).join('')}</div>`:''}
      ${a?.answer?`<details><summary>Agent 可见结论</summary><p>${esc(a.answer)}</p></details>`:''}
      <p>${esc(s.prompt)}</p>${note('验收',s.acceptance.join(' · '))}
      ${note('输出',output(s))}
      ${links('前置',s.dependsOn)}
      ${s.inputs?.length?note('输入',s.inputs.map(i=>i.from+' · '+labels[i.type]+(i.report?' '+i.report:'')).join('，')):''}
      ${s.when?note('条件',s.when.step+' 选择 '+s.when.choice):''}
      ${s.rework?note('返工',s.rework):''}
      ${links('后续',later)}
      ${s.observe?note('限制','仅收集结果交给你选择，未通过依然保留失败记录'):''}
      ${s.agent?note('运行方式',executionMode(m,s)):''}
      ${p?note('副本',[nodeName(p.node),Env.mode(p.mode),p.template?.id,p.agentMode==='plan'?'只读检查':'允许改动'].filter(Boolean).join(' · '))+
        note('基线',p.source.revision || p.source.snapshot):''}
      ${s.kind==='test'?note('验证条件',s.expect?'退出码 1 · 预期复现问题':'退出码 0 · 预期正常通过'):''}
      ${s.reports?.length?note('报告范围',s.reports.join('、')):''}
      ${target?.command?note('验证程序',JSON.stringify(target.command)):''}
      ${a?.code?note('累计变更',a.code.files+' 个文件 · +'+a.code.added+' / −'+a.code.removed):''}
      ${c?.decision?note('已选择',c.decision):''}</aside>`
  }
  function decisionPanel(m,s) {
    if (s.kind!=='approval') return ''
    const group=m.comparison.groups.find(g=>g.id===s.id)
    if (group) return `<div class="mc-compare">${note('共同基线',group.revision)}
      ${group.options.map(o=>`<section class="mc-record">
        <div class="between"><b>方案 ${s.compare.indexOf(o.id)+1} · ${esc(agentLabel(o.agent))}</b>${o.test?chip(o.test.passed?'通过':'未通过',o.test.passed?'good':'bad'):chip('未验证')}</div>
        ${o.artifact?note('成果',o.artifact)+note('文件',o.files+' 个 · +'+o.added+' / −'+o.removed):''}
        ${o.started?`<small>实现耗时 ${duration(o.started,o.finished)} · ${esc(usageText(o.usage))}</small>`:''}
        <div class="mc-option">
          ${o.answer?`<details><summary>Agent 说明</summary><p>${esc(o.answer)}</p></details>`:''}
          ${btn('step/'+o.id,'核对步骤 '+esc(o.id),'link')}</div></section>`).join('')}
      ${hint('请分别核对需求覆盖、可维护性和风险。选择方案只会记录决定。')}</div>`
    return m.comparison.reviews.filter(g=>g.opinions.some(o=>s.dependsOn.includes(o.step))).map(g=>
      `<div class="mc-record"><strong>${g.disagreement?'同一成果存在审查分歧':'审查意见汇总'}</strong>
        ${g.opinions.map(o=>note(agentLabel(o.agent),(o.verdict==='pass'?'通过 · ':'需修改 · ')+o.summary)).join('')}
        ${g.positions.filter(p=>p.overlap).map(p=>note(p.disagreement?'等级不同':'可能重复',p.file+' · '+p.location)).join('')}</div>`).join('')
  }
  function resources(m) {
    const ids=new Set()
    const rows=m.history.filter(a=>a.environment && !ids.has(a.environment) && ids.add(a.environment)).map(a=>{
      const e=state.environments.find(e=>e.id===a.environment)
      const status=e?(e.retained?'保留':e.mission?'任务使用中':Env.phase(e)):'查看登记'
      return `<div class="row"><div class="grow"><b>${esc(a.step)} · v${a.revision} · 第 ${a.ordinal} 次</b>
        ${hint([short(a.environment),e?Env.mode(e.mode):'',status].filter(Boolean).join(' · '))}</div>
        ${a.artifact?btn('artifact/'+a.id,'查看成果','link'):''}
        ${action('env/open/'+a.environment,'管理环境','small-btn','layers')}</div>`
    })
    sheet('missionResources','环境与成果',notice(m.terminal?'按需保留或逐项预览回收。未验收变更和专用历史需单独处理。':
      '使用中的副本将受保护，已生成的归档可以查看。取消或最终验收后再决定如何回收。','shield')+
      `<div class="rows">${rows.join('')}</div>`,close())
  }
  function reportView(r,resources) {
    const cleaned=resources.filter(e=>e.cleanup==='cleaned' && !e.profileKept).length
    const kept=resources.filter(e=>e.cleanup==='cleaned'?e.profileKept:e.retained).length
    const attempts=r.attempts.filter(a=>a.current)
    const final=attempts.filter(a=>a.code && ['implementation','integration','artifact'].includes(a.kind))
    const tests=attempts.filter(a=>a.evidence)
    const reviews=attempts.filter(a=>a.review)
    return `<div class="mc-final"><h3>${esc(r.title)}</h3>${hint('计划 v'+r.revision+' · '+r.agents.map(agentLabel).join('、')+' · 返工 '+r.reworks+' 次')}
      ${note('验收条件',r.acceptance.join(' · '))}
      ${r.nodes.length?note('节点',r.nodes.map(nodeName).join('、')):''}
      ${r.steps.filter(s=>s.decision).map(s=>note(s.title+' · 已选择',s.decision)).join('')}
      ${r.unfinished.length?note('未完成',r.unfinished.join('、')):''}</div>
      ${final.map(a=>`<div class="mc-record">${note(a.step,a.code.files+' 个文件 · +'+a.code.added+' / −'+a.code.removed)}
        ${note('成果',a.code.id)}${note('结果树',a.code.tree)}
        ${a.code.paths?.length?note('变更',a.code.paths.map(p=>p.name).join('、')):''}${a.code.pathNote?hint(a.code.pathNote):''}</div>`).join('')}
      ${tests.map(a=>`<section class="mc-record"><div class="between"><b>${esc((a.evidence.simulated?'模拟测试':'受控测试')+' · '+agentLabel(a.agent))}</b>
        ${chip(a.evidence.matched?a.evidence.expected?'已复现':'通过':'未通过',a.evidence.passed?'good':a.evidence.matched?'warm':'bad')}</div>
        ${note('退出码',(a.evidence.exitCode ?? '未知')+' · '+a.evidence.basis)}
        ${note('验证版本',a.evidence.tree)}${a.evidence.artifacts?.length?note('验证成果',a.evidence.artifacts.map(x=>x.id).join('、')):''}</section>`).join('')}
      ${reviews.map(a=>note('AI 审查',agentLabel(a.agent)+' · '+(a.review.verdict==='pass'?'通过':'建议修改')+' · '+a.review.summary)).join('')}
      ${r.risks.length?notice(r.risks.map(esc).join('<br>'),'shield','warm'):''}
      ${resources.length?`<details class="mc-record mc-resources"><summary>当前环境登记 · 保留 ${kept} · 已回收 ${cleaned} · 其余 ${resources.length-kept-cleaned}</summary>
        ${hint('打开时的本地记录。Markdown 正文保留报告生成时的快照。')}
        ${resources.map(e=>note(short(e.id),e.invalid?'登记待核实':[labelOf(e.space),nodeName(e.node),agentLabel(e.agent),e.retained && e.cleanup!=='cleaned'?'已保留':Env.phase(e)].join(' · '))).join('')}</details>`:''}
      ${note('下一步',r.actions.join(''))}`
  }
  function draw(m,scroll=true) {
    if(page!=='plans' || active!==m.id) return
    const prev=shown?.steps.find(c=>c.step===focus)
    const selected=m.steps.find(c=>c.step===focus)
    const steps=(m.plan?.workflow || m.proposal)?.steps || []
    const move=!focus || !steps.some(s=>s.id===focus) || (prev && prev.status!==selected?.status &&
      ['succeeded','skipped','cancelled'].includes(selected?.status))
    shown=m
    if (move) focus=m.steps.find(attn)?.step ||
      m.steps.find(c=>c.status==='running')?.step || (m.plan?.workflow || m.proposal)?.steps[0]?.id
    const topY=scroll?$('#main').scrollTop:0
    const current=$('.mc-detail')
    const retained=!!current && current.dataset.step===focus
    const goalOpen=scroll && $('.mc-goal')?.open
    const cardY=retained?current.scrollTop:0
    const open=retained?$$('.mc-detail details[open] summary').map(n=>n.textContent):[]
    $('#page').innerHTML=`<div class="mc-view">${top(m)}
      <div class="mc-caption"><h3>流程与依赖</h3>${hint('同层可并行 · 按实际依赖推进')}</div>
      <div class="mc-layout">${graph(m)}${stepCard(m)}</div></div>`
    if (goalOpen && $('.mc-goal')) $('.mc-goal').open=true
    $('#main').scrollTop=topY
    for (const node of $$('.mc-detail details')) if (open.includes(node.querySelector('summary')?.textContent)) node.open=true
    if ($('.mc-detail')) $('.mc-detail').scrollTop=cardY
    refreshClocks()
  }
  async function read(id,scroll) {
    const n=++version
    loading=n
    observed=state.missions?.latestEvent
    try {
      const data=await rpc('mission',{id})
      if (page==='plans' && active===id && n===version) {draw(data,scroll);return data}
    } finally {
      if (loading===n) {
        loading=null
        if (redraw && page==='plans' && active===id && shown) { redraw=false;render() }
      }
    }
  }
  function render() {
    if (!active) {
      $('#page').innerHTML=list()
      return
    }
    const m=state.missions?.items.find(m=>m.id===active)
    if (shown && !$('.mc-view')) draw(shown,false)
    if (loading) { redraw=true;return }
    if (!shown || (m?m.event!==shown.events[0]?.seq || shown.generation!==m.generation || shown.updated!==m.updated:
      state.missions?.latestEvent!==observed))
      read(active,true).catch(report)
  }
  async function open(id,step) {
    if (modal.open) dismiss()
    const origin=page==='plans' && (!active || active===id)?archive:null
    leave()
    archive=origin
    active=id
    focus=step
    if (page!=='plans') {
      loading=-1
      navigate('plans')
    }
    $('#page').innerHTML=hint('正在读取当前计划…')
    return read(id,false)
  }
  const permission=(k,title,description,on=false)=>`<label class="mc-permit">
    <input type="checkbox" name="mcPermission" value="${esc(k)}" ${on?'checked':''}>
    <span><b>${esc(title)}</b>${hint(description)}</span></label>`
  const selections=()=>$$('input[name="mcPermission"]:checked').map(e=>e.value)
  function approval(m) {
    const {spec,plan:v}=m,l=spec.limits
    const steps=v.workflow.steps.map(s=>{
      const t=v.targets[s.id],p=t?.plan
      const overview=[MissionEditor.kinds[s.kind],s.workspace,agentLabel(s.agent),p?.node,Env.mode(p?.mode),p?.template?.id,
        p?.agentMode==='work'?'允许改动':'分析模式',executionMode(m,s)].filter(Boolean).join(' · ')
      const header=s.agent && spec.mode!=='step'?permission(s.id,s.title,overview,true):`<b>${esc(s.title)}</b>${hint(s.agent?overview:MissionEditor.kinds[s.kind])}`
      return `<section class="mc-scope">${header}<p>${esc(s.prompt)}</p>${note('验收',s.acceptance.join(' · '))}${note('输出',output(s))}
        ${p?note('基线',p.source.revision || p.source.snapshot)+note('目标',[p.source.root,p.instance].filter(Boolean).join(' · ')):''}
        ${p?.template?note('容器',[p.template.image,p.template.network,...p.template.credentials].join(' · '))+note('镜像 ID',p.template.imageId):''}
        ${s.artifact?note('引用成果',s.artifact):''}
        ${s.kind==='test'?note('验证条件',s.expect?'以退出码 1 记录问题复现，不代表测试通过':'成功需退出码 0 与停止依据'):''}
        ${p?.reports?.length?note('指定报告',p.reports.join('、')):''}
        ${t?.command?note('固定程序',JSON.stringify(t.command)):''}
        ${s.observe?note('限制','失败也收录进对比，须由用户确认'):''}
        ${s.rework?note('返工目标',s.rework):''}
        ${s.choices?note('人工选择',s.choices.join(' / ')):''}
        ${s.when?note('条件',s.when.step+' · '+s.when.choice):''}
        ${s.dependsOn.length?note('前置',s.dependsOn.join('、')):''}
        ${s.timeout?note('单步时限',s.timeout+' 秒'):''}
        ${s.inputs?.map(i=>note(labels[i.type],i.from+' · '+(i.report?i.report+' · ':'')+((v.targets[i.from]?.plan.node || 'local')!==p.node?'跨节点，另行授权':'另行授权'))).join('') || ''}</section>`
    }).join('')
    const auto=spec.mode==='auto'?permission('_retry','允许安全重试','仅限可核实未派发的临时故障')+
      permission('_rework','允许指定步骤有限返工','最多 '+l.reworks+' 次。新成果需再次验收并授权交接。'):''
    sheet('missionApprove','审核计划 v'+m.revision,
      `<h3>${esc(m.goal)}</h3>${note('范围',spec.scope.spaces.join('、')+' / '+spec.scope.nodes.join('、'))}
       ${note('目标验收',spec.acceptance.join(' · '))}
       ${note('允许使用',spec.scope.agents.join('、')+' / '+spec.scope.copies.map(Env.mode).join('、'))}
       ${note('执行模式',MissionEditor.modeNames[spec.mode]+' · '+l.steps+' 步以内 · 并发 '+l.parallel+' · 返工上限 '+l.reworks+' 次')}
       ${note('预算','每步最多 '+l.attempts+' 次 · 单步 '+l.timeout+' 秒 · 总时长 '+l.seconds+' 秒')}
       ${l.tokens || l.costCents?notice('当前适配器无法保证所设用量或费用上限，启动前需调整预算。','shield','warm'):''}
       ${spec.context?note('背景与限制',spec.context):''}
       ${notice('批准计划后需单独启动。勾选表示同时授权该步骤执行，未勾选的步骤将等待确认。项目测试可能执行任意项目代码。','shield')}
       ${MissionHistory.differences(m,note)}
       ${steps}${auto}`,close()+btn('confirmPlan','批准计划','btn','check'),{m})
  }
  function handoff(h) {
    const {source:s,target:t}=h.scope
    const route=x=>[x.step,x.agent,x.node,x.workspace,short(x.environment)].filter(Boolean).join(' · ')
    const step=shown?.steps.find(c=>c.attempt===h.downstream)
    const pending=step && ['paused','running'].includes(shown.status) && !step.current?.stale
    const editable=pending && step.status==='waiting_handoff' && h.status==='requested'
    const readFirst=h.kind==='report' && !h.content
    const selectFirst=h.scope.selection==='required'
    const permit=readFirst?notice('读取后会将这份文本报告保存在控制端供你核对。传给目标节点需要另行授权。报告内容由项目程序生成，不能替代实测依据。','shield'):editable?['read','transfer','input'].map((k,i)=>h.grants.includes(k)?hint('已授权 '+['读取','传输','用作输入'][i]):
      permission(k,['读取来源内容','传到指定副本','供下游使用'][i],
        ['只读取此版本与视图。','交付给目标 '+t.node+'，已传输的内容无法收回。','允许步骤 '+t.step+' 在核对接收回执后使用。'][i])).join(''):''
    const title=s.workspace!==t.workspace?'跨项目交接':h.scope.source.instance!==t.instance || s.node!==t.node?'跨节点交接':'成果交接'
    sheet('handoff',title+' · '+labels[h.kind],
      `<div class="mc-route">${note('来源',route(s))}${note('目标',route(t))}${note('传输量',Env.size(h.scope.bytes))}
        ${h.kind==='report'?note('报告',h.scope.report)+note('成果',h.artifact):h.artifact?note('成果',h.artifact)+note('变更',h.scope.files+' 个文件 · +'+h.scope.added+' / −'+h.scope.removed)+
        note('结果树',h.scope.tree):''}${note('SHA-256',h.scope.sha256)}</div>
        ${notice('从 '+esc(labelOf(s.workspace))+' 交给 '+esc(labelOf(t.workspace))+' 的 '+esc(agentLabel(t.agent))+'。用于'+esc(shown?.plan?.workflow.steps[step?.position]?.title || t.step)+'。'+
          (state.demo?'本次仅模拟交接，不产生费用。真实工具可能按用量计费。':'接收工具可能调用模型服务并按用量计费。'),'shield')}
        ${selectFirst?'<details><summary>查看本机候选，仅供摘录</summary><div class="reading">'+esc(h.content)+'</div></details>'+hint('请摘录可交接的依据，去掉账号、路径、无关内容和私有标识。保存选段后再逐项授权。'):''}
        ${h.kind==='summary' && editable?area('仅交接以下文字','mExcerpt',selectFirst?'':h.content,'',2000)+btn('excerpt',selectFirst?'保存本次选段':'更新选段并清除旧授权','link'):
          h.content?`<div class="reading">${esc(h.content)}</div>`:''}
        ${h.receipt?note('已收到',h.receipt.batch)+note('目标快照',h.receipt.snapshot):''}
        <details><summary>核对来源与接收身份</summary>${note('计划版本','v'+h.revision)}${note('上游尝试',s.attempt)}${note('下游尝试',t.attempt)}${note('来源实例',s.instance || '本机用户')}${note('来源副本',s.physical || '无')}
          ${note('目标实例',t.instance)}${note('目标副本',t.physical)}${note('基线',t.revision || t.baseline)}
          ${h.kind==='patch'?note('清单摘要',h.scope.manifest):''}</details>
        ${selectFirst?'':permit}${h.reason?hint(h.reason):''}`,
      (pending && (!step.current.job || step.current.activity?.status==='queued') && ['requested','approved','transferring','received'].includes(h.status) && h.grants.length?btn('revokeInput','撤销交接','danger'):'')+
      close()+(editable && readFirst && shown.status==='running'?btn('readReport','授权读取到本机','btn','shield'):
        editable && !readFirst && !selectFirst?btn('confirmInput','确认勾选项','btn','shield'):''),{h})
  }
  async function act(m,key,extra={}) {
    const data={id:m.id,generation:m.generation,revision:m.revision,action:key,seal:m.plan?.seal,...extra}
    await rpc('missionAction',data)
    if (modal.open) dismiss()
    if (key==='archive') {leave();return render()}
    if (key==='accept') toast('已验收，成果与环境继续保留')
    return read(m.id,true)
  }
  async function handle(cmd) {
    const [,key,arg,more]=cmd.split('/')
    if (key==='open') return open(arg,more)
    if (key==='new') return MissionEditor.create()
    if (key==='proposal') return MissionEditor.create(null,currentSheet.item)
    if (key==='ignore') {
      await rpc('missionDismiss',{event:currentSheet.item.id})
      dismiss()
      return
    }
    if (key==='back' || key==='archiveList') {
      const pages=key==='back'?archive?.pages:archive?null:[]
      leave()
      if (pages) return listPage(pages)
      render()
      $('#main').scrollTop=0
      return
    }
    if (key==='more' && archive?.more) return listPage([...archive.pages,archive.items.at(-1).cursor])
    if (key==='recent' && archive?.pages.length) return listPage(archive.pages.slice(0,-1))
    if (key==='edit') return MissionEditor.handle(arg,more)
    const m=shown
    if (key==='delivery') return Collaboration.continueFrom(m)
    if (key==='discard') {
      const op=m.discards.find(x=>x.id===arg)
      return sheet('missionDiscard','重试清理交接暂存',note('步骤',op.step)+note('副本',op.environment)+
        notice('请先检查节点连接。只清理原操作的暂存分块，保留工作副本和已应用的文件，不会重新派发。','shield'),
        close()+btn('retryDiscard','重试清理','btn'),{m,op})
    }
    if (key==='retryDiscard') {
      const {m,op}=currentSheet
      return act(m,'discard',{effect:op.id,finished:op.finished})
    }
    if (key==='step') {
      focus=arg
      draw(m)
      const vertex=$('.mc-vertex.chosen'),box=vertex?.getBoundingClientRect()
      if (box && (box.top<0 || box.bottom>innerHeight)) vertex.scrollIntoView({block:'center'})
      const detail=$('.mc-detail')
      if (detail?.getBoundingClientRect().bottom>innerHeight) detail.scrollIntoView({block:'nearest'})
      return
    }
    if (key==='demo') {
      await rpc('missionDemo',{id:m.id,control:arg,value:!m.demoOptions[arg]})
      return read(m.id,true)
    }
    if (key==='resources') return resources(m)
    if (key==='artifact') {
      const row=m.history.find(a=>a.id===arg)
      return Env.open(row.environment,row.artifact)
    }
    if (key==='editor') return MissionEditor.edit(m)
    if (key==='plan') {
      const agents=Object.entries(state.agents).filter(([,a])=>!a.custom)
      return sheet('missionPlan','生成协作建议',select('本机规划 Agent','mPlanner',agents.map(([id])=>[id,agentLabel(id)]),state.demo?'claude':agents.find(([,a])=>a.path)?.[0])+
        notice('将发送目标、授权范围、预算和工作区名片。生成后仍需审核。','shield'),close()+btn('generate','生成建议','btn'),{m})
    }
    if (key==='generate') {
      const {m}=currentSheet
      await rpc('missionPlan',{id:m.id,generation:m.generation,planner:val('mPlanner')})
      return open(m.id)
    }
    if (key==='approve') return approval(m)
    if (key==='confirmPlan') {
      const choices=selections()
      return act(currentSheet.m,'approve',{execute:choices.filter(x=>!x.startsWith('_')),
        autoRetry:choices.includes('_retry'),autoRework:choices.includes('_rework')})
    }
    if (key==='handoff') return handoff(await rpc('handoff',{id:arg}))
    if (key==='readReport') {
      const {h}=currentSheet
      const result=await rpc('handoffAction',{id:h.id,generation:h.generation,seal:h.seal,action:'read'})
      if (currentSheet?.h===h) return handoff(result)
      return
    }
    if (['confirmInput','revokeInput','excerpt'].includes(key)) {
      const {h}=currentSheet
      if (key==='confirmInput' && h.kind==='summary' && h.content!==val('mExcerpt')) throw Error('请先更新选段，再确认内容和授权')
      const result=await rpc('handoffAction',{id:h.id,generation:h.generation,seal:h.seal,
        action:key==='excerpt'?'select':key==='revokeInput'?'revoke':'approve',grants:selections(),content:val('mExcerpt')})
      if (key==='excerpt') return handoff(result)
      dismiss()
      return read(m.id,true)
    }
    if (key==='report') {
      const data=await rpc('missionReport',{id:m.id})
      const ok=m.status==='awaiting_acceptance'
      return sheet('missionReport',ok?'最终验收':'交付报告',
        (ok?notice('验收将结束本次任务，保留所有环境与归档。不会合并或推送代码。','shield'):'')+
        reportView(data.report,data.resources)+`<details><summary>完整记录与 Markdown 报告</summary><pre class="mc-markdown">${esc(data.markdown)}</pre></details>`,btn('copyReport','复制 Markdown','ghost push','copy')+
        close()+(ok?btn('accept','最终验收','btn','check'):''),{m,data})
    }
    if (key==='copyReport') {
      await rpc('copy',{text:currentSheet.data.markdown})
      $('#inline-error').textContent='报告已复制'
      $('#inline-error').classList.add('on')
      return
    }
    if (key==='accept') return act(currentSheet.m,'accept',{report:currentSheet.data.digest})
    if (['history','audit','version','attempt','auditInput'].includes(key))
      return MissionHistory.open(m,key,arg,{names,grants,labels,note})
    if (['cancel','revoke'].includes(key)) {
      const stop=key==='cancel'
      return sheet('missionStop',stop?'取消超级任务':'撤销执行授权',
        notice(stop?'请求停止所有活动任务，并取消后续步骤。停止未核实前保留占用。已有成果和环境不会删除。':
          '停止后续派发，已经开始的执行会继续。恢复需要重新批准计划和执行范围。','shield'),
        close()+btn('stop',stop?'确认取消':'确认撤销','danger'),{m,op:key})
    }
    if (key==='stop') return act(currentSheet.m,currentSheet.op)
    const c=m.steps.find(c=>c.step===focus),a=c?.current
    if (key==='rework' || key==='retry' || key==='reconcile') {
      const fix=key==='rework'?c.rework:null
      const header=fix?'确认返工 · '+fix.step:key==='retry'?'重新尝试 · '+c.step:'核实原操作'
      const body=fix?note('失败依据',fix.evaluation)+note('对应成果',fix.artifact)+
        notice(esc(fix.message)+(fix.session?' 将先核实原生会话和原副本。':' 将使用独立新副本，旧补丁需要重新授权。'),'retry')+
        note('重新核实',fix.affected.join('、'))+area('可选的补充要求','mcCorrection','','只发送你写在这里的修正要求和固定诊断，其他记录保留在本机',1200):
        notice(key==='retry'?'保留原尝试和证据，新建尝试并重新确认输入。受影响的下游记录将过期。':
          '使用原操作标识查询，核实后从确认的位置继续。不会新建第二次执行。','shield')
      return sheet('missionRecovery',header,body,close()+btn('recover',fix?'确认返工':key==='retry'?'确认重试':'核实并继续','btn','check'),{m,c,key})
    }
    if (key==='recover') {
      const {m,c,key}=currentSheet
      focus=c.rework && key==='rework'?c.rework.step:c.step
      return act(m,key,{step:c.step,stepGeneration:c.generation,instruction:val('mcCorrection')})
    }
    if (key==='result') return Env.open(a.environment,a.artifact)
    if (key==='decide' || key==='execute')
      return act(m,key,{step:focus,stepGeneration:c.generation,choice:m.plan.workflow.steps[c.position].choices?.[Number(arg)]})
    if (['pause','resume','start','archive','unshare'].includes(key)) return act(m,key)
  }
  return {open,handle,render,pending,decisions,leave}
})()
