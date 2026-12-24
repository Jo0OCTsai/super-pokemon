'use strict'

// The native bridge publishes state changes. Elapsed clocks need no IPC.
let clockTimer
function elapsed(ms) {
  const seconds=Math.floor(Math.max(ms,0)/1000)
  const pad=n=>String(n).padStart(2,'0')
  return (seconds>=3600?pad(Math.floor(seconds/3600))+':':'')+pad(Math.floor(seconds/60)%60)+':'+pad(seconds%60)
}
function duration(from,to) {
  if(!from) return '未记录'
  if(to) return to-from<1000?'不足 1 秒':elapsed(to-from)
  return `<time data-since="${from}">${elapsed(Date.now()-from)}</time>`
}
function refreshClocks() {
  clearTimeout(clockTimer)
  const clocks=$$('#page [data-since], dialog[open] [data-since]')
  if(!clocks.length) return
  const time=Date.now()
  for(const el of clocks) el.textContent=elapsed(time-Number(el.dataset.since))
  if(!document.hidden) clockTimer=setTimeout(refreshClocks,1000)
}
document.addEventListener('visibilitychange',refreshClocks)

// Heartbeats and cursor advances must not scroll or replace an open sheet.
function stableMonitorRow({activity,runner,...row}) {
  if (!runner) return row
  const {confirmed,high,cursor,acked,...stable}=runner
  return {...row,runner:stable}
}
function runnerLink(r) {
  return ({waiting:'等待调度',pending:'正在连接',online:'已连接',lost:'连接中断',unknown:'等待核实',
    closed:'已收到停止证据',verified:'本机已核实'})[r.link]||'未确认'
}
function runnerPhase(r) {
  return ({pending:'等待登记回执',registered:'已登记',starting:'启动检查中',running:'正在执行',
    stopped:'目标已停止',unknown:'进程组状态未知',stale:'监督进程无响应',verified:'节点侧已核实'})[r.phase]||'等待检查'
}
function updateRunnerTimes() {
  for (const {runner:r,id} of [...state.monitor.running,...state.monitor.unverified,...state.monitor.recent]) {
    if (!r?.phase) continue
    for(const el of $$('[data-runner-time="'+id+'"]')) el.textContent=traceTime(r.confirmed)
    const pos=$('[data-runner-cursor="'+id+'"]')
    if(pos) pos.textContent=cursorText(r)
  }
}
const cursorText = r => '本机已保存 '+r.cursor+' / '+r.high+' · 节点已确认 '+r.acked+(r.gaps?' · 窗口外缺少 '+r.gaps+' 条':'')
function runnerPanel(item) {
  const r=item.runner
  if(!r) return ''
  const proof=r.proof
  const stopped=proof?.kind==='not_started'?'目标未启动':proof?
    (proof.containerId?'容器内':'')+'进程组已停止 · '+(proof.signal||'退出码 '+proof.exitCode):''
  const open=$('#runnerTrace')?.open && currentSheet?.id===item.id
  const row=(name,value)=>`<span>${name}</span><div>${esc(value)}</div>`
  const last=r.check?.report
  const facts=r.phase && r.capabilities?`
      ${row('节点能力',runnerCapabilities(r))}${row('Agent',agentLabel(item.agent)+' '+r.version+' · '+modes[r.mode]+' · UID '+r.uid)}
      ${row('并发名额','上次检查时占用 '+r.used+' / '+r.limit)}
      ${row('执行状态',runnerPhase(r))}<span>远端序号</span><div data-runner-cursor="${item.id}">${cursorText(r)}</div>
      ${item.stop||r.cancelAck?row('取消回执',r.cancelAck?'节点已接收 · '+traceTime(r.cancelAck):proof?'未收到，已按实际终态结算':'尚未收到'):''}
      ${proof?row('停止证据',stopped+' · '+traceTime(proof.at)):''}`:
    row('指定 Agent',agentLabel(item.agent)+' '+(r.version||item.destination?.agentVersion||''))+row('上次能力',last?runnerCapabilities(last):'尚未确认')+
    (last?row('节点名额','上次检查时占用 '+last.used+' / '+last.limit):'')
  return `<details id="runnerTrace" ${open?'open':''}>
    <summary>Runner · ${esc(r.node)} · ${runnerLink(r)}<small>最后确认 <span data-runner-time="${item.id}">${traceTime(r.confirmed)}</span></small></summary>
    <div class="trace-grid selectable">
      ${row('实例',r.instance)}${row('执行 ID',r.runId||'未记录')}${facts}
      ${r.reason?row(r.link==='closed'?'确认提示':'核实原因',r.reason):''}
    </div></details>`
}
function loadChanged(before,kind,id) {
  const live=s=>{
    const row=s && [...s.monitor.running,...s.monitor.queued,...s.monitor.unverified,
      ...s.monitor.recent.filter(r=>r.runner)].find(r=>r.kind===kind && r.id===id)
    return row && stableMonitorRow(row)
  }
  return JSON.stringify(live(before))!==JSON.stringify(live(state))
}
function executionTheme(r) {
  if(r.waiting && r.status==='running' && !r.stop) return ['shield','warm','等待回应']
  if(r.status==='unverified'||r.status==='cancelled') return jobTheme(r)
  if(r.issue==='timeout') return ['wait','bad','超时']
  if(r.issue==='interrupted') return ['error','bad','已中断']
  if(r.status==='ready') return ['branch','sky','分工就绪']
  if(r.status==='succeeded') return ['done','good','已完成']
  return jobTheme(r)
}
function monitorRow(r) {
  const [ic,tone,label]=executionTheme(r)
  const plan=r.kind==='plan', s=space(r.space)
  const ref=(plan?'分工':r.sessionId?'会话':'任务')+' #'+r.id
  const queued=r.status==='queued', active=r.status==='running', held=r.status==='unverified'
  const target=r.destination || (held?null:s)
  const place=plan?'本机规划':labelOf(r.space)+' · '+(held && !target?'原执行环境未记录':
    target && (queued||active||held)?environment(target):kindLabel(s?.kind)||'未知环境')
  const destination=place+' · '+agentLabel(r.agent)
  const why=r.reasons?.map(x=>x.text).join(' · ')
  const time=queued?duration(r.queued):active?duration(r.started):held?duration(r.disconnected):r.started?duration(r.started,r.finished):'—'
  const detail=queued?'已等待':held?'待核实时长':active?(r.timeoutSeconds?'上限 '+elapsed(r.timeoutSeconds*1000):'已运行'):formatTime(r.finished)
  const extra=held?(r.runner?.reason || connectionText(r.connection))+' · '+(target?.resource?'保护共享资源 '+target.resource:'保护工作目录'):
    r.verified?'已核实停止 · '+formatTime(r.verified)+' 解除占用':
    why || (r.status==='failed' || r.status==='interrupted' ? r.error : '')
  return `<button type="button" class="row run-row" data-action="${r.sessionId && (queued||active||held)?'chat/open/'+r.sessionId:r.kind+'/'+r.id}">
    ${round(ic,queued?'warm':tone)}
    <span class="grow"><span class="title ell" title="${esc(r.title)}">${esc(r.title)}</span>
      <span class="meta ell" title="${esc(destination)}">${ref}　·　${esc(destination)}</span>
      ${r.environment?`<span class="meta ell runner-line">独立环境 · ${esc(Env.short(r.environment))} · ${esc(Env.phase(state.environments.find(e=>e.id===r.environment)))}</span>`:''}
      ${r.runner?.runId?`<span class="meta ell runner-line">Runner · ${esc(r.runner.node)} · ${runnerLink(r.runner)} · 最后确认 <span data-runner-time="${r.id}">${traceTime(r.runner.confirmed)}</span></span>`:''}
      ${active&&!plan?`<span id="current-${r.id}" class="run-live" data-seq="${r.activity?.seq}">${liveActivity(r)}</span>`:''}
      ${extra?`<span class="run-reason ${queued||held?'caution':r.verified?'':'error-text'}">${esc(extra)}</span>`:''}</span>
    ${chip(label,'status '+(queued?'warm':tone))}
    <span class="run-time"><b>${time}</b>${hint(detail)}</span>${icon('next',14)}</button>`
}
function monitorPage() {
  const {running,queued,unverified,recent,limit,paused,blocked,online}=state.monitor
  const plans=running.filter(r=>r.kind==='plan').length
  const jobs=running.length-plans
  const slots=Array.from({length:Math.max(limit,running.length)},(_,i)=>
    `<i class="${running[i]?.kind||'free'}"></i>`).join('')
  const status=!online?'后台离线':blocked?'配置异常':paused?'已暂停分发':'后台值守中'
  const control=blocked?action('showConfig','显示配置文件','ghost','local'):
    action('paused',paused?'恢复分发':'暂停分发','ghost',paused?'play':'pause')
  const summary=`<section class="panel load-panel">
    <div class="load-slots"><span>并发占用</span>
      <div class="group"><strong>${running.length} <span>/ ${limit}</span></strong><span class="slot-meter" aria-hidden="true">${slots}</span></div>
    </div>
    <div class="load-counts">
      ${[['任务运行中',jobs],['规划中',plans],['排队中',queued.length]].map(([key,n])=>`<div><span>${key}</span><strong>${n}</strong></div>`).join('')}
    </div>
    <div class="load-controls">${control}<small><i class="dot ${!online||blocked?'error':paused?'warm':''}"></i>${status}</small></div>
  </section>`
  const warning=blocked?notice(esc(state.services.config?.state||'请检查配置文件，修复后后台会重新读取。'),'error','warm'):
    paused?notice('已暂停新任务和规划的分发，正在执行的工作会继续。','pause','warm'):''
  const list=(name,key,items)=>items.length?`<section class="col runs" id="${key}"><h2>${name}<small>${items.length}</small></h2>
    <div class="rows">${items.map(monitorRow).join('')}</div></section>`:''
  const protectedJobs=unverified.length?`<section class="col runs" id="unverified">
    <div class="between wrap"><h2>待核实<small>${unverified.length}</small></h2>${hint('仅保留资源占用，不占并发名额')}</div>
    <div class="rows">${unverified.map(monitorRow).join('')}</div>
    ${hint('目标可能仍在写入。打开任务核对执行现场，确认停止后再解除占用。')}</section>`:''
  const idle=running.length||queued.length||unverified.length?'':`<section class="panel between monitor-idle">
      <div class="group">${round('activity','good')}<div class="grow"><h3>当前没有执行或排队的工作</h3>
      ${hint(state.counts.proposed?state.counts.proposed+' 个任务待确认，确认后才会排队。':'普通任务和智能分工共享并发名额。')}</div></div>
      ${state.counts.proposed?action('page/home','查看任务','ghost','home'):state.spaces.length?action('newJob','新建任务','ghost','plus'):action('spaceNew','添加工作区','ghost','local')}
    </section>`
  const failed=r=>['failed','interrupted'].includes(r.status)
  const history=recent.filter(r=>(category!=='issues'||failed(r)) &&
    matches(r.title,(r.kind==='plan'?'分工 #':'任务 #')+r.id,r.space,labelOf(r.space),r.agent,agentLabel(r.agent),r.error))
  const results=history.map(monitorRow).join('')||
    `<p class="no-runs">${!recent.length?'执行结束后，耗时和结果会显示在这里。':search?'没有匹配的执行记录。':'最近的执行中没有异常。'}</p>`
  const recentList=`<section class="col runs" id="runHistory"><div class="between wrap"><h2>最近执行</h2>
    <div class="group"><div class="tabbar">${filterTab('filter','all','全部',0,category)}
      ${filterTab('filter','issues','异常',recent.filter(failed).length,category)}</div>${query('搜索执行记录',search)}</div></div>
    <div class="rows">${results}</div>${recent.length===50?hint('显示最近结束的 50 条记录。'):''}</section>`
  const tracked=(state.environments || []).filter(e=>!e.busy && (e.pending ||
    !['ready','stopped','awaiting_review','cleaned'].includes(e.phase)))
  const stages=tracked.length?`<section class="col runs"><div class="between"><h2>环境与成果<small>${tracked.length}</small></h2>
    ${action('page/environments','所有环境','link','layers')}</div>
    <div class="col env-stages">${tracked.slice(0,4).map(e=>Env.link(e.id)).join('')}</div></section>`:''
  return summary+warning+(state.sessions.length?hint('另有 '+state.sessions.length+' 个 dsh 会话，不占用并发名额。'):'')+
    protectedJobs+list('正在执行','running',running)+list('等待分发','queued',queued)+stages+idle+recentList
}

function routeTarget(choice) {
  const target=choice.space?labelOf(choice.space)+' (#'+choice.space+')':'未指定工作区'
  return target+(choice.agent?' · '+agentLabel(choice.agent):'')
}
function ruleText(r) {
  if(!r) return ''
  if(r.kind==='semantic') {
    const rules=r.rules.code==='tie'?'规则并列':'规则分不足'
    const confidence=r.confidence==null?'':' · 模型自评 '+r.confidence
    return r.reason+'\n路由 Agent '+agentLabel(r.router)+confidence+' · '+rules+'（最高 '+r.rules.score+' 分，领先 '+r.rules.margin+' 分）'
  }
  if(r.score==null) return r.reason
  return r.reason+' · '+(r.space?'匹配分 ':'最高分 ')+r.score+(r.space && r.margin!=null?' · 领先 '+r.margin+' 分':'')
}
function routeChanged(route) {
  const different=(a,b)=>a.space!==b.space || !!a.agent && a.agent!==b.agent
  if(route.followup) return different(route.followup,route.selected)
  return different(route.recommendation,route.initial) || different(route.initial,route.selected)
}
function harnessTrace(j) {
  const {recommendation:r,task:{decision:d},selected,followup,promptEdited,reviews}=j.route
  const {original,policy}=d
  const label=key=>key?HarnessUI.label(key):'未决定'
  const row=(name,text)=>`<span>${name}</span><div>${esc(text)}</div>`
  const strategy=p=>({smart:'智能选择',fixed:'固定使用',prefer:'优先使用'}[p.mode] || '原设置')+
    (p.preferred?' · '+label(p.preferred):'')
  const auth=j.authorization
  const why=followup || r
  const project=why.space && why.space!==selected.space?'原建议 '+labelOf(why.space)+'，已手选 '+labelOf(selected.space):
    why.kind==='transfer'?'沿用原任务的项目':ruleText(why)
  const history=d.history?' · 参考认可记录 #'+d.history:''
  const fees=auth?.provider==='loopback'?'本机服务，上游费用未知':auth?.provider==='openai'?
    (auth.method==='apiKey'?'OpenAI API 按量计费':'ChatGPT 套餐额度'):'原工具配置，费用未知'
  return `<div class="trace-grid selectable">
    ${row('实际项目',labelOf(selected.space))}
    ${row('项目依据',project)}
    ${row('最初推荐',label(original.recommended)+' · '+original.summary)}
    ${original.policy.revision!==policy.revision?row('原项目策略',strategy(original.policy)):''}
    ${row('项目策略',strategy(policy)+(policy.history?'':' · 工具历史影响已关闭'))}
    ${row('可用范围',(policy.allowed?policy.allowed.map(label).join('、') || '未允许任何工具':'未限定名单')+
      (policy.excluded.length?' · 排除 '+policy.excluded.map(label).join('、'):''))}
    ${d.preference?row('全局偏好',label(d.preference)):''}
    ${row('确认时推荐',label(d.recommended)+' · '+d.basis+history)}
    ${d.changes.map(({from,to,reason})=>row('选择变化',label(from)+' → '+label(to)+' · '+reason)).join('')}
    ${row(d.mode==='manual'?'用户指定':'本次选择',label(d.selected)+' · '+d.summary)}
    ${auth?row(j.dispatch?.dispatched?'派发实例':'批准目标',label(auth.instance || j.agent+':command')+
      (auth.version?' · '+auth.version:'')+(auth.model?' · '+auth.model:'')+' · '+fees):''}
    ${auth?row('批准范围',(auth.mode==='work'?'可修改项目文件':'分析模式')+
      (auth.transfer?' · 仅附所选交接材料':auth.personal?' · 允许个人上下文':' · 关闭个人上下文')+
      (auth.commands?' · 要求支持命令':'')+ ' · 未授权自动改派'):''}
    ${(j.route.withdrawn || []).map(w=>row('已失效的批准',formatTime(w.withdrawn)+' · '+labelOf(w.space)+' · '+
      strategy(w.policy)+' · '+label(w.selected)+(w.authorization.version?' '+w.authorization.version:'')+
      (w.authorization.mode==='work'?' · 可修改文件':' · 分析模式')+' · '+w.reason)).join('')}
    ${reviews?row('退回核对',reviews+' 次，每次均须重新确认'):''}
    ${promptEdited?row('任务内容','已编辑，最初推荐对应编辑前的内容'):''}
    </div>`
}
function routeTrace(j) {
  if (j.route?.task?.decision) return harnessTrace(j)
  if(!j.route) return hint('旧任务未记录完整路由。'+(j.reason?'原备注为「'+j.reason+'」。':''))
  const {recommendation:r,initial,selected,followup,promptEdited,reviews}=j.route
  const source={followup:'单次追问',related:'关联任务',rules:'规则推荐',semantic:'语义路由',direct:'提交时指定',plan:'智能分工',retry:'重试来源'}[r.kind]
  const agentSource=(followup||r).agentSource
  const changes=[]
  if(promptEdited) changes.push('确认时编辑过任务，原始依据对应提交时的内容。')
  if(reviews) changes.push('因配置变化退回确认 '+reviews+' 次。')
  return `<div class="trace-grid selectable">
    <span>${source}</span><b>${esc(r.space?routeTarget(r):'未选定目标')}</b>
    <span>原始依据</span><div>${esc(ruleText(r))}</div>
    <span>初次选择</span><div>${esc(routeTarget(initial))}</div>
    ${followup?'<span>'+(followup.kind==='semantic'?'确认时语义路由':'确认时规则推荐')+'</span><div>'+esc(routeTarget(followup))+'<br>'+esc(ruleText(followup))+'</div>':''}
    ${agentSource?'<span>Agent 来源</span><div>'+(agentSource==='history'?'已认可的相似任务':'工作区默认设置')+'</div>':''}
    <span>${j.execution?.queued||j.started?'最终确认':'当前选择'}</span><b>${esc(routeTarget(selected))}</b>
    ${changes.length?'<small>'+esc(changes.join(' '))+'</small>':''}</div>`
}
function traceTime(time) {
  return time?new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}):'未记录'
}
function connectionText(status) {
  return ({preparing:'正在检查目标',sent:'已交给执行器',closed:'连接已结束',timeout:'执行超时',lost:'连接中断',
    interrupted:'后台中断',cancelled:'请求取消后连接已结束',not_sent:'未派发',unknown:'连接状态未记录'})[status]||'未记录'
}
function dispatchTrace(item) {
  const d=item.dispatch
  if(!d) return ''
  const basis={runner_exit:'Runner 已确认目标停止',target_exit:'目标已返回退出状态',local_exit:'本机执行已结束',verified:'本机用户确认已停止',not_sent:'任务未发出'}
  const outcome={unknown:d.disconnected?'无法确认是否停止':'等待执行结果',not_sent:'未派发',stopped:'已核实停止',
    succeeded:'已完成',failed:'执行失败',interrupted:'已中断',cancelled:'已取消'}
  const row=(key,value)=>`<span>${key}</span><div>${esc(value)}</div>`
  return `<div class="trace-grid dispatch-trace selectable">
    ${d.dispatched?row('派发时间',traceTime(d.dispatched)):''}
    ${d.cancelRequested?row('请求取消',traceTime(d.cancelRequested)):''}
    ${row('本机记录',connectionText(d.connection)+(d.disconnected?' · '+traceTime(d.disconnected):''))}
    ${row('目标状态',outcome[d.outcome]||'未记录')}
    ${d.basis?row('解除依据',basis[d.basis]+(d.reason?' · '+d.reason:'')):''}
    ${d.basis==='verified'?row('核实时间',traceTime(d.released)):''}</div>`
}
function executionInfo(item,kind,expanded=false,process='') {
  const plan=kind==='plan', e=item.execution || {}
  const running=item.status==='running', queued=item.status==='queued', held=item.status==='unverified'
  const prior=item.parent?action('job/'+item.parent,'查看原任务 #'+item.parent,'link','retry'):''
  const advice=item.route?.followup||item.route?.recommendation
  const label=held?'待核实':e.issue==='timeout'?'已超时':e.issue==='interrupted'?'已中断':
    plan?executionTheme(item)[2]:!item.route?'历史记录':item.route.task?.decision?
      (item.route.task.transfer?'独立复核':item.route.task.selection==='manual'?'本次指定':'按工具策略选择'):routeChanged(item.route)?(advice.space?'手动改派':'手动选择'):
    ({followup:'单次追问',related:'关联任务',rules:'规则推荐',semantic:'语义路由',plan:'智能分工',direct:'指定目标',retry:'重试任务'})[advice.kind]
  const wait=e.queued && (queued||e.started||e.finished)?duration(e.queued,e.started||e.finished):'未记录'
  const disconnected=held || item.dispatch?.basis==='verified'
  const end=disconnected?item.dispatch?.disconnected:e.finished
  const run=(running||end)&&e.started?duration(e.started,end):'未记录'
  const info=queued?'已等待 '+wait:running?'已运行 '+run:e.started&&e.finished?'用时 '+run:''
  const timing=e.queued||e.started||e.finished?`<div class="trace-times">
    <div>入队<b>${traceTime(e.queued)}</b>${hintText('等待',wait)}</div>
    <div>开始<b>${queued?'待启动':!e.started && e.queued && item.status==='cancelled'?'未启动':traceTime(e.started)}</b>${e.started?hintText(disconnected?'本机用时':'运行',run):''}</div>
    <div>${disconnected?'本机断开':'结束'}<b>${queued||running?'—':traceTime(end)}</b>${e.timeoutSeconds?hint('超时上限 '+elapsed(e.timeoutSeconds*1000)):''}</div>
    </div>`:''
  const blockers=(e.reasons||[]).map(r=>r.job?action('job/'+r.job,esc(r.text),'link','go'):
    r.plan?action('plan/'+r.plan,esc(r.text),'link','go'):
    r.environment?action('env/open/'+r.environment,esc(r.text),'link','go'):esc(r.text))
  const note=held?notice((item.runner||item.destination?.runner?esc(item.runner?.reason||item.error)+'。':
    connectionText(item.dispatch?.connection)+'，无法确认目标是否停止。')+'相关资源仍被占用，核实前不能重试。','shield','warm'):
    queued?notice(blockers.join('<br>')||'等待后台调度','wait','warm'):
    running && !item.stop && !plan?`<div class="between work-continues"><span class="group">${icon('busy',15)}关闭窗口后，任务仍会继续</span><span>${info}</span></div>`:
    running?notice(item.stop?'正在请求取消，请核对目标环境的实际变更。':'正在生成分工建议，完成后会通知你。','busy'):''
  const trace=`<details id="trace" ${expanded?'open':''}>
    <summary>${plan?'规划记录':'分发记录'}　<span>${esc(label)}</span>${info && (!running || plan || item.stop)?'　·　'+info:''}</summary>
    ${plan?'':routeTrace(item)}${timing||hint('未记录执行时间。')}${dispatchTrace(item)}${prior}</details>`
  return note+runnerPanel(item)+process+trace
}
function hintText(label,html) {
  return '<small>'+label+' '+html+'</small>'
}
