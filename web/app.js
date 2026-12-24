'use strict'
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]))
const val = id => $('#'+id)?.value ?? ''
const checked = id => !!$('#'+id)?.checked
const agentLabel = id => ({__proto__:null,codex:'Codex', claude:'Claude Code', dsh:'dsh', pi:'pi', zcode:'ZCode', qoder:'Qoder'})[id] || id || '待选择'
const sourceLabel = id => ({ __proto__:null,'mission.step':'超级任务', mission:'超级任务','session.turn':'会话轮次', environment:'执行环境', session:'会话', planner:'智能分工', feishu:'飞书', dsh:'dsh', manual:'工作台', system:'值守', agent:'Agent' })[id] || id
const kindLabel = kind => ({ local:'本地', ssh:'SSH', docker:'Docker', 'ssh-docker':'SSH + Docker' })[kind]
const action = (cmd, text, cls='ghost', ic='', extra='') =>
  `<button type="button" data-action="${cmd}" class="${cls}" ${extra}>${ic ? icon(ic,16) : ''}${text}</button>`
const square = (cmd, ic, title, cls = '') => action(cmd, '', 'square ' + cls, ic, `title="${esc(title)}" aria-label="${esc(title)}"`)
const chip = (text, tone = '') => `<span class="chip ${tone}">${esc(text)}</span>`
const round = (ic, tone = '') => `<span class="round ${tone}">${icon(ic,19)}</span>`
const options = (list, current) => list.map(([id, name]) =>
  `<option value="${esc(id)}" ${id === current ? 'selected' : ''}>${esc(name)}</option>`).join('')
const group = (...items) => `<div class="group">${items.join('')}</div>`
const field = (label,id,text='',placeholder='',extra='') => `<label>${esc(label)}<input autocomplete="off" id="${id}" value="${esc(text)}" placeholder="${esc(placeholder)}" ${extra}></label>`
const select = (label,id,list,current) => `<label>${esc(label)}<select id="${id}">${options(list,current)}</select></label>`
const area = (label,id,text='',placeholder='',limit=6000) => `<label>${esc(label)}<textarea id="${id}" maxlength="${limit}" placeholder="${esc(placeholder)}">${esc(text)}</textarea></label>`
const notice = (html, ic='leaf', tone='') => `<div class="notice ${tone}">${icon(ic,16)}<span>${html}</span></div>`
const hint = text => `<small>${esc(text)}</small>`
const query = (placeholder,text='') => `<label class="query">${icon('search',15)}<input type="search" id="search" autocomplete="off" value="${esc(text)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></label>`
const toggle = (cmd, label, desc, on, extra='') => `<div class="row"><div class="grow"><h3>${esc(label)}</h3>${hint(desc)}</div>${extra}<button class="toggle ${on?'on':''}" data-action="${esc(cmd)}" role="switch" aria-label="${esc(label)}" aria-checked="${on}"><i></i></button></div>`
const modal = $('#sheet')
let state, frames, page='home', category='all', focusSpace='', search='', noteScope='', noteStatus='pending', onlyUnread=false
let seq = 0, currentSheet, toastTimer, composing=false, revision=0, viewKey='', draft=null
let happyUntil=0, moodTimer
const pending = new Map()
const tabs = {home:'工作台', sessions:'交互会话', approvals:'审批中心', inbox:'消息', plans:'超级任务', monitor:'执行监控', environments:'执行环境', spaces:'工作区', notes:'记忆库', settings:'设置'}
const space = id => state.spaces.find(s => s.id === id)
const labelOf = id => id === 'personal' ? '个人' : space(id)?.label || '未指定'
const spaceOptions = () => state.spaces.map(s => [s.id, s.label + ' · ' + (s.runner?'Runner '+s.runner:kindLabel(s.kind))])
const noteScopes = () => [['personal','个人'], ...spaceOptions()]
const modes = { plan:'分析模式', work:'允许工作区改动' }
const agentOptions = s => Object.entries(state.agents).map(([key, info]) => [key, agentLabel(key) + (info.custom ? ' · 自定义' : s?.kind === 'local' && !info.path ? ' · 未检测到' : '')])
const localChoices = s => s?.kind==='local' && !state.demo?state.onboarding.tools.filter(t=>t.available):[]
function localAgents(s) {
  const extra=localChoices(s).map(t=>[t.instance,AITools.title(t)+' · '+t.version])
  return [...agentOptions(s).map(([id,name])=>[id,id==='codex' && extra.length?name+' · 原工作区方式':name]),...extra]
}
const draftAgents = (s,copyOnly=false) => s?.runner ? agentOptions(s).map(([id,name])=>[id,name+(id===s.agent?' · '+s.agentVersion:
  s.environmentAgents?.[id]?' · 独立环境 '+s.environmentAgents[id]:' · 未授权')]) :
  s ? copyOnly?agentOptions(s):localAgents(s) : [['','按工作区推荐'],...agentOptions(s)]
const draftChoices = (s,deferred) => deferred && s ? [['','选择 AI 工具'],...draftAgents(s)] : draftAgents(s)
function draftOptions(s,agent) {
  const choices=draftChoices(s,draft.deferred && !draft.requestedAgent)
  // The browser otherwise selects the first option for a missing instance.
  if (AITools.selection(draft.requestedAgent).instance && !choices.some(([id])=>id===draft.requestedAgent))
    return '<option value="" disabled selected>此处无法使用原工具，请重新选择</option>'+options(choices)
  return options(choices,draft.requestedAgent || (draft.deferred?'':agent))
}
const quiet = () => state.quiet > Date.now()
const sprite = (mood='idle') => `<div class="sprite" data-pose="${mood}"></div>`
const formatTime = t => new Date(t).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
function relative(t) {
  const seconds = Math.floor((Date.now() - t) / 1000)
  if(seconds < 60) return '刚刚'
  if(seconds < 3600) return Math.floor(seconds/60)+' 分钟前'
  if(seconds < 86400) return Math.floor(seconds/3600)+' 小时前'
  return new Date(t).toLocaleDateString('zh-CN',{month:'short',day:'numeric'})
}
function rpc(action,data={}) {
  return new Promise((resolve,reject) => {
    const id = String(++seq)
    const wait = setTimeout(() => { pending.delete(id); reject(new Error('值守进程未响应，请确认后台状态')) },
      ['choose','artifactExport','toolStart'].includes(action) ? 300000 : /^(environment|artifact|missionSave|handoffAction)/.test(action) ? 120000 : ['semanticSuggest','generateBubbles','runnerProbe'].includes(action) ? 40000 : 20000)
    pending.set(id,{resolve,reject,wait})
    window.webkit.messageHandlers.superPokemon.postMessage({ id,action,data })
  })
}
function toast(message,error=false) {
  if (modal.open && error) {
    $('#inline-error').textContent = message
    $('#inline-error').classList.add('on')
    return
  }
  const el = $('#toast')
  el.textContent = message
  el.className = 'on' + (error?' bad':'')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.className='', 2800)
}
function drawArt(root=document) {
  root.querySelectorAll('.sprite').forEach(el => {
    const name=el.dataset.skin || state.skin
    SuperPokemonArt.avatar(el, name, el.dataset.pose || 'idle', name === state.skin ? frames : null, state.reduced || !!el.dataset.skin)
  })
    const picture = root.querySelector('.hero canvas.view')
    if(picture) SuperPokemonWorld(picture)
}
window.receive = message => {
  if(message.type === 'reply') {
    const call = pending.get(message.id)
    if (!call) return
    clearTimeout(call.wait)
    pending.delete(message.id)
    if(message.error) call.reject(new Error(message.error))
    else call.resolve(message.value)
  } else if(message.type==='projectDrop') {
    void Guide.drop(message.paths)
  } else if(message.type==='projectDrag') {
    Discovery.highlight(message.active)
  } else if(message.type === 'skin') {
    frames = message.images
    if(state) drawArt()
  } else if(message.type === 'state') {
    const before = state
    state = message.state
    if (!before && state.onboarding.show) Guide.open()
    const monitor={...state.monitor,running:state.monitor.running.map(stableMonitorRow),
      unverified:state.monitor.unverified.map(stableMonitorRow),recent:state.monitor.recent.map(stableMonitorRow)}
    const key = JSON.stringify({...state,monitor,counts:{...state.counts,tools:undefined,issues:undefined},
      bubble:undefined,now:undefined,services:Object.entries(state.services).map(([k,s])=>[k,s.state]),
      quietNow:quiet(), minute:Math.floor(Date.now()/60000)})
    if(viewKey !== key) {
      viewKey = key
      render()
      if (modal.open && currentSheet?.kind === 'draft' && routingChanged(before.semanticRouting,state.semanticRouting)) {
        resetRouting()
        updateDraft(true).catch(report)
      }
      if (modal.open && currentSheet?.kind === 'plan') {
        const item=state.plans.find(p=>p.id===currentSheet.id)
        const prior=before?.plans.find(p=>p.id===currentSheet.id)
        if(loadChanged(before,'plan',currentSheet.id) || item && (prior?.status!==item.status || item.status==='ready' && before?.jobs.some(j=>j.status!==state.jobs.find(i=>j.id===i.id)?.status))) showPlan(currentSheet.id,currentSheet).catch(report)
      }
      if (modal.open && currentSheet?.kind === 'verify' && !state.monitor.unverified.some(r=>r.id===currentSheet.id)) {
        $('#releaseHold').disabled=true
        $('#targetStopped').disabled=true
        showJob(currentSheet.id,currentSheet).catch(report)
      }
      if (modal.open && currentSheet?.kind === 'result') {
        const item=state.jobs.find(j => j.id===currentSheet.id)
        const prior=before?.jobs.find(j => j.id===currentSheet.id)
        if (loadChanged(before,'job',currentSheet.id) || item && prior?.status !== item.status) showJob(currentSheet.id,currentSheet).catch(report)
      }
    }
    Chats.update()
    Env.update()
    updateActivities()
    updateRunnerTimes()
  } else if(message.type === 'boardClosed') {
    Guide.boardClosed()
    stopBubbles()
    if (currentSheet?.kind==='space') currentSheet.scan=null
    if (currentSheet?.kind==='draft' && (draft?.routingRequest || draft?.routeToken)) {
      resetRouting()
      updateDraft(true).catch(report)
    }
  } else if(message.type === 'latest' && !modal.open && !Guide.active()) {
    if(message.tool && !state.demo) return Guide.handle('guide/tools')
    if(message.tip && !state.bubble) return
    const target = message.tip && state.bubble?.target
    if(target==='proposed') return navigate('home','','proposed')
    if(['home','monitor','notes','sessions','approvals','environments'].includes(target)) return navigate(target)
    const e = state.events.find(event=>!event.seen)
    if(e) showEvent(e.id).catch(report)
  }
}
function report(error) { toast(error.message || String(error),true) }
function navRow(id,ic,label,n=0) {
  return `<button class="nav-row ${page===id && !focusSpace?'selected':''}" data-action="page/${id}">${icon(ic,18)}${esc(label)}${n ? `<span class="nav-count">${n}</span>` : ''}</button>`
}
function renderRail() {
  const oldScroll = $('.space-nav')?.scrollTop || 0
  const spaces = state.spaces.map(s =>
    `<button class="nav-row ${focusSpace===s.id?'selected':''}" data-action="focus/${s.id}" title="${esc(s.label)}">${icon(s.kind,16)}<span class="ell">${esc(s.label)}</span></button>`).join('')
  const blocked = state.services.daemon?.state?.includes('异常')
  $('#rail').innerHTML = `<div class="brand"><img src="pikatail.png" alt=""><div><h2>超级精灵</h2><small>Super Pokémon</small></div></div>
    <nav class="nav">
      ${navRow('home','home','工作台')}
      ${navRow('sessions','chat','交互会话')}
      ${navRow('approvals','shield','审批中心',state.counts.requests+(state.counts.missions||0))}
      ${navRow('inbox','inbox','消息',state.unread)}
      ${navRow('plans','branch','超级任务',state.missions?.items.filter(m=>m.status==='running').length)}
      ${navRow('monitor','activity','执行监控',state.monitor.running.length+state.monitor.queued.length+state.monitor.unverified.length)}
      ${navRow('environments','layers','执行环境',(state.counts.review||0)+(state.counts.environmentIssues||0))}
      ${navRow('spaces','grid','工作区')}
      ${navRow('notes','book','记忆库',state.counts.pending)}
    </nav>
    <div class="between space-heading"><span>我的工作区</span>${square('spaceNew','plus','添加工作区')}</div>
    <div class="space-nav">${spaces || action('spaceNew','添加第一个工作区','nav-row','plus')}</div>
    <div class="rail-foot">${navRow('settings','settings','设置')}
      <div class="between live"><span class="group"><i class="dot ${blocked?'error':state.paused?'warm':''}"></i>${blocked?'配置异常':state.paused?'分发已暂停':'后台值守中'}</span>
      ${square('paused',state.paused?'play':'pause',state.paused?'恢复分发':'暂停分发')}</div>
    </div>`
  $('.space-nav').scrollTop=oldScroll
  const title = focusSpace ? labelOf(focusSpace) : tabs[page]
  $('#top').innerHTML = `<div class="flex"><h1 class="ell">${esc(title)}</h1>
    ${page==='home'&&!focusSpace ? `<small class="date">${new Date().toLocaleDateString('zh-CN',{month:'short',day:'numeric',weekday:'short'})}</small>` : ''}</div>
    <div class="group">${state.demo?chip('演示模式'):''}
    ${page==='home' && !state.demo?group(action('guide/discover','发现项目','link','search'),action('guide/tools','AI 工具','link','layers'),action('guide/welcome','上手引导','link','leaf')):''}
    ${page==='plans' && state.spaces.length ? action('mission/new','新建超级任务','btn','plus'):''}
    ${page==='sessions' && state.spaces.length ? action('chat/new','新建会话','btn','plus'):''}
    ${page==='environments'?action('copy/new','新建环境','btn','plus'):''}
    ${square('quiet','moon',quiet()?'恢复提醒':'免打扰 1 小时',quiet()?'active':'')}
    ${action('page/inbox',icon('bell',17)+(state.unread?'<i class="dot warm"></i>':''),'square','','title="查看消息" aria-label="查看消息"')}</div>`
}
function render() {
  if(!state || Guide.active()) return
  const selected = document.activeElement
  const preserveSearch=selected?.id==='search', start=selected?.selectionStart, end=selected?.selectionEnd
  if (composing && preserveSearch) return
  const scroll = $('#main').scrollTop
  renderRail()
  $('#main').classList.toggle('with-chats',page==='sessions')
  if(page==='sessions' || page==='approvals') return Chats.render()
  if(page==='environments') return Env.render()
  if(page==='plans') return Missions.render()
  $('#page').innerHTML = ({home:homePage,inbox:inboxPage,plans:plansPage,monitor:monitorPage,spaces:spacePage,notes:notesPage,settings:settingsPage})[page]()
  drawArt($('#page'))
  refreshClocks()
  $('#main').scrollTop = scroll
  if(preserveSearch && $('#search')) { $('#search').focus(); $('#search').setSelectionRange(start,end) }
}
function navigate(target,focus='',filter='all') {
  if(modal.open) dismiss()
  if (target!==page) Chats.leave()
  if (target==='plans' && page==='plans') Missions.leave()
  if (target!=='environments' || target===page) Env.leave()
  page = target
  focusSpace=focus
  search=''
  category=filter
  onlyUnread=false
  noteScope=''
  noteStatus=state.counts.pending?'pending':'saved'
  render()
  $('#main').scrollTop=0
}
function empty(title,desc,button='') {
  return `<div class="empty">${sprite('idle')}<h3>${esc(title)}</h3>${hint(desc)}${button}</div>`
}
function jobTheme(job) {
  if(job.origin==='mission.step' && job.status==='succeeded') return ['done','good','执行成功']
  if(job.status==='succeeded' && !job.feedback) return ['done','sky','待验收']
  if(job.feedback==='revise') return ['retry','warm','需改进']
  return ({
    proposed:['wait','warm','待确认'], queued:['wait','','排队中'], running:['busy','good',job.stop?'取消中':'执行中'],
    unverified:['shield','warm','待核实'], failed:['error','bad','失败'], interrupted:['error','bad','已中断'], cancelled:['stop','','已取消'], succeeded:['done','good','已验收'],
  })[job.status]
}
function statusChip(job) {
  const [,tone,label]=jobTheme(job)
  return chip(label,'status '+tone)
}
function jobRow(j) {
  const [ic,tone]=jobTheme(j)
  const s = space(j.space)
  return `<button class="row job" data-action="job/${j.id}">
    ${round(ic,tone)}
    <div class="grow"><div class="ell title">${esc(j.prompt)}</div>
      <div class="flex meta"><span class="ell">${icon(s?.kind || 'grid',13)}${esc(labelOf(j.space))}</span>
      <span class="mid ell">${esc(j.space && !j.agent?'AI 工具待选择':agentLabel(j.agent))}</span>
      <span class="mid ell">${esc(sourceLabel(j.origin))}</span></div>
    </div>${statusChip(j)}<span class="stamp sub">${relative(j.updated)}</span>${icon('next',14)}</button>`
}
function filterTab(cmd,id,label,count,current) {
  return action(cmd+'/'+id,esc(label)+(count?`<i>${count}</i>`:''),'tab '+(current===id?'active':''))
}
const matches = (...texts) => !search || texts.join(' ').toLowerCase().includes(search.trim().toLowerCase())
function jobsPane() {
  const jobs = state.jobs.filter(j => (!focusSpace || j.space === focusSpace) && matches(j.prompt,j.agent,j.id,labelOf(j.space)))
  const filters = [
    ['all','全部',()=>true],['proposed','待确认',j=>j.status==='proposed'],
    ['live','执行中',j=>['running','queued'].includes(j.status)],
    ['verify','待验收',j=>j.status==='succeeded'&&!j.feedback],
    ['end','已结束',j=>!!j.feedback||['failed','interrupted','cancelled'].includes(j.status)],
  ]
  const list = jobs.filter(filters.find(row=>row[0]===category)[2])
  const filter = filters.map(([id,name,pred])=>filterTab('filter',id,name,id==='all'||id==='end'?null:jobs.filter(pred).length,category)).join('')
  const project=space(focusSpace) || (state.spaces.length===1 && state.spaces[0])
  const starter=!state.demo && !jobs.length && !search && category==='all' && project?.kind==='local'
    ? action('guide/existing/'+project.id,'准备第一项任务','ghost','eye') : ''
  return `<section><div class="filters"><div class="tabbar">${filter}</div>${query('搜索任务')}</div>
    <div class="rows" id="jobs">${list.map(jobRow).join('') || empty('这里暂时没有任务',search?'换一个关键词试试。':'可以先写下想做的事，预览后保存草稿。',starter)}</div></section>`
}
function directoryPrompt() {
  const dir=state.directoryHint
  if(!dir || dir.until<=Date.now()) return ''
  return `<div class="panel between"><div class="group grow">${round('terminal','good')}
    <div class="grow"><h3 class="ell">当前 dsh 目录 · ${esc(dir.label)}</h3>
    <p class="ell sub selectable" title="${esc(dir.path)}">${esc(dir.path)}</p></div></div>
    ${group(action('useHint','预览并添加','ghost','eye'),square('dismissHint','close','忽略这条建议'))}</div>`
}
function homePage() {
  const s = space(focusSpace)
  if (s) return `<div class="panel col"><div class="between"><span class="group">${icon(s.kind)}${kindLabel(s.kind)} · ${esc(agentLabel(s.agent))}${chip(modes[s.mode])}</span>
    ${group(action('sources/'+s.id,'原文','ghost','search'),action('editSpace/'+s.id,'修改','ghost','edit'),action('newJob','新建任务','btn','plus'))}</div>
    <p class="selectable">${esc(s.summary || s.root)}</p>${hint(s.refs.length+' 个文档引用 · '+(s.personal?'个人上下文已授权':'个人上下文关闭'))}</div>${jobsPane()}`
  const counts=state.counts, todo=counts.proposed||0, busy=counts.running||0, dsh=state.sessions.length
  const first=!state.spaces.length
  const greeting=first?'欢迎使用超级精灵' : state.paused?'已暂停任务分发':todo?`有 ${todo} 个任务等你确认`:busy?`正在处理 ${busy} 个任务`:'超级精灵正在值守'
  const subtitle=first?'从一个文件夹开始，先预览任务或保存草稿。':state.paused?'继续接收消息，恢复后再执行排队的任务。':
    `${state.spaces.length} 个工作区　·　${busy} 项执行中 · ${counts.queued||0} 项排队 · ${dsh} 个 dsh 会话　·　${counts.pending?counts.pending+' 条记忆待审核':counts.saved+' 条已确认笔记'}`
  const primary=first?state.demo?action('spaceNew','添加工作区','btn','plus'):action('guide/project','打开我的项目','btn','local'):action('newJob','新建任务','btn','plus')
  const secondary=first?state.demo?'':action('guide/practice','先离线体验','ghost','play'):counts.pending?action('page/notes','审核记忆','ghost','book'):state.spaces.length>1?action('planNew','拆分目标','ghost','branch'):''
  const hero=`<section class="hero"><canvas aria-hidden="true" class="view"></canvas>
    <div class="hero-copy"><h1>${esc(greeting)}</h1><p>${esc(subtitle)}</p>${group(primary,secondary)}</div>
    ${action('pet', sprite(Date.now()<happyUntil?'happy':state.mood),'hero-pet','','aria-label="和桌宠互动" title="摸摸我"')}</section>`
  const setup=`<section class="panel steps"><h2>更多起点</h2>
    ${state.demo?'':`<button class="row" data-action="guide/tools">${round('layers','good')}<div class="grow"><h3>查看本机 AI 工具</h3>${hint('选择你熟悉的工具。实际运行前还需要你确认。')}</div>${icon('next')}</button>`}
    <button class="row" data-action="spaceNew">${round('grid')}<div class="grow"><h3>添加工作区</h3>${hint('设置远程目录、容器或项目的高级选项。')}</div>${icon('next')}</button></section>`
  const attention=state.sessions.filter(item=>item.phase!=='busy').length
  const held=state.monitor.unverified.length
  const warning=held?`<button class="hold-link between" data-action="page/monitor">${icon('shield')}
    <span class="grow">${held} 个任务待核实，相关资源仍被占用</span>查看现场${icon('next',14)}</button>`:''
  const requests=counts.requests || counts.missions?`<button class="hold-link between" data-action="page/approvals">${icon('shield')}
    <span class="grow">${counts.requests+(counts.missions||0)} 项请求与任务等待处理</span>去审批中心${icon('next',14)}</button>`:''
  return hero + requests + warning + directoryPrompt() + (attention?notice(`有 ${attention} 个外部 dsh 会话需要回应。这里只观察状态，请回到原会话处理。`,'bell','warm'):'')+
    (first && !todo ? '' : jobsPane()) + (first ? setup : '')
}


const planTheme = p => ({
  queued:['wait','排队中',''],
  running:['busy','正在拆分','good'],
  ready:['branch',p.total && p.accepted===p.total?'全部验收':'待跟进',p.total && p.accepted===p.total?'good':'sky'],
  cancelled:['stop','已取消',''],
  failed:['error','拆分失败','bad'],
})[p.status]
function plansPage() {
  const usable=state.spaces.length>0
  const rows=state.plans.filter(p=>matches(p.goal,p.planner,p.id)).map(p=>{
    const [ic,text,tone]=planTheme(p)
    return `<button class="row" data-action="plan/${p.id}">
      ${round(ic,tone)}<div class="grow"><div class="title ell">${esc(p.goal)}</div>
      <div class="flex meta"><span>${esc(agentLabel(p.planner))}</span>
        <span class="mid ell">${p.total?'已验收 '+p.accepted+' / '+p.total+' 步':esc(p.error||'生成分工建议')}</span></div></div>
      ${chip(text,tone)}<span class="sub stamp">${relative(p.updated)}</span>${icon('next',14)}</button>`
  }).join('')
  return `<section class="panel between plan-info"><div class="group">${round('branch','good')}
    <div class="grow"><h2>把一个目标分给多个工作区</h2>${hint('选择工作区后，Agent 会先写出每一步的任务和验收条件。由你逐项确认分发。')}</div></div>
    ${usable?action('planNew','拆分目标','btn','plus'):action('spaceNew','添加工作区','btn','local')}</section>
    <section class="col"><div class="between"><h2>最近的分工</h2>${query('搜索目标')}</div>
    <div class="rows">${rows||empty(search?'没找到匹配的目标':'还没有分工',search?'换一个关键词试试。':'例如，协调接口改造、客户端适配和说明文档更新。')}</div></section>`
}
function planSheet(plan={}) {
  if(!state.spaces.length) return showSpace()
  const known=Object.entries(state.agents).filter(([,a])=>!a.custom)
  const agents=known.map(([id,a])=>[id,agentLabel(id)+(a.path||state.demo?'':' · 未检测到')])
  const choices=state.spaces.map(s=>`<label class="check-line row">
    <input name="planSpace" type="checkbox" value="${s.id}" ${(plan.catalog?.some(c=>c.id===s.id)??(state.spaces.length===1))?'checked':''}>
    <span class="grow"><span class="ell">${esc(s.label)} · #${s.id} · ${esc(agentLabel(s.agent))}</span>
    <small class="plan-description">${esc([s.summary,s.keywords].filter(Boolean).join('　')||'尚未填写用途和关键词')}</small></span>${chip(kindLabel(s.kind))}</label>`).join('')
  const warning=state.demo?'演示模式模拟分工，不调用外部程序。':
    '将调用本机 Agent，可能产生模型费用。提供目标和选中工作区的名称、ID、类型、用途、关键词和 Agent 推荐。请检查其中是否包含私密内容。'
  sheet('planDraft','拆分目标',area('希望完成什么？','goal',plan.goal,'描述目标、约束和验收标准，例如同步搜索 API 与客户端错误提示。',3000)+
    select('负责规划的本机 Agent','planner',agents,plan.planner||known.find(([,a])=>a.path)?.[0])+
    `<div class="col"><h3>允许参与的工作区</h3><div class="rows">${choices}</div></div>`+
    notice(warning,'shield')+hint('不附加记忆正文、文件路径或历史结果。最多生成 6 个待确认任务。'),
    action('dismiss','取消')+action('requestPlan','生成建议','btn','branch'))
  $('#goal').focus()
}
async function savePlan() {
  const planner=val('planner'), spaces=$$('input[name="planSpace"]:checked').map(el=>el.value)
  if(!state.demo&&!state.agents[planner]?.path) throw new Error('请先安装或选择可用的本机 Agent')
  await rpc('requestPlan',{goal:val('goal'),planner,spaces})
  navigate('plans')
  toast(state.paused?'已排队，恢复分发后开始拆分':'正在准备分工，完成后会提醒你')
}
async function showPlan(id,refresh) {
  const p=await rpc('plan',{id})
  if(refresh && currentSheet!==refresh) return
  const live=['running','queued'].includes(p.status)
  const [ic,text,tone]=planTheme({...p,total:p.steps.length,accepted:p.steps.filter(j=>j.feedback==='useful').length})
  const rows=p.steps.map(j=>`<div class="plan-step">
    <div class="flex">${chip('第 '+j.position+' 步','good')}${hint((j.afterJob?'建议先验收 #'+j.afterJob+'　':'')+j.why)}</div>
    ${jobRow(j)}</div>`).join('')
  sheet('plan','分工 #'+p.id,group(chip(text,tone),chip(agentLabel(p.planner)),hint(formatTime(p.created)))+
    `<p class="reading">${esc(p.goal)}</p>`+
    executionInfo(p,'plan',refresh ? !!$('#trace')?.open : page==='monitor')+
    (p.error?notice(esc(p.error),ic,'warm'):'')+
    (rows?notice('点击任务查看验收条件。请自行确认前置步骤，跨工作区需要的内容由你手动摘录。','branch')+rows:''),
    (live?action('cancelPlan/'+id,'取消拆分','danger','',''+(p.stop?'disabled':'')):action('repeatPlan/'+id,'重新拆分','ghost push','retry'))+
    action('dismiss','关闭','btn'),{id})
}
function planLink(job) {
  const item=job.item
  if(!item) return ''
  const link=action('plan/'+item.plan,'分工 #'+item.plan+' · 第 '+item.position+' 步','link','branch')
  const prior=item.afterJob
  return `<div class="col">${link}${prior?notice('建议先验收任务 #'+prior+'。'+(item.priorFeedback==='useful'?'已验收，请手动摘录需要的结论。':'尚未验收。')+' 不自动附带前一步的结果。','branch',item.priorFeedback==='useful'?'':'warm')+
    `<details data-prior="${prior}"><summary>查看前一步 · #${prior}</summary><div class="reading">正在读取…</div></details>`:''}</div>`
}
modal.addEventListener('toggle',async event=>{
  const section=event.target, prior=Number(section.dataset.prior)
  if(!section.open||!prior) return
  try {
    const j=await rpc('job',{id:prior})
    section.querySelector('.reading').textContent=j.prompt+'\n\n'+(j.result||j.error||'尚无结果')
  } catch(e) {report(e)}
},true)

function inboxPage() {
  const list = state.events.filter(e => (!onlyUnread || !e.seen) && matches(e.title,e.body,e.source))
  const rows=list.map(e=> {
    const [ic,tone] = ({proposal:['inbox','warm'], attention:['bell','warm'], error:['error','bad'],
      success:['done','good'],note:['book','violet'],message:['mail','sky']})[e.kind] || ['bell','']
    return `<button class="row" data-action="event/${e.id}">${round(ic,tone)}<div class="grow">
      <div class="title ell">${e.seen?'':'<i class="dot"></i>　'}${esc(e.title)}</div>
      <div class="sub ell">${esc(e.body||sourceLabel(e.source))}</div>
    </div>${chip(sourceLabel(e.source))}<span class="sub stamp">${relative(e.created)}</span>${icon('next',14)}</button>`
  }).join('')
  return `<div class="between"><div class="tabbar">${filterTab('inbox','all','全部',null,onlyUnread?'':'all')}${filterTab('inbox','new','未读',state.unread,onlyUnread?'new':'')}</div>
    ${group(query('搜索消息'),action('readAll','全部已读','ghost','done'))}</div>
    <div class="rows">${rows || empty('没有新消息','dsh 会话提醒和白名单内的飞书消息会出现在这里。')}</div>`
}
function spacePage() {
  const rows = state.spaces.map(s=>{
    const total=state.jobs.filter(j=>j.space===s.id).length
    return `<section class="workspace">
      <div class="flex">${round(s.kind)}<div class="grow"><h3 class="ell">${esc(s.label)}</h3><small>#${s.id} · ${kindLabel(s.kind)}</small></div>
        ${square('sources/'+s.id,'search','检索原文')}${square('editSpace/'+s.id,'edit','修改工作区')}</div>
      <div class="grow col"><p class="text">${esc(s.summary || '未填写工作区介绍')}</p>
        <p class="path">${esc(showPath(s))}</p>${s.resource?hint('共享资源 · '+s.resource):''}${runnerCard(s)}</div>
      <div class="tags">${chip(agentLabel(s.agent))}${chip(modes[s.mode],s.mode==='work'?'warm':'')}
        ${chip(s.policy==='vault'?'仅笔记库':s.refs.length+' 个引用')}${s.personal?chip('个人上下文','sky'):''}</div>
      <div class="between space-card-actions">${action('focus/'+s.id,'查看任务 ('+total+')','link','arrow')}${total?action('newJob/'+s.id,'新建任务','small-btn','plus'):action('starter/'+s.id,'起步引导','small-btn','leaf')}</div>
    </section>`
  }).join('')
  return `<div class="between wrap">${hint('每个工作区独立管理任务、资料和默认 Agent。')}${group(state.demo?'':action('guide/discover','发现项目','ghost','search'),action('spaceNew','添加工作区','btn','plus'))}</div>
    ${rows?`<div class="grid">${rows}</div>`:empty('添加你的第一个工作区','支持本地目录、SSH 和 Docker。',action('spaceNew','选择目录','ghost','local'))}`
}

async function auditSheet() {
  const a=await rpc('audit',{scope:noteScope})
  const list=a.findings.map(n=>`<button class="row" data-action="${n.id?'note/'+n.id:'editSpace/'+n.scope}">${round(n.kind==='edited'?'edit':n.kind==='reference'?'document':'book',n.kind==='missing'||n.kind==='reference'?'warm':'')}
    <div class="grow"><div class="ell title">${esc(labelOf(n.scope))} · ${esc(n.ref)}</div>${hint(n.text)}</div>${icon('next',15)}</button>`).join('')
  sheet('audit','检查资料 · '+(noteScope?labelOf(noteScope):'全部范围'),
    notice('已检查 '+a.notes+' 条已确认笔记、'+a.checked+' 个本地引用。'+(a.deferred?a.deferred+' 个远端引用留待目标 Agent 核对。':'')+'未修改文件。','shield')+
    (list?`<div class="rows">${list}</div>`:empty('未发现需要核对的条目','本次检查了文件可读性、正文变化、重复和长期未引用的笔记。')),
    action('vault','打开记忆库','ghost push','local')+action('dismiss','完成','btn'))
}

function sourceDesk(scope='@atlas',query='') {
  sheet('sources','索引与原文',`<div class="source-search">${select('检索范围','lookupScope',[['@atlas','个人 · 工作区索引'],...noteScopes()],scope)}
    ${field('关键词','lookupText',query,'留空可预览')}${action('lookup','检索','btn','search')}</div>
    <div id="sourceResults" class="col"></div>`,action('vault','打开记忆库','ghost push','local')+action('dismiss','完成','btn'))
  refreshSources().catch(report)
  $('#lookupText').focus()
}
async function refreshSources() {
  const scope=val('lookupScope'),query=val('lookupText'),container=$('#sourceResults')
  const cards=scope==='@atlas'
  const rows=await rpc(cards?'atlas':'recall',{scope,query})
  if(container!==$('#sourceResults')||scope!==val('lookupScope')||query!==val('lookupText')) return
  const help=cards?'索引只展示概况、任务状态和引用路径。选定工作区后可检索其中的原文。':
    scope==='personal'?'只检索个人笔记。工作区简介和任务请查「工作区索引」。':
    '只检索此工作区的记忆、知识及本地文档。远端文件路径会交给目标 Agent 核对。'
  let html=notice(help,'book')
  if(cards) html+=rows.map(s=>`<section class="panel col"><div class="between">
    <div class="grow"><h3 class="ell">${esc(s.label)}</h3>${hint('#'+s.id+' · '+kindLabel(s.kind)+' · '+s.totals.active+' 项待处理')}</div>
    ${action('sources/'+s.id,'检索原文','small-btn','search')}</div>
    <p class="reading">${esc(s.summary||'未填写介绍')}</p>
    <div class="summary-grid tint"><b>概览</b><span class="path">${esc(s.overview)}</span>
    <b>原始资料</b><span class="path">${esc(s.refs.join('、')||'笔记库')}</span>
    <b>取用指引</b><code>${esc(s.lookup)}</code></div>
    ${s.recent.length?`<details><summary>近期任务 · 已认可 ${s.totals.useful} / ${s.totals.total}</summary>${
        s.recent.map(j=>`<button class="row" data-action="job/${j.id}"><span class="grow ell">#${j.id}　${esc(j.title||'未确认任务')}</span>${statusChip(j)}</button>`).join('')
    }</details>`:''}</section>`).join('')
  else html+=rows.map(n=>`<section class="tint col">
    <div class="group">${chip(({memory:'记忆',knowledge:'知识',reference:'文档'})[n.kind],'good')}
    <span class="path">${esc(n.ref)}</span></div><p class="reading">${esc(n.text)}</p></section>`).join('')
  if(!rows.length) html+=empty('这里没有匹配资料','试试其他关键词，或先添加工作区和笔记。')
  container.innerHTML=html
  drawArt(container)
}
function starterPrompt(s) {
  const task=s.policy==='hybrid'?'从项目说明和已登记的文档中梳理用途、关键入口、验证方法和风险。':
    '根据当前目录和工作区笔记，整理现有资料的用途、主要交付物和下一步。'
  return '本次只做只读梳理。'+task+'为每条结论附一个可核对的文件路径，缺少依据的请标明。最后给出一个可以独立验收的小任务。不要修改文件或调用外部服务。'
}
function quickStart(s) {
  const refs=s.policy==='hybrid'?s.refs:[]
  sheet('starter',s.label+' · 开始使用',`<div class="group">${round(s.kind,'good')}<div class="grow"><h3>${esc(s.label)}</h3>
    ${hint(kindLabel(s.kind)+' · '+agentLabel(s.agent)+' · '+modes[s.mode])}</div>${chip('已登记','good')}</div>
    <div class="tint col"><p class="reading">${esc(s.summary||'可以在工作区设置里补充职责和目标。')}</p>
    ${hint((s.personal?'已授权个人资料':'个人资料关闭')+' · '+(refs.length?refs.length+' 条工作区引用':'仅工作区笔记'))}
    <div class="tags">${refs.map(ref=>chip(ref)).join('')}</div></div>
    ${runnerCard(s)}
    <div class="between">${hint('预览在本机完成，不会发起模型调用。')}${action('sources/'+s.id,'检索原文','link','search')}</div>
    <div class="sep"></div><h3>建议的第一个任务</h3><p class="reading">${esc(starterPrompt(s))}</p>
    ${notice('下一步会显示任务、目标和引用摘录。确认分发后才会调用 Agent。','shield')}`,
    action('dismiss','稍后再说','ghost push')+action('starterJob/'+s.id,'预览首个任务','btn','eye'))
}

function notesPage() {
  const list=state.notes.filter(n=>n.status===noteStatus && (!noteScope||n.scope===noteScope) && matches(n.body,n.origin,labelOf(n.scope)))
  const rows=list.map(n=>`<article class="note ${n.status==='pending'?'new':''}">
    <div class="between"><div class="group">${chip(n.kind==='memory'?'记忆':'知识',n.kind==='memory'?'good':'sky')}
      <span class="text ell">${esc(labelOf(n.scope))}</span></div>${hint(relative(n.updated))}</div>
    <p class="grow note-body">${esc(n.missing?'原笔记已移除或为空，不参与检索。':n.body)}</p>
    <div class="between space-card-actions">
      ${n.job?action('job/'+n.job,'任务 #'+n.job+' · '+esc(agentLabel(n.origin)),'link'):hint(sourceLabel(n.origin))}
      ${n.status==='pending'?action('note/'+n.id,'审核','small-btn','check'):group(hint('引用 '+n.hits+' 次'),square('note/'+n.id,'next','查看笔记'))}
    </div>
  </article>`).join('')
  return `<div class="between wrap"><div class="inline-stats"><span><strong>${state.counts.saved}</strong>已确认</span><span><strong>${state.counts.hits}</strong>次引用</span><span><strong>${state.counts.useful}</strong>次认可</span></div>
    ${group(action('audit','检查资料','ghost','shield'),action('sources','索引与原文','ghost','search'),action('newNote','记一笔','btn','plus'))}</div>
    <div>${notice('个人偏好由工作区单独授权使用。候选经过审核才会写入 Markdown，源文件的修改在下次检索时生效。','shield')}</div>
    <div><div class="filters"><div class="tabbar">${filterTab('notes','pending','待审核',state.counts.pending,noteStatus)}${filterTab('notes','saved','已确认',null,noteStatus)}</div>
      <div class="scopebar"><select id="noteScope" aria-label="笔记范围">${options([['','全部范围'],...noteScopes()],noteScope)}</select>${query('搜索笔记')}</div></div>
      ${rows?`<div class="grid">${rows}</div>`:empty('没有匹配的笔记',noteStatus==='pending'?'Agent 在结果中提取的经验会先送到这里。':'可以从一条做事偏好开始。',action('newNote','记一笔','ghost','plus'))}
    </div>`
}
function settingsPage() {
  const skinCards=state.skins.map((s,i)=>`<button class="skin ${s===state.skin?'active':''}" data-action="skin/${i}">${
    i<1||s===state.skin ? `<div class="sprite" data-skin="${esc(s)}"></div>` : icon('leaf',42)}<span>${esc(s)}</span></button>`).join('')
  const env=Object.entries(state.agents).map(([id,item])=>`<div class="card" title="${esc(item.path||'')}"><div class="group"><i class="dot ${item.path?'':'off'}"></i>${esc(agentLabel(id))}</div>
    ${hint(item.path?item.custom?'自定义程序':'找到程序':'未找到程序')}</div>`).join('')
  const status=(key, fallback)=>state.services[key]?.state || fallback
  return (state.demo?'':`<section class="panel between"><h2>上手引导</h2>${group(action('guide/tools','管理 AI 工具','ghost','layers'),action('guide/welcome','重新打开','ghost','leaf'))}</section>`)+
    `<section class="panel col"><div class="between"><h2>${esc(state.nickname)}的外观</h2>${group(action('rename','改名','small-btn','edit'),action('importSkin','导入外观','small-btn','plus'))}</div>
    <div class="avatar-list">${skinCards}</div>${hint('可导入单张 PNG、GIF 或含 idle.png / idle.gif 的外观文件夹。点击互动，拖动换位置，双击打开工作台。')}
    <div>${toggle('hidden','显示桌宠','隐藏后仍能从菜单栏的闪电尾巴图标打开工作台。',!state.hidden)}
      ${toggle('compact','小号桌宠','缩小桌面上的浮窗。',state.compact)}
      ${toggle('reduced','减少动态效果','停止内置形象的循环动画。',state.reduced)}</div></section>
    <section class="panel col"><h2>值守和通知</h2>
      <div>${state.login?.conflict?notice('检测到同名登录项，由其他配置管理。','shield','warm'):
        state.login?.supported?toggle('login','登录时启动',state.login.headless?'已启用无界面值守。':'下次登录这台 Mac 时启动超级精灵。关闭工作台窗口后仍继续值守。',state.login.enabled):
        notice('演示模式不会更改登录项。','shield')}
        ${toggle('paused','允许分发','暂停时保留排队任务，进行中的任务继续执行。',!state.paused)}
        ${toggle('quiet','免打扰 1 小时',quiet()?'将在 '+formatTime(state.quiet)+' 恢复提醒。':'关闭气泡提醒，消息仍会写入收件箱。',quiet())}
        ${bubbleRow()}
        <div class="row"><div class="grow"><h3>dsh 会话</h3>${hint(status('dsh','等待插件事件 · 在 dsh 中输入 /spm status'))}</div>${action('dshHelp','查看用法','small-btn','terminal')}</div>
        <div class="row"><div class="grow"><h3>飞书消息</h3>${hint(status('feishu','未启用'))}</div>${action('feishuEdit','配置','small-btn','settings')}</div></div>
    </section>
    <section class="panel col"><div class="between"><h2>本机 Agent</h2>${action('showConfig','显示配置文件','small-btn','local')}</div>
    <div class="env">${env}</div>${hint('仅检测本机可执行程序。登录状态、模型额度及远端环境以目标机为准。')}
    ${routingSettings()}</section>
    <section class="panel col"><div class="between"><h2>记忆库</h2>${action('vault','打开目录','small-btn','local')}</div>
    <div class="path text">${esc(state.vault)}</div>${hint(status('vault','准备同步'))}
    <div class="group">${action('moveVault','选择 Obsidian 库','ghost','book')}${action('sync','刷新索引','ghost','retry')}</div>
    ${hint('迁移会复制工作笔记并保留原库。请选择尚无同名文件夹的库。')}</section>`
}
function sheet(kind,title,body,footer,info={}) {
  if(currentSheet?.kind==='draft' && kind!=='draft') resetRouting()
  currentSheet={kind,...info}
  modal.innerHTML=`<div class="head between"><h2 class="ell" id="sheetTitle">${esc(title)}</h2>${square('dismiss','close','关闭','close-btn')}</div>
    <div class="content col">${body}</div><div id="inline-error" role="alert"></div>${footer?`<div class="foot flex">${footer}</div>`:''}`
  modal.setAttribute('aria-labelledby','sheetTitle')
  if(!modal.open) modal.showModal()
  drawArt(modal)
  $('.content').scrollTop=0
  refreshClocks()
}
function dismiss() {
  const resume=currentSheet?.resume
  stopBubbles()
  resetRouting()
  revision++
  clearTimeout(updateTimer)
  if(resume) return jobDraft(resume.job,'',resume)
  modal.close()
  currentSheet=null
  draft=null
  refreshClocks()
}
function showSpace(id='') {
  const s=space(id) || {}
  const immutable = id?'disabled':''
  const body = `${locationFields(s,id)}
    <div class="cols">${field('工作区 ID','spaceId',id,'例如 stream，登记后固定',immutable)}${field('显示名称','label',s.label,'工作区名称','maxlength="64"')}</div>
    ${area('用途和当前目标','summary',s.summary,'帮助推荐任务去向，例如负责客户端搜索和离线同步。',800)}
    ${field('路由关键词','keywords',s.keywords,'用逗号分隔，如搜索、离线、客户端')}
    <div class="cols">${select('默认 Agent','agent',agentOptions(s),s.agent||'codex')}${select('权限偏好','mode',Object.entries(modes),s.mode||'plan')}</div>
    <div class="cols">${select('工作区资料','policy',[['hybrid','笔记库 + 引用工作区文档'],['vault','仅使用独立笔记库']],s.policy||'hybrid')}
      ${select('执行输出','outputMode',[['auto','按 Agent 适配器选择'],['text','仅文本 · 兼容旧版 CLI']],s.output||'auto')}</div>
    <div id="refBox">${area('相对文档路径，每行一个','refs',(s.refs||['AGENTS.md','README.md']).join('\n'),'README.md',4000)}
    <small></small></div>
    <label class="check-line"><input type="checkbox" id="personal" ${s.personal?'checked':''}>允许此工作区的 Agent 使用个人记忆和知识</label>
    ${notice('选择分析模式时使用各 Agent 支持的限制选项。允许改动前请确认目标可信。自定义程序的权限由其自身决定。','shield')}`
  sheet('space',id?'编辑工作区':'添加工作区',body,action('dismiss','取消')+action('saveSpace',id?'保存修改':'添加工作区','btn'),{id,locations:{}})
  updateLocation()
  $('#refBox').hidden=val('policy')==='vault'
}
async function inspect(path) {
  const form=currentSheet
  if(form?.kind!=='space'||form.id||form.last!=='local-host') return
  const scan=form.scan=Symbol()
  if(path===undefined) path=await rpc('choose')
  if(!path||currentSheet!==form||form.scan!==scan) return
  const info=await rpc('inspect',{path})
  if(currentSheet!==form||form.scan!==scan) return
  $('#root').value=info.root
  $('#label').value=info.label
  $('#spaceId').value=info.label.toLowerCase().replace(/[^a-z0-9_-]+/gu,'-').replace(/^[^a-z]+/u,'').slice(0,40)||'space-'+(state.spaces.length+1)
  $('#summary').value=info.summary
  $('#policy').value=info.policy
  $('#refs').value=info.refs.join('\n')
  $('#refBox').hidden=info.policy==='vault'
  $('#keywords').focus()
}
async function saveWorkspace() {
  const values=Object.fromEntries(['label','transport','runtime','resource','agent','summary','mode','policy','keywords'].map(k=>[k,val(k).trim()]))
  values.output=val('outputMode')
  values.root=val('root')
  if(values.transport==='ssh'||values.transport==='runner') {
    values.ssh=val('ssh').trim()
    if(!values.ssh) throw new Error('请填写 SSH 别名或 user@host')
  }
  if(values.transport==='runner') {
    for(const key of ['runner','runnerId','agentVersion']) values[key]=val(key).trim()
    if (values.runtime==='host') values.environmentAgents=val('envAgents').split('\n').map(s=>s.trim()).filter(Boolean)
  }
  if(values.runtime==='docker') {
    values.container=val('container').trim()
    values.containerId=val('containerId').trim()
    if(!values.container) throw new Error('请填写已有容器的名称或 ID')
  }
  values.refs=val('refs').split('\n').map(s=>s.trim()).filter(Boolean)
  values.id=val('spaceId').trim()
  values.personal=checked('personal')
  const edit=!!currentSheet?.id
  const item=await rpc('space',{space:values,edit})
  dismiss()
  navigate('spaces')
  if(!edit) quickStart(item)
  else toast(item.label+' 已保存，工作区资料已关联')
}

function scopeSummary(s,agent,info=state.agents[agent]) {
  if (!s) return notice('输入任务内容，或从下方选择一个工作区。','branch')
  if (!agent) return notice('可以先查看资料。关闭会保留原草稿，选择 AI 工具后才能分发。','leaf')
  const text=`<b>${esc(s.label)} · ${esc(info?.instance?AITools.title(info):agentLabel(agent))} · ${modes[s.mode]}</b>
    ${info?.instance?`<small><strong>${esc(AITools.scope(info,s))}</strong></small>${hint(info.version+' · '+(info.model || '默认模型'))}`:''}
    <small class="path">${esc(environment(s))} → ${esc(showRoot(s))}</small>
    ${s.runner?`<small class="path">实例 ${esc(s.runnerId)} · 固定版本 ${esc(s.agentVersion)} · 断线后可在节点继续运行</small>`:''}
    <small>执行输出 · ${info?.protocol==='text'||s.output==='text'?'文本模式，仅记录执行状态':'活动详情取决于工具支持'}</small>
    ${s.containerId?'<small class="path">容器 ID　<span class="mono container-id">'+esc(s.containerId)+'</span></small>':''}
    ${s.resource?hint('共享资源 · '+s.resource):''}
    <small>${s.personal?'将按相关性附带个人资料':'不附带个人资料'} · ${s.environment?'不读取原目录草稿':s.policy==='hybrid'?s.refs.length+' 条工作区引用':'仅工作区笔记'}</small>`
  const extra=[]
  if(info?.custom) extra.push('自定义程序自行决定权限。')
  if(info?.argv) extra.push('ZCode 的任务和上下文会短暂出现在目标机的进程参数中。')
  if(s.mode==='work') extra.push('允许目标 Agent 尝试修改工作区。')
  if(s.container&&!s.containerId) extra.push('首次派发前按名称绑定容器 ID。')
  if(s.kind!=='local') extra.push('任务和资料将发送至目标环境。断线或取消后，未确认停止的任务仍占用资源。')
  if(!state.demo && s.kind==='local' && !info?.path) extra.push('本机未找到该程序，请先安装或更换 Agent。')
  return notice(text,'shield')+(extra.length ? notice(esc(extra.join(' ')),'error','warm'):'')
}
function contextPreview(payload) {
  const rows=payload.items.map(source=>`<div class="tint"><div class="group">${chip(source.scope==='personal'?'个人':'工作区')}<span class="path sub">${esc(source.ref)}</span></div>
    <p class="reading">${esc(source.text)}</p></div>`).join('')
  return `<details><summary>将引用的资料 · ${payload.items.length} 条摘录</summary>
    <div class="col">${payload.overview ? `<p class="reading">${esc(payload.overview)}</p>`:''}
      ${payload.references?.length?hint('原文路径　'+payload.references.join('、')):''}
      ${rows||hint('尚无匹配摘录。')}${hint('摘录变动后需要重新确认。目标目录中的文件以执行时为准。')}</div></details>`
}
let updateTimer
function draftReason(route,selected,agent) {
  if(!route) return draft.reason || '已选择工作区'
  if(route.kind==='direct' && !route.agent && selected===route.space)
    return agent?'本次选择 '+agentLabel(agent)+'，确认后才会分发。':route.reason
  const changed=selected && (selected!==route.space || (agent||null)!==(route.agent||null))
  const target=route.space && changed?'原目标 '+routeTarget(route)+' · ':''
  const prefix=draft.id && !draft.routeToken && val('prompt')!==draft.prompt?'提交时的依据 · ':''
  const why=route.space || !selected || route.kind==='semantic'?ruleText(route):route.code==='tie'?'最高分并列':'原先未匹配工作区'
  return prefix+target+why+(changed?' · 已手动选择':'')
}
async function updateDraft(recommend) {
  if(currentSheet?.kind!=='draft') return
  clearTimeout(updateTimer)
  $('#sendNow').disabled=true
  const save=$('[data-action="draftOnly"]')
  if(save) save.disabled=true
  draft.stamp=null
  const tick=++revision, prompt=val('prompt')
  if(recommend && !draft.fixed && !draft.routeToken) {
    $('#scopeSummary').innerHTML=''
    const id=!draft.space && !draft.parent ? draft.id : null
    const result=prompt.trim()?await rpc('suggest',{prompt,id,withScope:true}):
      {route:{reason:'可以按工作区介绍、关键词和历史反馈推荐。'}}
    if(tick!==revision||currentSheet?.kind!=='draft') return
    draft.routingScope=result.scope
    applySuggestion(result.route)
  }
  const s=space(val('space')), {agent,instance}=AITools.selection(val('agent'))
  if(!agent && AITools.selection(draft.requestedAgent).instance) {
    $('#scopeSummary').innerHTML=notice('原工具在当前环境不可用，请重新选择项目或工具。','shield','warm')
    $('#preview').innerHTML=$('#envPicker').innerHTML=''
    return
  }
  CopyChoice.mount(s,instance || agent,draft.environment)
  if (!CopyChoice.ready()) {
    $('#scopeSummary').innerHTML=''
    $('#preview').innerHTML=''
    return
  }
  $('#scopeSummary').innerHTML=CopyChoice.selected()?'':s?scopeSummary(s,agent):routingHelp()
  $('#preview').innerHTML=''
  if(save) save.disabled=!prompt.trim()
  if(draft.deferred && s && s.kind!=='local' && !agent) return
  if(s){
    let payload
    try {
      payload=await rpc('context',{space:s.id,agent,instance,prompt,environment:CopyChoice.value(),id:draft.id||null,direct:draft.direct,routeToken:draft.routeToken})
    } catch(error) {
      if(tick!==revision) return
      if(draft.routeToken) { resetRouting(); await updateDraft(true) }
      throw error
    }
    if(tick===revision&&currentSheet?.kind==='draft') {
      draft.stamp=payload.stamp
      const route=payload.route||draft.route?.followup||draft.route?.recommendation
      showRouteText(route,draftReason(route,s.id,agent))
      $('#scopeSummary').innerHTML=scopeSummary(payload.space,agent,payload.agentInfo)
      $('#preview').innerHTML=contextPreview(payload)
      $('#sendNow').disabled=!agent||!prompt.trim()||(!state.demo&&payload.space.kind==='local'&&!payload.agentInfo?.path)
    }
  }
}
function jobDraft(job={},target='',resume=null,chosen) {
  resetRouting()
  const selected=resume?'':job.id?job.space||'':target||focusSpace||(state.spaces.length===1?state.spaces[0].id:'')
  const s=space(selected)
  const deferred=selected && !job.agent && job.route?.recommendation?.kind==='direct'
  const selectedTool=chosen ?? job.route?.instance ?? (deferred?'':job.agent||s?.agent)
  const choices=job.environment?draftAgents(s,true):draftChoices(s,deferred)
  if (selectedTool?.includes(':') && !choices.some(([id])=>id===selectedTool))
    choices.push([selectedTool,selectedTool==='codex:managed'?'Codex · 托管 · 请检查':'Codex · 外部 · 请检查'])
  draft={...job,deferred,fixed:!!selected,direct:!!selected && !job.id,
    requestedAgent:AITools.selection(selectedTool).instance || chosen || resume?.agent || (selected?null:job.agent),
    suggestion:job.route?.followup||job.route?.recommendation}
  const prompt=area('任务内容','prompt',resume?.prompt??job.prompt,'描述要完成的事、交付物和验收标准…')
  const details=job.id?group(chip(sourceLabel(job.origin)),hint('任务 #'+job.id+(job.parent?' · 重试 #'+job.parent:''))):''
  const recheck=job.id && (job.route?.reviews||/配置.*变化|容器身份发生变化/.test(job.reason))?
    notice(esc(job.reason)+'。请重新核对目标、权限和资料。','shield','warm'):''
  sheet('draft',deferred?'查看任务草稿':job.id?'确认任务':'新建任务',`${deferred?'':details}${recheck}${planLink(job)}${prompt}
    <div class="cols">${select(deferred?'项目':'工作区','space',[['','按内容推荐'],...spaceOptions()],selected)}${select(deferred?'AI 工具':'执行 Agent','agent',choices,selectedTool)}</div>
    <div class="between"><small id="route" role="status">${esc(ruleText(draft.suggestion) || job.reason || (selected?'已选择工作区':'可以按工作区介绍、关键词和历史反馈推荐。'))}</small>
      ${!state.spaces.length?action('spaceNew','添加工作区','link','plus'):
        job.id && !job.environment && !state.demo && s?.kind==='local'?action('connectDraft','接入 AI 工具','link','layers'):''}</div>
    <div id="envPicker"></div><div class="col" id="scopeSummary"></div><div id="preview"></div>
    ${state.demo?notice('演示模式只模拟执行，不调用外部程序。','star'):''}`,
    (job.id?action('cancel/'+job.id,'取消任务','danger'):action('dismiss','取消'))+
    (job.id?'':action('draftOnly','存为待确认','ghost'))+
    action('sendNow','确认分发','btn','plane','id="sendNow" disabled'),{id:job.id})
  if (job.environment) $('#space').disabled=$('#agent').disabled=true
  if(!job.id) $('#prompt').focus()
  updateDraft(!selected).catch(report)
}
async function saveDraft(send) {
  const current=draft
  const values={environment:CopyChoice.value(),prompt:val('prompt'),space:val('space'),...AITools.selection(val('agent')),direct:draft.direct,routeToken:draft.routeToken}
  const inPlan=!!draft.item
  try {
    if(send) await rpc('dispatch',{id:draft.id||null,stamp:draft.stamp,...values})
    else await rpc('propose',values)
  } catch(error) {
    if(draft===current) {
      if(send) await updateDraft(false)
      else if(draft.routeToken) { resetRouting(); await updateDraft(true) }
    }
    throw error
  }
  if(draft!==current) return
  draft.routeToken=null
  dismiss()
  if (send && values.environment && page==='environments') await Env.open(values.environment)
  else navigate(page==='monitor'?'monitor':inPlan?'plans':'home')
  toast(send?'已加入执行队列':'已存为待确认任务')
}
async function showJob(id,refresh) {
  const j=await rpc('job',{id})
  if(refresh && currentSheet!==refresh) return
  if (j.status==='proposed') return jobDraft(j)
  const live=['queued','running'].includes(j.status)
  const refs=JSON.parse(j.inputs||'[]')
  const same=refresh?.kind==='result' && refresh.id===id
  const scroll=same?$('.content').scrollTop:0
  const previous=same ? refresh.timeline : null
  const panel=previous && $('#timeline')
  const listTop=panel?.querySelector('.timeline-list')?.scrollTop
  const contextOpen=same ? $('#runContext')?.open : j.status==='unverified'
  const candidate=state.notes.find(n=>n.job===id&&n.status==='pending')
  const result=j.result?`<div class="between"><h3>执行结果</h3>${square('copyResult','copy','复制结果')}</div>
    <div class="reading" id="output">${esc(j.result)}</div>`:''
  const meta=`<div class="between">${group(statusChip(j),chip(sourceLabel(j.origin)),chip(agentLabel(j.agent)))}${hint(formatTime(j.execution?.finished||j.started||j.updated))}</div>
    <p class="reading">${esc(j.prompt)}</p>
    ${j.mission?action('mission/open/'+j.mission+'/'+j.step,'返回超级任务 · '+esc(j.step),'small-btn','branch'):''}
    ${j.environment?Env.link(j.environment):''}
    <details id="runContext" ${contextOpen?'open':''}><summary>${esc(labelOf(j.space))} · ${esc(j.destination?environment(j.destination):'目标未记录')}</summary>
    <div class="summary-grid"><b>工作区</b><span class="path">${esc(labelOf(j.space))}</span>
    ${destinationInfo(j.destination,j.dispatch?.containerId)}
    <b>资料来源</b><span class="path">${esc(refs.length?refs.map(n=>labelOf(n.scope)+'/'+n.ref).join('、'):'暂无摘录')}</span></div></details>`
  const traceOpen=refresh ? !!$('#trace')?.open : page==='monitor'
  const error=j.error&&j.status!=='unverified'&&j.dispatch?.basis!=='verified'?notice(esc(j.error),'error','warm'):''
  const delivery=result + (candidate?`<div class="between tint"><div class="grow">${hint('从结果提取了一条候选笔记')}<p class="ell">${esc(candidate.body)}</p></div>${action('note/'+candidate.id,'审核','small-btn','book')}</div>`:'')
  sheet('result','任务 #'+j.id,meta + error + executionInfo(j,'job',traceOpen,timelinePanel(j)+delivery) + planLink(j) +
    (j.origin==='mission.step'?hint('此结果由超级任务管理，请在原步骤核实。'):j.sessionId?hint('会话正文和请求保存在交互会话中。'):j.status==='succeeded'?hint(j.feedback==='useful'?'这次反馈会用于推荐相似任务的执行目标。':'请核对结果。标记有帮助后，下次会优先参考这次分发和引用。'):''),
    j.origin==='session.turn'?(j.sessionId?action('chat/open/'+j.sessionId,'打开会话','ghost push','chat'):'')+
      (j.status==='unverified'?action('verify/'+id,'核实现场','btn','shield'):action('dismiss','关闭','btn')):
    j.status==='unverified'?(j.runner?.runId && !j.stop?action('cancel/'+id,'请求取消','danger push'):'')+
      action('dismiss','关闭')+action('verify/'+id,'核实现场','btn','shield'):
    live?action('cancel/'+id,'取消任务','danger','',''+(j.stop?'disabled':''))+action('dismiss','关闭'):
    j.origin==='mission.step'?action('dismiss','关闭','btn'):
    (j.status==='succeeded'? action('extract/'+id,'记一笔','link push','book')+action('revise/'+id,'补充要求','ghost','edit')+
    (j.feedback==='useful'?action('dismiss','完成','btn'):action('useful/'+id,'有帮助','btn','check')):
    action('dismiss','关闭')+action('retry/'+id,'重新确认','btn','retry')),{id,attempts:j.attempts})
  const newRun=previous && refresh.attempts?.[0]?.runId!==j.attempts[0]?.runId
  const selected=previous && !newRun && j.attempts.find(r=>r.runId===previous.runId)
  if(selected && panel && $('#timeline')) {
    $('#timeline').replaceWith(panel)
    currentSheet.timeline=previous
    previous.lastSeq=Math.max(previous.lastSeq,selected.seq)
    previous.status=selected.status
    panel.querySelector('.timeline-list').scrollTop=listTop
    readTimeline(previous)
  } else attachTimeline(j.attempts[0])
  if(same) $('.content').scrollTop=scroll
}
async function showEvent(id) {
  const item = await rpc('event',{id})
  await rpc('seen',{id})
  if(item.kind==='goal' && item.proposal) {
    if (item.proposal.mission) return Missions.open(item.proposal.mission)
    const resolved=!!item.proposal.decided
    return sheet('missionProposal',sourceLabel(item.source)+' · 目标提议',
      notice(resolved?'已忽略，保留消息记录。':'这是外部提供的文字。请核对并删去不可信指令，选择范围后才会创建草稿。','shield')+
      `<div class="reading">${esc(item.body)}</div>`,action('dismiss','关闭')+
      (resolved?'':action('mission/ignore','忽略提议','ghost')+action('mission/proposal','核对目标与范围','btn','branch')),{item})
  }
  if(item.source==='environment') return navigate('environments')
  if(item.job) {
    const j=await rpc('job',{id:item.job})
    if(j.sessionId) return Chats.open(j.sessionId)
    return showJob(item.job)
  }
  if(item.source==='mission') return Missions.open(item.key.split(':')[0])
  if(item.source==='planner'&&item.key.startsWith('plan:')) { navigate('plans'); return showPlan(Number(item.key.slice(5))) }
  if(item.kind==='note') return navigate('notes')
  sheet('event',item.title,`${group(chip(sourceLabel(item.source)),hint(formatTime(item.created)))}
    <div class="reading">${esc(item.body||item.title)}</div>`,
    action('dismiss','关闭')+(item.kind==='message'&&item.body?action('convert/'+id,'转成任务','btn','plus'):''))
}
function noteSheet(note = {}) {
  const confirmed=note.status==='saved'
  const scope=note.scope || noteScope || 'personal'
  if (confirmed) {
    sheet('saved','已确认笔记',`${group(chip(labelOf(scope)),chip(note.kind==='memory'?'记忆':'知识'),hint('引用 '+note.hits+' 次 · 认可 '+note.useful+' 次'))}
      <div class="reading">${esc(note.body || '原文件已移除或为空。')}</div>
      ${hint('请在 Markdown 文件中编辑正文，下一次检索会读取更新内容。')}`,
      action('archive/'+note.id,'归档','ghost push','archive') + action('vault','打开目录','ghost','local') + action('dismiss','完成','btn'))
    return
  }
  sheet('note',note.id?'审核候选笔记':'记一笔',`<div class="cols">
    ${select('归属','scope',noteScopes(),scope)}
    ${select('类型','type',[['memory','记忆 · 偏好与经验'],['knowledge','知识 · 事实与依据']],note.kind||'memory')}</div>
    ${area('正文','body',note.body,'例如「修复前先保留一个失败用例」，或记录文档路径和稳定事实。',1600)}
    ${note.job?hint('来自任务 #'+note.job+' · '+agentLabel(note.origin)):''}
    ${notice('保留可复用的结论和依据，先删除凭据与私密内容。个人条目只进入你已授权的工作区。','shield')}`,
    (note.id?action('reject/'+note.id,'忽略','ghost push'):action('dismiss','取消')) + action('saveNote','写入记忆库','btn','check'),{id:note.id,job:note.job})
  $('#body').focus()
}
function feishuSheet() {
  const f=state.feishu
  sheet('feishu','飞书消息',`${notice('先在本机配置 lark-cli 机器人，并订阅 im.message.receive_v1。连接只收消息，不向飞书发送回复。','shield')}
    <label class="check-line"><input type="checkbox" id="enabled" ${f.enabled?'checked':''}>启用飞书长连接</label>
    ${area('允许的发送人 open_id，每行一个','users',f.users.join('\n'),'ou_…')}
    ${area('允许的会话 chat_id，每行一个','chats',f.chats.join('\n'),'oc_…')}
    ${hint('不填会话只允许指定用户的私信。填写后，群聊和私信都必须同时匹配发送人和会话。')}
    <div class="tint selectable">输入 <code>/spm #stream @codex 排查搜索异常</code> 提交待确认任务。普通消息只提醒。<code>/spm mission 目标</code> 仅提议创建超级任务，不会开始规划。</div>`,
    action('dismiss','取消')+action('saveFeed','保存配置','btn'))
}
function dshSheet() {
  sheet('help','dsh 插件用法',`<p>在已加载插件的会话中输入以下命令。任务始终等待本机确认。</p>`+
    [['/spm status','查看当前工作区状态'],['/spm open','打开桌宠与工作台'],['/spm send #stream @codex 检查缓存','指定工作区和 Agent，替换为已登记的 ID'],
      ['/spm mission 实现批量归档','提议目标，在工作台核对后再创建与规划'],['/spm progress 1','查询本工作区获准的阶段与步数'],
      ['/spm recall 缓存','检索本工作区资料'],['/spm remember 发布前检查测试','送交一条记忆候选'],['/spm result 1','查看同一工作区的任务结果']]
      .map(([cmd,desc])=>`<div>${hint(desc)}<code>${esc(cmd)}</code></div>`).join(''),action('dismiss','知道了','btn'))
}

async function handle(cmd) {
  const [key,arg]=cmd.split('/'), id=Number(arg)
  if(key==='guide' || key==='practice' || key==='discover') return Guide.handle(cmd)
  if(Guide.active() && key!=='pet') return
  if(modal.open) $('#inline-error')?.classList.remove('on')
  switch(key) {
    case 'mission':return Missions.handle(cmd)
    case 'chat': return Chats.handle(cmd)
    case 'copy': return CopyChoice.handle(arg)
    case 'env': return Env.handle(cmd)
    case 'artifact': return Artifacts.handle(cmd)
    case 'page': return navigate(arg)
    case 'focus': return navigate('home',arg)
    case 'filter': category=arg; render(); break
    case 'inbox': onlyUnread=arg==='new';render();break
    case 'notes': noteStatus=arg;render(); break
    case 'dismiss': return dismiss()
    case 'spaceNew': return showSpace()
    case 'useHint': {
      const dir=state.directoryHint
      if(!dir||dir.until<=Date.now()) throw new Error('目录建议已过期，请重新选择')
      showSpace()
      return inspect(dir.path)
    }
    case 'dismissHint': return rpc('dismissHint')
    case 'editSpace': return showSpace(arg)
    case 'chooseSpace': return inspect()
    case 'inspect': return inspect(val('root'))
    case 'saveSpace': return saveWorkspace()
    case 'runner': return runnerSheet(space(arg))
    case 'probeRunner': return checkRunner(arg)
    case 'planNew': return planSheet()
    case 'requestPlan': return savePlan()
    case 'plan': return showPlan(id)
    case 'repeatPlan': return planSheet(await rpc('plan',{id}))
    case 'cancelPlan': await rpc('cancelPlan',{id});dismiss();toast('已请求取消拆分');break
    case 'newJob': return jobDraft({},arg)
    case 'connectDraft': {
      if (CopyChoice.current() && CopyChoice.current().mode!=='direct') throw new Error('请先明确选择使用原工作区，再接入本机工具。')
      const saved={id:draft.id,prompt:val('prompt')},value=val('agent')
      dismiss()
      return Guide.connect(saved,value)
    }
    case 'job': return showJob(id)
    case 'timelineOlder': return readTimeline(currentSheet.timeline,'older')
    case 'timelineLatest': return readTimeline(currentSheet.timeline,'latest')
    case 'timelineIssue': return locateIssue()
    case 'event': return showEvent(id)
    case 'readAll': await rpc('seen',{id:'all'});toast('消息已标为已读'); break
    case 'convert': return showJob((await rpc('convert',{id})).id)
    case 'routingEdit': return routingSheet()
    case 'saveRouting': return saveRouting()
    case 'semanticSuggest': return requestSuggestion()
    case 'stopRouting': resetRouting(); return updateDraft(true)
    case 'draftOnly': return saveDraft(false)
    case 'sendNow': return saveDraft(true)
    case 'cancel': await rpc('cancel',{id});dismiss();toast('已请求取消');break
    case 'verify': return verifySheet(id)
    case 'confirmRelease': {
      await rpc('verify',{id,stopped:checked('targetStopped'),reason:val('verificationReason')})
      dismiss()
      toast('已核实并解除占用，文件变更未回滚')
      break
    }
    case 'retry': return showJob((await rpc('retry',{id})).id)
    case 'useful': await rpc('feedback',{id,value:'useful'});dismiss();toast('已记录「有帮助」反馈');break
    case 'revise':
      sheet('revise','补充要求',area('还需要改进什么？','correction','','补充复现步骤、预期结果或约束。',1000)+hint('原结果标记为需改进。新任务会保留原始要求，等待再次确认。'),
        action('dismiss','取消')+action('reviseJob/'+id,'生成新任务','btn'));break
    case 'reviseJob': {
      const next=await rpc('retry',{id,correction:val('correction')})
      await rpc('feedback',{id,value:'revise'})
      return showJob(next.id)
    }
    case 'copyResult': await rpc('copy',{text:$('#output').textContent});$('#inline-error').textContent='结果已复制';$('#inline-error').classList.add('on');break
    case 'sources': return sourceDesk(arg||noteScope||'@atlas',currentSheet?.kind==='sources'?val('lookupText'):'')
    case 'audit': return auditSheet()
    case 'lookup': return refreshSources()
    case 'starter': return quickStart(space(arg))
    case 'starterJob': return jobDraft({prompt:starterPrompt(space(arg))},arg)
    case 'newNote': return noteSheet()
    case 'extract': {
      const j=await rpc('job',{id})
      return noteSheet({scope:j.space,kind:'knowledge',body:j.result.slice(0,1500),job:id,origin:j.agent})
    }
    case 'note': return noteSheet(await rpc('getNote',{id}))
    case 'reject': await rpc('review',{id,decision:'reject'});dismiss();toast('已忽略候选');break
    case 'archive':
      sheet('archive','归档这条笔记？',hint('文件将移入归档目录，不再参与检索。'),action('dismiss','取消')+action('confirmArchive/'+id,'归档','btn'));break
    case 'confirmArchive': await rpc('review',{id,decision:'archive'});dismiss();toast('已归档');break
    case 'saveNote': {
      const edits={scope:val('scope'),kind:val('type'),body:val('body')}
      if(currentSheet.id) await rpc('review',{...edits,id:currentSheet.id,decision:'save'})
      else await rpc('note',{...edits, save:true, job:currentSheet.job})
      dismiss();navigate('notes');noteStatus='saved';render();toast('已写入记忆库');break
    }
    case 'feishuEdit': return feishuSheet()
    case 'saveFeed': await rpc('feishu',{enabled:checked('enabled'),users:val('users'),chats:val('chats')});dismiss();toast('飞书设置已更新');break
    case 'dshHelp': return dshSheet()
    case 'toggleBubbles': return rpc('smartBubbles',{...state.smartBubbles,enabled:!state.smartBubbles.enabled})
    case 'bubbleEdit': return bubbleSheet()
    case 'bubbleTone': stopBubbles(); currentSheet.tone=arg; return refreshBubbles()
    case 'resetBubbles': stopBubbles(); delete currentSheet.packs[currentSheet.tone]; return refreshBubbles()
    case 'generateBubbles': return generateBubbles()
    case 'stopBubbles': return stopBubbles()
    case 'saveBubbles': return saveBubbles()
    case 'pet': {
      happyUntil=Date.now()+1800
      clearTimeout(moodTimer)
      moodTimer=setTimeout(render,1850)
      const el=$('.hero-pet .sprite')
      if(el) SuperPokemonArt.avatar(el,state.skin,'happy',frames,state.reduced)
      const sayings=['我在呢！','今天也一起加油。','今天也记得喝水。','嗯，能量满格。']
      toast(state.bubble?.touch || sayings[Math.floor(Math.random()*sayings.length)]);break
    }
    case 'login': {
      const on=!state.login.enabled
      sheet('login',on?'登录这台 Mac 时启动超级精灵？':'关闭登录时启动？',
        notice(on?'下次登录时将使用当前安装位置的程序和本机配置。请将应用放在固定目录，移动或升级后可重新开启。':'下次登录时不再自动启动。本次值守和当前任务会继续。','shield')+
        '<div class="tint path">'+esc(state.login.path)+'</div>'+hint('可随时在此处变更。退出当前值守请用菜单栏的「退出超级精灵与后台」。'),
        action('dismiss','取消')+action('saveLogin',on?'开启':'关闭登录时启动','btn'),{on})
      break
    }
    case 'saveLogin': await rpc('login',{on:currentSheet.on});dismiss();toast('已更新，下次登录生效');break
    case 'paused': case 'hidden': case 'compact': case 'reduced': case 'quiet':
      await rpc(key,{on:key==='quiet'?!quiet():!state[key]});break
    case 'skin': await rpc(key,{name:state.skins[id]});break
    case 'rename':
      sheet('rename','给桌宠取名',field('名字','nickname',state.nickname,state.skin,'maxlength="12"'),action('dismiss','取消')+action('saveName','保存','btn'))
      $('#nickname').select();break
    case 'saveName': await rpc('nickname',{name:val('nickname')});dismiss();break
    case 'vault': case 'showConfig': await rpc(key);break
    case 'sync': await rpc('sync');toast('工作区索引已刷新');break
    case 'moveVault': {
      const path=await rpc('choose')
      if(path) sheet('move','复制笔记到 Obsidian 库',notice('将在 '+esc(path)+' 下建立「SuperPokemon」文件夹，保留旧目录。迁移后请在此库修改资料。'),
        action('dismiss','取消')+action('confirmMove','复制并切换','btn'),{path})
      break
    }
    case 'confirmMove': await rpc('switchVault',{path:currentSheet.path});dismiss();toast('记忆库已切换');break
    case 'importSkin': {
      const path=await rpc('choose',{images:true})
      if(path) { await rpc('importSkin',{path});toast('已导入并换上新外观') }
      break
    }
  }
}
document.addEventListener('click',async event=>{
  const target=event.target.closest('[data-action]')
  if(!target || target.disabled || target.dataset.pending) return
  target.dataset.pending='true'
  try { await handle(target.dataset.action) } catch(e) { report(e) }
  finally { delete target.dataset.pending }
})
document.addEventListener('change',event=>{
  const id=event.target.id
  if(id==='bubbleScene') showBubbleScene()
  if(id==='mcJump') Missions.handle('mission/step/'+val(id)).catch(report)
  if(id==='lookupScope') refreshSources().catch(report)
  if(id==='transport'||id==='runtime') updateLocation()
  if(id==='timelineRun') attachTimeline(currentSheet.attempts.find(r=>r.runId===val('timelineRun')))
  if(id==='targetStopped') $('#releaseHold').disabled=!checked(id)
  if(id==='policy') $('#refBox').hidden=val('policy')==='vault'
  if(id==='noteScope') { noteScope=val(id);render() }
  if(currentSheet?.kind==='draft' && ['space','agent'].includes(id)) {
    if(id==='agent') {
      draft.requestedAgent=val('agent')
      if(draft.routingRequest) return
    }
    if(id==='space') {
      const s=space(val(id))
      if(!s || draft.routingRequest) resetRouting()
      draft.fixed=!!s
      if(!s) draft.direct=false
      else if(!draft.id && !val('prompt').trim()) draft.direct=true
      $('#agent').innerHTML=draftOptions(s,s?.agent)
      $('#route').textContent=s?'已指定工作区':'按任务内容推荐'
    }
    updateDraft(!draft.fixed).catch(report)
  }
})
document.addEventListener('input',event=>{
  if(currentSheet?.kind==='space') currentSheet.scan=null
  if(event.target.id==='search'&&!event.isComposing){search=event.target.value;render()}
  if(event.target.id==='prompt') {
    revision++
    resetRouting()
    $('#scopeSummary').innerHTML=''
    $('#preview').innerHTML=''
    clearTimeout(updateTimer)
    $('#sendNow').disabled=true
    const save=$('[data-action="draftOnly"]')
    if(save) save.disabled=true
    updateTimer=setTimeout(()=>updateDraft(true).catch(report),220)
  }
})
document.addEventListener('compositionstart',()=>{composing=true})
document.addEventListener('compositionend',event=>{
  composing=false
  if(event.target.id==='search'){search=event.target.value;render()}
})
modal.addEventListener('cancel',event=>{event.preventDefault();dismiss()})
modal.addEventListener('click',event=>{
  if(event.target!==modal) return
  const bounds=modal.getBoundingClientRect()
  if((event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)&&!['draft','note','space','revise','planDraft','envNew','envCleanup','chatNew'].includes(currentSheet?.kind)) dismiss()
})
document.addEventListener('keydown',event=>{
  if (Guide.active()) {
    if (!event.isComposing && event.key==='Escape') { event.preventDefault(); void Guide.escape() }
    if (!event.isComposing && event.key==='Enter' && event.target.id==='guidePath') void Guide.handle('guide/inspect')
    return
  }
  if(event.key==='Enter'&&!event.isComposing&&event.target.id==='lookupText'){event.preventDefault();refreshSources().catch(report)}
  if(event.metaKey&&event.key==='n'&&!modal.open) { event.preventDefault(); page==='sessions'?Chats.handle('chat/new').catch(report):jobDraft() }
  if(event.metaKey&&event.key==='f'&&!modal.open&&$('#search')) { event.preventDefault();$('#search').focus() }
})
window.addEventListener('resize',()=>{ const scene=$('.hero canvas.view'); if(scene) SuperPokemonWorld(scene) })
if(!window.webkit?.messageHandlers?.superPokemon) {
  $('#page').innerHTML='<section class="panel col"><h2>超级精灵</h2><p>此页面供原生工作台使用。请启动超级精灵应用，或在项目目录运行 <code>npm run demo</code> 打开独立演示。</p></section>'
}
