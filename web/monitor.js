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

function loadChanged(before,kind,id) {
  const live=s=>s && [...s.monitor.running,...s.monitor.queued].find(r=>r.kind===kind && r.id===id)
  return JSON.stringify(live(before))!==JSON.stringify(live(state))
}
function executionTheme(r) {
  if(r.issue==='timeout') return ['wait','bad','超时']
  if(r.issue==='interrupted') return ['error','bad','已中断']
  if(r.status==='ready') return ['branch','sky','分工就绪']
  if(r.status==='succeeded') return ['done','good','已完成']
  return jobTheme(r)
}
function monitorRow(r) {
  const [ic,tone,label]=executionTheme(r)
  const plan=r.kind==='plan', s=space(r.space)
  const ref=(plan?'分工':'任务')+' #'+r.id
  const place=plan?'本机规划':labelOf(r.space)+' · '+(kindLabel(s?.kind)||'未知环境')
  const destination=place+' · '+agentLabel(r.agent)
  const queued=r.status==='queued', active=r.status==='running'
  const why=r.reasons?.map(x=>x.text).join(' · ')
  const time=queued?duration(r.queued):active?duration(r.started):r.started?duration(r.started,r.finished):'—'
  const detail=queued?'已等待':active?(r.timeoutSeconds?'上限 '+elapsed(r.timeoutSeconds*1000):'已运行'):formatTime(r.finished)
  const extra=why || (r.status==='failed' || r.status==='interrupted' ? r.error : '')
  return `<button type="button" class="row run-row" data-action="${r.kind}/${r.id}">
    ${round(ic,queued?'warm':tone)}
    <span class="grow"><span class="title ell" title="${esc(r.title)}">${esc(r.title)}</span>
      <span class="meta ell" title="${esc(destination)}">${ref}　·　${esc(destination)}</span>
      ${extra?`<span class="run-reason ${queued?'caution':'error-text'}">${esc(extra)}</span>`:''}</span>
    ${chip(label,'status '+(queued?'warm':tone))}
    <span class="run-time"><b>${time}</b>${hint(detail)}</span>${icon('next',14)}</button>`
}
function monitorPage() {
  const {running,queued,recent,limit,paused,blocked,online}=state.monitor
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
  const idle=running.length||queued.length?'':`<section class="panel between monitor-idle">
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
  return summary+warning+(state.sessions.length?hint('另有 '+state.sessions.length+' 个 dsh 会话，不占用并发名额。'):'')+
    list('正在执行','running',running)+list('等待分发','queued',queued)+idle+recentList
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
  return r.reason+' · '+(r.space?'匹配分 ':'最高分 ')+r.score+(r.space?' · 领先 '+r.margin+' 分':'')
}
function routeChanged(route) {
  const different=(a,b)=>a.space!==b.space || a.agent!==b.agent
  if(route.followup) return different(route.followup,route.selected)
  return different(route.recommendation,route.initial) || different(route.initial,route.selected)
}
function routeTrace(j) {
  if(!j.route) return hint('旧任务未记录完整路由。'+(j.reason?'原备注为「'+j.reason+'」。':''))
  const {recommendation:r,initial,selected,followup,promptEdited,reviews}=j.route
  const source={rules:'规则推荐',semantic:'语义路由',direct:'提交时指定',plan:'智能分工',retry:'重试来源'}[r.kind]
  const agentSource=(followup||r).agentSource
  const changes=[]
  if(promptEdited) changes.push('确认时编辑过任务，原始依据对应提交时的内容。')
  if(reviews) changes.push('因配置变化退回确认 '+reviews+' 次。')
  return `<div class="trace-grid selectable">
    <span>${source}</span><b>${esc(r.space?routeTarget(r):'未选定目标')}</b>
    <span>原始依据</span><div>${esc(ruleText(r))}</div>
    <span>初次选择</span><div>${esc(routeTarget(initial))}</div>
    ${followup?'<span>确认时语义路由</span><div>'+esc(routeTarget(followup))+'<br>'+esc(ruleText(followup))+'</div>':''}
    ${agentSource?'<span>Agent 来源</span><div>'+(agentSource==='history'?'已认可的相似任务':'工作区默认设置')+'</div>':''}
    <span>${j.execution?.queued||j.started?'最终确认':'当前选择'}</span><b>${esc(routeTarget(selected))}</b>
    ${changes.length?'<small>'+esc(changes.join(' '))+'</small>':''}</div>`
}
function traceTime(time) {
  return time?new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}):'未记录'
}
function executionInfo(item,kind,expanded=false) {
  const plan=kind==='plan', e=item.execution || {}
  const running=item.status==='running', queued=item.status==='queued'
  const prior=item.parent?action('job/'+item.parent,'查看原任务 #'+item.parent,'link','retry'):''
  const advice=item.route?.followup||item.route?.recommendation
  const label=e.issue==='timeout'?'已超时':e.issue==='interrupted'?'已中断':
    plan?executionTheme(item)[2]:!item.route?'历史记录':routeChanged(item.route)?(advice.space?'手动改派':'手动选择'):
    ({rules:'规则推荐',semantic:'语义路由',plan:'智能分工',direct:'指定目标',retry:'重试任务'})[advice.kind]
  const wait=e.queued && (queued||e.started||e.finished)?duration(e.queued,e.started||e.finished):'未记录'
  const run=(running||e.finished)&&e.started?duration(e.started,e.finished):'未记录'
  const info=queued?'已等待 '+wait:running?'已运行 '+run:e.started&&e.finished?'用时 '+run:''
  const timing=e.queued||e.started||e.finished?`<div class="trace-times">
    <div>入队<b>${traceTime(e.queued)}</b>${hintText('等待',wait)}</div>
    <div>开始<b>${queued?'待启动':!e.started && e.queued && item.status==='cancelled'?'未启动':traceTime(e.started)}</b>${e.started?hintText('运行',run):''}</div>
    <div>结束<b>${queued||running?'—':traceTime(e.finished)}</b>${e.timeoutSeconds?hint('超时上限 '+elapsed(e.timeoutSeconds*1000)):''}</div>
    </div>`:''
  const blockers=(e.reasons||[]).map(r=>r.job?action('job/'+r.job,esc(r.text),'link','go'):
    r.plan?action('plan/'+r.plan,esc(r.text),'link','go'):esc(r.text))
  const note=queued?notice(blockers.join('<br>')||'等待后台调度','wait','warm'):
    running?notice(item.stop?'正在请求取消，请核对目标环境的实际变更。':plan?'正在生成分工建议，完成后会通知你。':'任务正在执行，关闭窗口后仍会继续。','busy'):''
  const trace=`<details id="trace" ${expanded?'open':''}>
    <summary>${plan?'规划记录':'分发记录'}　<span>${esc(label)}</span>${info?'　·　'+info:''}</summary>
    ${plan?'':routeTrace(item)}${timing||hint('未记录执行时间。')}${prior}</details>`
  return note+trace
}
function hintText(label,html) {
  return '<small>'+label+' '+html+'</small>'
}
