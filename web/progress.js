'use strict'
const Progress=(()=>{
  const periods={today:'今天',yesterday:'昨天',seven:'最近 7 天',week:'本周',lastWeek:'上周',custom:'自定义'}
  const filters={all:'全部记录',open:'尚未完成',suggestions:'建议下一步',confirm:'待确认',running:'进行中',blocked:'受阻与待核实',
    verify:'待验证',review:'待审查',completed:'期间已完成',returned:'结果待核对',testFailed:'受控测试失败',
    artifact:'待验收成果',unverified:'执行状态待核实',activity:'资料与活动',hidden:'已隐藏的建议'}
  const orders={recent:'最近更新优先',priority:'建议优先级',oldest:'较早记录优先',project:'按项目排列'}
  const types={job:'普通任务',mission:'超级任务',session:'交互会话',proposal:'目标提议',artifact:'独立成果',observation:'外部活动',note:'确认知识'}
  const tones={confirm:'warm',blocked:'bad',record:'bad',unverified:'bad',running:'sky',completed:'good',verify:'violet',review:'violet'}
  const btn=(key,title,cls='ghost',ic='',extra='')=>action('progress/'+key,title,cls,ic,extra)
  const base=()=>({scope:'all',period:'seven',view:'period',filter:'all',sort:'recent'})
  const selectedItems=new Map()
  let opts=base(),data,seq=0,history=[],projectOffset=0,byProject=false,homeState,homeKey,lastRequest,searchTimer
  const selected=()=>[...selectedItems.values()]
  const projects=()=>selectedItems.size?[...new Set(selected().flatMap(i=>i.spaces))]:
    opts.scope==='selected'?opts.spaces:opts.scope==='recent'?(data?.projects || []).map(p=>p.id):[]
  const titleOf=i=>i.title || types[i.kind]
  const scopeText=o=>o.scope==='selected'?o.spaces.length===1?labelOf(o.spaces[0]):o.spaces.length+' 个指定项目':
    o.scope==='recent'?'最近使用的项目':'全部项目'
  const periodText=o=>o.view==='current'?'全部当前待办':o.period==='custom'?o.from+' 至 '+o.to:periods[o.period]
  const stateChip=i=>chip(i.label,tones[i.state])
  const projectNames=i=>i.spaces.map(labelOf).join('、') || '尚未指定项目'
  const reference=i=>[types[i.kind],i.kind==='mission'?'v'+i.revision:i.job?'#'+i.job:'',
    i.position?'第 '+i.position+' 轮':'',i.attempts?'共 '+i.attempts+' 次尝试':'',i.simulated?'演示':''].filter(Boolean).join(' · ')
  function start(input={},cards=false) {
    opts={...base(),...input}
    if (opts.filter==='suggestions') opts.sort='priority'
    byProject=cards
    projectOffset=0
    history=[]
    data=null
    selectedItems.clear()
    navigate('progress')
  }
  function change(input={},reset=true) {
    opts={...opts,...input}
    if ('scope' in input && input.scope!=='selected') delete opts.spaces
    if (reset) {
      history=[];projectOffset=0
      if ('scope' in input || 'view' in input || 'period' in input) selectedItems.clear()
    }
    if (input.filter && input.filter!=='all') byProject=false
    return render()
  }

  function intent(local) {
    const o=local.options,query=['query','report'].includes(local.type)
    return `<section class="p-intent"><h3>${esc(local.title)}</h3>
      <p>${esc(local.clarify || (query?'按本机记录检索，不启动工具，不使用模型。':'先选择资料和分工，预览前不会启动工具。'))}</p>
      ${group(chip(scopeText(o)),query?chip(periodText(o)):'',o.filter!=='all'?chip(filters[o.filter],'sky'):'')}
      ${group(btn('intent',local.clarify?'核对查询范围':query?local.type==='report'?'预览报告':'查看进展':'确认涉及项目','btn',query?'activity':'branch'),
        btn('regular','按普通任务准备','link'))}</section>`
  }
  function fromIntent() {
    if (!draft?.intent || draft.intentPrompt!==val('prompt') || composing) throw Error('请等待输入和范围核对完成。')
    const {options:o,type,clarify}=draft.intent
    const avail=state.spaces.filter(p=>!draft.batch || draft.batch.includes(p.id))
    const go=input=>{
      if (type==='delivery' || type==='contract') return Collaboration.choose(type,input.spaces || [])
      start(input)
      if (type==='report') return reportPreview()
    }
    if (clarify) return ProjectChooser.open({available:avail,ids:o.spaces || [],message:clarify,
      done:spaces=>go({...o,scope:'selected',spaces})})
    return go(o)
  }

  function homeHTML(h) {
    const c=h.counts,task=h.attention[0],last=h.recent.find(i=>i.key!==task?.key) || (!task?h.recent[0]:null)
    const counts=[['confirm','需要确认'],['running','进行中'],['blocked','遇到问题'],['verify','待验证'],['review','待审查']]
    const line=(i,k,label)=>i?`<button class="p-home-item" data-action="progress/home/${k}">
      <span>${esc(label)}</span><b class="ell">${esc(titleOf(i))}</b>${stateChip(i)}${icon('next',14)}</button>`:''
    return `<section class="p-home panel"><div class="between"><h2>工作概览</h2>${btn('view','查看全部','link','next')}</div>
      ${!task && !last && !c.all?`<div class="between">${hint('还没有近期工作记录。可按项目查看登记资料，或授权一次本机 Git 检查。')}${btn('cards','按项目查看','small-btn')}</div>`:
        `<div class="p-home-counts">${counts.map(([k,label])=>btn('current/'+k,label+' <strong>'+c[k]+'</strong>','p-count')).join('')}</div>
        ${line(task,'next','建议下一步')}${line(last,'last','最近进展')}`}
      </section>`
  }
  function home(force=false) {
    const el=$('#workOverview')
    if (!el) return
    if (homeState) el.innerHTML=homeHTML(homeState)
    if (!force && homeKey===viewKey && homeState) return
    homeKey=viewKey
    const request=lastRequest=rpc('progressHome')
    request.then(h=>{
      if (lastRequest!==request) return
      homeState=h
      if ($('#workOverview')) $('#workOverview').innerHTML=homeHTML(h)
    }).catch(e=>{
      homeKey=null
      if (el.isConnected) el.innerHTML=btn('view','打开工作概览','ghost','activity')+hint(e.message)
    })
  }

  function rangeControls(o,prefix='p') {
    return `<div class="p-range">${select('日期',prefix+'Period',Object.entries(periods),o.period)}
      <div class="p-dates" id="${prefix}Dates" ${o.period==='custom'?'':'hidden'}>
      ${field('开始',prefix+'From',o.from || data?.range?.from || '','','type="date"')}
      ${field('结束',prefix+'To',o.to || data?.range?.to || '','','type="date"')}</div></div>`
  }
  function toolbar(d,cold) {
    const c=d.counts,current=d.view==='current'
    const primary=['all','suggestions','confirm','running','blocked','verify','review',...current?[]:['completed']]
    const pick=opts.scope==='selected'?'selected':'choose'
    const scopeOptions=[['all','全部项目'],['recent','最近使用的项目'],[pick,pick==='selected'?scopeText(opts):'选择一个或多个项目…']]
    return `<section class="p-tools">
      <div class="between"><div class="p-switch">${btn('period','期间进展',!current?'active':'')}${btn('current/all','全部当前待办',current?'active':'')}</div>
      ${cold?chip('仅本机资料'):btn('mode',byProject?'按事项查看':'按项目查看','link',byProject?'activity':'grid')}</div>
      <div class="p-tool-row"><div class="p-scope">${select('项目范围','pScope',scopeOptions,opts.scope)}
        ${square('progress/choose','edit','选择一个或多个项目')}</div>
      ${current?'':rangeControls(opts)}
      ${current || opts.period!=='custom'?field('查找记录','pSearch',opts.search || '','任务、项目编号或标题','type="search"'):
        btn('dates','应用日期','small-btn')}</div>
      <small class="p-period-label">${current?'含更早开始、目前仍需处理的事项。':'活动日期 '+d.range.from+' 至 '+d.range.to+' · 状态显示当前情况。'}
        ${d.projectCount} 个项目 · ${d.counts.work} 项工作 · 分类可重叠。</small>
      ${!byProject && !cold?`<div class="p-counts">${primary.map(k=>btn('filter/'+k,(k==='all'?'全部':k==='suggestions'?'建议':k==='blocked'?'问题':k==='completed'?'已完成':filters[k])+
        ' <span>'+c[k]+'</span>','p-count'+(opts.filter===k?' active':''))).join('')}</div>`:''}</section>`
  }
  function record(i,n) {
    const visible=i.suggestion && !i.hidden
    const description=visible?i.suggestion.reason:i.reason
    const pending=i.open && i.spaces.length>0 && i.kind!=='proposal'
    const info=[reference(i),projectNames(i),formatTime(i.at)].join(' · ')
    return `<article class="p-record" data-record="${esc(i.key)}">
      ${pending?`<label class="p-tick" title="选择事项"><input type="checkbox" aria-label="选择事项 ${n+1}" data-pick="${n}" ${selectedItems.has(i.key)?'checked':''}></label>`:
        `<span class="p-origin">${icon(i.kind==='mission'?'branch':i.kind==='session'?'chat':i.kind==='note'?'book':'document',16)}</span>`}
      <button class="p-entry grow" data-action="progress/detail/${n}">
        <span class="flex">${i.priority?icon('star',14):''}<b class="ell">${esc(titleOf(i))}</b>${stateChip(i)}</span>
        <small class="ell">${esc(info)}</small><span class="p-reason">${esc(description)}</span>
      </button><div class="p-actions">${btn('go/'+n,esc(visible?i.suggestion.action:'打开来源'),'small-btn')}
        ${btn('detail/'+n,'依据与操作','link')}</div></article>`
  }
  function projectCard(p) {
    const c=p.counts
    const counts=[['completed','完成'],['running','进行中'],['confirm','待确认'],['blocked','受阻'],['verify','待验证'],['review','待审查']]
    return `<section class="p-project panel"><div class="between"><h3 class="ell">${esc(p.label)}</h3>${chip(p.id)}</div>
      <p class="p-summary">${esc(p.summary || '尚未填写项目职责')}</p>
      ${hint([p.last?'最近线索 '+formatTime(p.last):'暂无活动时间',p.tools.length?'本期记录工具 '+p.tools.map(agentLabel).join('、'):''].filter(Boolean).join(' · '))}
      ${p.latest?`<div class="p-latest"><span class="ell">${esc(p.latest.title)}</span>${chip(p.latest.label)}</div>`:''}
      ${c.work?`<div class="p-project-counts">${counts.filter(([k])=>c[k]).map(([k,name])=>
        btn('project/'+p.id+'/'+k,name+' '+c[k],'link')).join('')}</div>`:''}
      ${p.explanation?`<div class="p-hint">${esc(p.explanation)}</div>`:''}
      <div class="group">${btn('project/'+p.id,'查记录','small-btn')}${p.local?btn('git/'+p.id,'检查 Git','link'):''}
        ${btn('analysis/'+p.id,'准备分析','link')}</div></section>`
  }
  function selection() {
    return selectedItems.size?`<div class="p-selectbar between">${hint('已选 '+selectedItems.size+' 项')}
      ${group(btn('clear','清空','link'),btn('organize','组织为超级任务','small-btn','branch'))}</div>`:''
  }
  function html(d) {
    const cold=!d.counts.all && d.view==='period' && !opts.search
    const cards=byProject || cold
    const options=Object.entries(filters).filter(([k])=>!(d.view==='current' && ['completed','activity','returned'].includes(k)))
    const noData=empty(!d.projectCount && opts.scope==='recent'?'还没有最近使用记录':'这段时间没有足够信息',
      '登记项目不会导入历史正文。没有本地记录，也可能因为时间不在所选范围。',btn('allProjects','查看全部已登记项目','ghost'))
    const exercise=state.demo?`<div class="p-intent"><div class="between"><h2>订单接口变了，哪两端要跟进？</h2>
      ${btn('exercise','练习三项目协作','btn','branch')}</div>
      ${hint('只在演示库载入订单服务、运营后台和移动端。亲自选段交接，再安排模拟修改、测试和审查。退出演示后台后清理。')}</div>`:''
    return `<div id="pOverview">${exercise}${toolbar(d,cold)}
      ${cards?`<div class="between"><h2>各项目概览</h2>${hint(d.projectCount?'第 '+(projectOffset+1)+' – '+(projectOffset+d.projects.length)+' 个项目':'暂无项目')}</div>
        ${!d.projects.length?noData:`<div class="p-grid">${d.projects.map(projectCard).join('')}</div>`}
        <div class="group">${projectOffset?btn('projectsPrev','上一页'):''}${projectOffset+d.projects.length<d.projectCount?btn('projectsNext','下一页'):''}</div>`:
      `<div class="p-list-head between"><h2>${d.view==='current'?'当前待办':'活动记录'} <small>${d.total} 项</small></h2><div class="group">
        ${select('筛选','pFilter',options.map(([k,v])=>[k,v+' '+d.counts[k]]),opts.filter)}
        ${select('排序','pOrder',Object.entries(orders),opts.sort)}</div></div>
        <div id="pChosen">${selection()}</div>
        ${d.items.length?`<div class="rows p-rows">${d.items.map(record).join('')}</div>`:
          empty('没有匹配的事项','可切换日期和筛选条件，或按项目查看当前已知资料。',btn('reset','清除筛选','ghost'))}
        ${d.total?`<div class="between p-pager">${hint('第 '+(d.offset+1)+' – '+(d.offset+d.items.length)+' 项，共 '+d.total+' 项')}
          ${group(history.length?btn('prev','上一页'):'',d.next?btn('next','下一页'):'')}</div>`:''}`}
      <small class="p-source">根据本机保留的工作记录整理。暂不读取历史会话正文、远端节点和项目文件。</small></div>`
  }
  async function render() {
    if (page!=='progress' || composing && document.activeElement?.id==='pSearch') return
    const tick=++seq
    if (!state.spaces.length && !state.jobs.length) {
      $('#page').innerHTML=empty('从一个项目开始','登记项目后就能在这里核对资料和工作记录。',action('guide/project','打开我的项目','btn','local'))
      return
    }
    if (!$('#pOverview')) $('#page').innerHTML=hint('正在读取本机工作记录…')
    try {
      const d=await rpc('progressQuery',{...opts,cursor:history.at(-1),projectOffset,limit:18})
      if (page!=='progress' || tick!==seq || (composing && document.activeElement?.id==='pSearch')) return
      if (d.reset) history=[]
      if (projectOffset && !d.projects.length) {projectOffset=0;return render()}
      data=d
      const scroll=$('#main').scrollTop,focus=document.activeElement
      const search=focus?.id==='pSearch',start=focus?.selectionStart,end=focus?.selectionEnd
      if (search && val('pSearch')!==(opts.search || '')) return
      for (const i of d.items) if (selectedItems.has(i.key)) {
        if (i.open) selectedItems.set(i.key,i)
        else selectedItems.delete(i.key)
      }
      $('#page').innerHTML=html(d)
      if (search && $('#pSearch')) {
        $('#pSearch').focus({preventScroll:true});$('#pSearch').setSelectionRange(start,end)
      }
      $('#main').scrollTop=scroll
    } catch (error) {
      if (tick===seq && page==='progress') {
        if (!$('#pOverview')) $('#page').innerHTML=empty('无法查看记录',esc(error.message),btn('reset','重置范围'))
        else report(error)
      }
    }
  }


  function follow(i,f) {
    if (f?.artifact && f.environment) return Env.open(f.environment,f.artifact)
    if (f?.session && f.position) return Chats.open(f.session,f.position)
    if (i.kind==='mission') return Missions.open(i.id,f?.revision && f.revision!==i.revision?undefined:f?.step || i.step)
    if (i.kind==='session') return Chats.open(i.id,i.position)
    if (i.kind==='proposal') return showEvent(Number(i.id))
    if (i.kind==='note') return handleNote(i.id)
    if (i.kind==='artifact') return Env.open(i.environment)
    if (i.kind==='observation') {
      return sheet('observation','本机观察记录',group(chip('dsh'),hint(projectNames(i)))+
        hint(i.at?formatTime(i.at):'仅保留最近活动时间')+
        notice('保留的是观察游标，不能据此判断交付或时长。不会自动访问外部会话。','shield'),
        action('dismiss','关闭')+btn('analysis/'+i.spaces[0],'准备项目分析','btn'))
    }
    return showJob(f?.job || i.job)
  }
  async function handleNote(id) {
    const note=await rpc('getNote',{id})
    return noteSheet(note)
  }
  function fact(f,n) {
    const refs=[f.space?labelOf(f.space):'',f.step?'步骤 '+f.step:'',f.ordinal?'第 '+f.ordinal+' 次':'',
      f.version && f.revision!==f.version?'沿用 v'+f.version:'',f.job?'任务 #'+f.job:'',f.position?'轮次 '+f.position:'',
      f.runNumber?'执行 '+f.runNumber:'',f.seq?'事件 '+f.seq:'',f.eventSeq?'时间线 '+f.eventSeq:'',
      f.artifact?(f.kind==='executionArchive'?'快照 ':'成果 ')+f.artifact.slice(0,8):'',f.digest?'摘要 '+f.digest.slice(0,12):'',
      ...(f.inputs || []).map(id=>'输入成果 '+id.slice(0,8))].filter(Boolean)
    return `<button class="p-fact" data-action="progress/fact/${n}">
      <span class="grow"><small>${esc(formatTime(f.at))}</small><b>${esc(f.text)}</b>${hint(refs.join(' · '))}</span>${icon('next',14)}</button>`
  }
  function detail(i) {
    const project=i.spaces.length===1?i.spaces[0]:''
    const ordinary=i.kind==='job' && !i.environment
    const supervised=['unverified','record','running'].includes(i.state) || i.inFlight
    const actionable=project && !supervised && !['observation','note','proposal'].includes(i.kind)
    const next=i.suggestion && !i.hidden?i.suggestion.reason:i.reason
    const review=ordinary && i.status==='succeeded' && space(project)?.kind==='local' && !state.demo && !i.simulated
    sheet('progressDetail','进展与依据',`<article class="p-detail">
      ${group(stateChip(i),chip(reference(i)),hint(projectNames(i)))}
      <h2>${esc(titleOf(i))}</h2>${notice(esc(next),'activity',i.state==='blocked'?'warm':'')}
      ${i.partial?hint('仅显示所选项目的记录。打开原目标可在本机查看完整授权范围。'):''}
      ${i.needsVerify || i.needsReview?group(i.needsVerify?chip('尚无本版受控测试通过依据','violet'):'',
        i.needsReview?chip('尚无本版独立审查通过依据','violet'):''):''}
      ${i.reportedFailure?hint('工具报告测试命令失败，尚未核实受控程序结果。'):''}
      ${hint('当前状态更新于 '+formatTime(i.currentAt)+' · '+(opts.view==='current'?'显示现有记录':'以下依据限所选日期'))}
      <div class="p-facts">${i.facts.map(fact).join('')}</div>
      ${i.moreFacts?hint('其余 '+i.moreFacts+' 条依据请在原记录查看。'):''}
      <div class="group">${i.canConfirm?btn('check/'+i.job,i.completedAt?'查看人工核对记录':'核对本次要求','small-btn','check'):''}
      ${actionable && i.needsVerify?btn('task/verify','准备验证任务','small-btn','shield'):''}
      ${actionable && review?btn('review','交给其他工具独立复核','small-btn','branch'):''}
      ${actionable && i.state!=='cancelled'?btn('task/work','准备普通任务','small-btn','plus'):''}
      ${i.environment?btn('environment','查看副本与成果','small-btn','layers'):''}
      ${i.open && !supervised && i.spaces.length?btn('plan','编排超级任务','small-btn','branch'):''}</div>
      ${i.open?`<section class="p-pref"><div class="between"><h3>我的安排</h3>
        ${btn('choice/'+(i.priority?'unpin':'pin'),i.priority?'取消置顶':'优先处理','link','star')}</div>
        ${i.hidden?group(hint(i.until?'已延后至 '+formatTime(i.until):'这条建议已隐藏，状态改变后重新判断。'),
        btn('choice/restore','恢复建议','small-btn')):i.suggestion?group(btn('choice/dismiss','忽略 1 小时','link'),
        btn('choice/later','明天再看','link'),btn('choice/never','不再推荐这条','link')):''}
        ${hint('只改变本机建议的顺序或显示，不批准执行。')}</section>`:''}</article>`,
        action('dismiss','关闭')+btn('source',i.kind==='session'?'回到原会话':i.draft?'继续草稿':i.kind==='mission'?'打开原目标':
          i.state==='blocked'?'查看原因与恢复选项':i.state==='confirm'?'立即处理':'打开原始记录','btn','next'),{item:i})
  }
  async function checkJob(job) {
    const dialog=currentSheet
    const proof=await rpc('progressConfirm',{job})
    if (dialog!==currentSheet) return
    sheet('progressCheck',proof.confirmed?'本次要求已核对':'确认是否满足本次要求',
      group(chip('任务 #'+job),hint(labelOf(proof.space)))+
      `<h3>本次要求</h3><p class="reading">${esc(proof.prompt)}</p>
       <h3>工具返回的结果</h3><div class="reading p-outcome">${esc(proof.result)}</div>`+
      notice('这项决定会影响个人工作概览和报告，不改变执行状态、评价、测试、独立审查、成果验收或发布记录。','shield')+
      (proof.confirmed?'':`<label class="group"><input type="checkbox" id="pConfirmed">我已查看结果并核对本次要求</label>`),
      action('job/'+job,'返回原任务','link push')+action('dismiss','取消')+btn('checked',proof.confirmed?'撤回核对':'记为已完成','btn'),{proof})
  }
  function refresh() {
    homeKey=null
    if (page==='progress') return render()
    home(true)
  }
  async function gitPreview(id) {
    const dialog=currentSheet
    const access=await rpc('progressGitPreview',{space:id})
    if (dialog!==currentSheet) return
    sheet('gitConsent','检查一次本机 Git',group(chip(labelOf(id)),hint('两分钟内有效'))+
      `<p class="reading">${esc(access.root)}</p>`+
      notice('只检查这一个普通本机仓库的当前工作区状态和最近 12 条本地提交，包括相对文件名、提交编号、时间与标题。结果只在本次窗口展示。','shield')+
      hint('可能读取未提交文件来判断差异。不会读取外部会话、查询远端、拉取、推送、运行项目脚本或修改索引。未检查发布状态。'),
      action('dismiss','取消')+btn('gitOnce','允许这一次检查','btn','shield'),{access})
  }
  async function gitOnce() {
    const dialog=currentSheet,{space,token}=dialog.access
    const r=await rpc('progressGitInspect',{space,token,confirmed:true})
    if (dialog!==currentSheet) return
    const c=r.counts
    sheet('gitResult',labelOf(space)+' · 本机 Git',
      group(chip('单次检查'),hint(formatTime(r.checked)))+notice('发布状态'+esc(r.release)+'。提交和本地修改均不代表功能已交付。','shield')+
      `<section class="p-detail"><h3>当前工作区 · ${c.total} 项</h3>
      ${hint('已暂存 '+c.staged+' · 未暂存 '+c.unstaged+' · 未跟踪 '+c.untracked+' · 冲突 '+c.conflicts+' · 忽略子模块')}
      ${r.paths.length?`<pre class="p-git">${esc(r.paths.map(p=>p.code+'  '+p.name).join('\n'))}</pre>`:hint('未检测到工作区变化。')}
      ${c.total>r.paths.length?hint('仅列出前 '+r.paths.length+' 项。'):''}
      <h3>最近本地提交</h3>${r.commits.map(row=>`<div>${hint(row.hash.slice(0,10)+' · '+formatTime(row.at))}<p>${esc(row.subject)}</p></div>`).join('') || hint('还没有本地提交。')}</section>`,
      action('dismiss','关闭')+btn('analysis/'+space,'另行准备分析','ghost','plus'))
  }


  function customDates(prefix) {
    const period=val(prefix+'Period')
    if (period!=='custom') return {period}
    const from=val(prefix+'From'),to=val(prefix+'To')
    if (!from || !to || to<from) throw Error('请选择有效的起止日期。')
    return {period,from,to}
  }
  async function reportPreview(input={...opts,view:'period',share:false}) {
    const dialog=currentSheet
    const req={...input,view:'period',filter:'all',search:''}
    const result=await rpc('progressReport',req)
    if (dialog!==currentSheet) return
    showReport(result,req)
  }
  function showReport(result,req,markdown=result.markdown) {
    const {share,range,sources}=result
    const timeline=rangeControls({...req,...range},'pr')
    sheet('progressReport',share?'分享版 · 导出前核对':'个人工作报告',
      `<div class="p-report"><div class="between">${group(chip(scopeText(req)),hint(result.projectCount+' 个项目'),btn('reportScope','调整项目','link','edit'))}
      ${btn(share?'personal':'share',share?'返回个人版':'生成分享版','small-btn','shield')}</div>
      <div class="p-tool-row">${timeline}${btn('rebuild','更新报告','small-btn')}</div>
      ${share?notice('已按项目编号整理，只保留结构化结论。请再次检查敏感内容。','shield'):
        notice('个人版包含标题与来源。分享前可排除项目、生成分享版，再编辑要保留的内容。','shield','warm')}
      <label>Markdown · 可直接删改，重新生成会替换本次编辑
        <textarea id="pMarkdown" maxlength="400000" spellcheck="false">${esc(markdown)}</textarea></label>
      ${sources.length?`<details><summary>核对本地来源 · ${sources.length} 项</summary><div class="p-facts">${sources.map((i,n)=>
        `<button class="p-fact" data-action="progress/reportSource/${n}"><span class="grow">${hint(i.label)}
          <b class="ell">${esc(titleOf(i))}</b></span>${icon('next',14)}</button>`).join('')}</div></details>`:''}
      ${hint('仅导出编辑框内的内容。不会发送消息或上传文件。')}</div>`,
      action('dismiss','关闭','link push')+btn('copy','复制 Markdown','ghost','copy')+
      btn('save','导出到本机','btn','download'),{result,req})
    if (!share && !result.projectCount) $('[data-action="progress/share"]').disabled=true
    const invalidate=()=>{
      for (const key of ['copy','save']) $('[data-action="progress/'+key+'"]').disabled=true
      $('#prDates').hidden=val('prPeriod')!=='custom'
    }
    for (const el of $$('.p-report .p-range select, .p-report .p-range input')) el.addEventListener('change',invalidate)
  }
  function reportOptions() {
    const {result,req}=currentSheet
    // Pin the personal preview's actual scope for edits and sharing, even
    // when a new workspace is registered or moves into the recent list.
    const scope=result.scopeIds?.length?{scope:'selected',spaces:result.scopeIds}:{}
    return {...req,...scope,...customDates('pr')}
  }
  function reportScope() {
    const {result,req}=currentSheet
    const markdown=val('pMarkdown')
    const input=reportOptions()
    const ids=input.spaces || []
    ProjectChooser.open({ids,title:'选择要列入报告的项目',message:'取消勾选即可移除该项目。分享版会排除只选了一部分项目的联合目标。',
      done:spaces=>reportPreview({...input,scope:'selected',spaces}),back:()=>showReport(result,req,markdown)})
  }
  async function exportText(copy) {
    const text=val('pMarkdown')
    if (!text.trim()) throw Error('请先检查要导出的内容。')
    if (copy) {
      if (!await rpc('copy',{text})) throw Error('无法复制，请重试或导出到本机。')
      toast('已复制编辑框内的 Markdown')
      return
    }
    const ok=await rpc('saveProgressReport',{text,confirmed:true})
    if (ok===false) throw Error('保存失败，请选择本机新文件名并核实写入权限。')
    if (ok) toast('已保存 Markdown 文件')
  }
  async function prepare(i,mode) {
    const id=i.spaces[0]
    if (!id || i.spaces.length!==1) throw Error('请先指定项目。')
    const prompt=mode==='verify'?'请只读核对变更依据，列出尚未验证的行为、对应测试和需要单独授权的验证步骤。不要改动文件或运行命令。':
      '请根据本项目要求继续检查，列出待处理事项和证据。'
    if (i.kind==='job' && i.status==='succeeded' && !i.environment) {
      const dialog=currentSheet
      const j=await rpc('job',{id:i.job})
      if (dialog!==currentSheet) return
      if (j.space!==id || j.status!=='succeeded' || j.environment) throw Error('原任务已变化，请重新核对。')
      return followupSheet(j,true,prompt)
    }
    // An independent copy or joint goal is not material for a workspace
    // prompt. Ask for this project's instructions, with no inherited text.
    sheet('progressNext','准备本项目任务',group(chip(labelOf(id)),hint(reference(i)))+
      notice('仅将下面的新要求带入本项目草稿。未复制其他项目、会话或副本内容。要测试已归档版本，请从原目标安排受控验证。','shield')+
      area('要核对的功能、文件或要求','pBrief','','仅填写本项目的内容…',1600),
      btn('backDetail','返回','link push')+action('dismiss','取消')+btn('taskPreview','检查草稿','btn'),{item:i,project:id,prompt})
  }
  async function handle(cmd) {
    const [,key,arg,more]=cmd.split('/')
    const i=currentSheet?.item
    switch (key) {
      case 'exercise': {
        if (!state.demo) return
        const ids=await rpc('progressDemo')
        if (page==='progress' && !modal.open) Collaboration.choose('contract',ids)
        return
      }
      case 'intent':return fromIntent()
      case 'regular':draft.asTask=val('prompt');draft.intent=null;return updateDraft(true)
      case 'view':return start()
      case 'cards':case 'allProjects':return start({},true)
      case 'home':return follow(arg==='next'?homeState.attention[0]:homeState.recent.find(a=>a.key!==homeState.attention[0]?.key))
      case 'period':return change({view:'period',filter:'all',sort:'recent'})
      case 'current':return page==='progress'?change({view:'current',filter:arg || 'all',sort:'priority'}):
        start({view:'current',filter:arg || 'all',sort:'priority'})
      case 'filter':return change({filter:arg,sort:arg==='suggestions'?'priority':opts.sort})
      case 'reset':return start()
      case 'dates':return change(customDates('p'))
      case 'mode':byProject=!byProject;return change({filter:'all',search:''})
      case 'choose':return ProjectChooser.open({ids:projects(),done:spaces=>{
        dismiss();return change({scope:'selected',spaces})
      }})
      case 'project':byProject=false;return change({scope:'selected',spaces:[arg],filter:more || 'all',search:''})
      case 'prev':history.pop();$('#main').scrollTop=0;return render()
      case 'next':if (data.next) history.push(data.next);$('#main').scrollTop=0;return render()
      case 'projectsNext':projectOffset+=6;$('#main').scrollTop=0;return render()
      case 'projectsPrev':projectOffset=Math.max(0,projectOffset-6);$('#main').scrollTop=0;return render()
      case 'clear':selectedItems.clear();return render()
      case 'organize':return Collaboration.start(projects(),selected())
      case 'plan':return Collaboration.start(i.spaces,[i])
      case 'go':return follow(data.items[Number(arg)])
      case 'detail':return detail(data.items[Number(arg)])
      case 'fact':return follow(i,i.facts[Number(arg)])
      case 'source':return follow(i)
      case 'review':return HarnessUI.handle('harness/transfer/'+i.job)
      case 'task':return prepare(i,arg)
      case 'backDetail':return detail(i)
      case 'taskPreview': {
        const brief=val('pBrief').trim()
        if (!brief) throw Error('请先写下本项目要求。')
        const prompt=currentSheet.prompt+'\n'+brief
        return jobDraft({prompt,asTask:prompt},currentSheet.project)
      }
      case 'environment':return Env.open(i.environment)
      case 'analysis': {
        const prompt='只读查看项目说明与当前实现，列出项目职责、可核对的进展和证据不足的事项。不要改动文件。'
        return jobDraft({prompt,asTask:prompt},arg)
      }
      case 'choice':
        await rpc('progressChoice',{options:opts,key:i.key,condition:i.condition,decision:arg})
        dismiss();return refresh()
      case 'check':return checkJob(Number(arg))
      case 'checked': {
        const {proof}=currentSheet
        if (!proof.confirmed && !checked('pConfirmed')) throw Error('请先查看结果并勾选核对。')
        await rpc('progressConfirm',{job:proof.job,seal:proof.seal,decision:proof.confirmed?'undo':'accept'})
        dismiss();toast(proof.confirmed?'已撤回本次核对':'已记入本机工作报告')
        return refresh()
      }
      case 'report':return reportPreview()
      case 'reportScope':return reportScope()
      case 'reportSource':return follow(currentSheet.result.sources[Number(arg)])
      case 'share':case 'personal':return reportPreview({...reportOptions(),share:key==='share'})
      case 'rebuild':return reportPreview(reportOptions())
      case 'save':case 'copy':return exportText(key==='copy')
      case 'git':return gitPreview(arg)
      case 'gitOnce':return gitOnce()
    }
  }
  document.addEventListener('change',e=>{
    if (page!=='progress' || modal.open) return
    const el=e.target,value=el.value
    if (el.id==='pScope') {
      if (value==='choose') {el.value=opts.scope;ProjectChooser.open({done:spaces=>{dismiss();change({scope:'selected',spaces})}})}
      else change({scope:value})
    }
    if (el.id==='pPeriod') {
      if (value==='custom') change({period:value,from:data.range.from,to:data.range.to,search:''})
      else change({period:value})
    }
    if (el.id==='pFilter') change({filter:value,sort:value==='suggestions'?'priority':opts.sort})
    if (el.id==='pOrder') change({sort:value})
    if (el.hasAttribute('data-pick')) {
      const row=data.items[Number(el.dataset.pick)]
      if (el.checked) selectedItems.set(row.key,row)
      else selectedItems.delete(row.key)
      $('#pChosen').innerHTML=selection()
    }
  })
  function searchChanged(e) {
    if (e.target.id!=='pSearch' || e.isComposing) return
    clearTimeout(searchTimer)
    const value=e.target.value
    searchTimer=setTimeout(()=>{if (page==='progress' && !composing && val('pSearch')===value) change({search:value})},160)
  }
  document.addEventListener('input',searchChanged)
  document.addEventListener('compositionend',searchChanged)
  return {render,home,handle,intent,projects,selected,start}
})()
