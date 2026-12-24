'use strict'
const MissionEditor=(()=>{
  const kinds={analysis:'分析',implementation:'开发',test:'受控测试',review:'只读审查',integration:'集成',summary:'汇总',approval:'人工决策',artifact:'引用已验收成果'}
  const modeNames={plan:'计划授权',step:'逐步确认',auto:'受限自主'}
  const lines=id=>val(id).split('\n').map(l=>l.trim()).filter(Boolean)
  const csv=id=>val(id).split(/[,，]/).map(l=>l.trim()).filter(Boolean)
  const selected=name=>$$('input[name="'+name+'"]:checked').map(x=>x.value)
  const mbtn=(key,label,cls='ghost',ic='',attr='')=>action('mission/edit/'+key,label,cls,ic,attr)
  const cancel=()=>action('dismiss','取消')
  const checks=(key,items,selected)=>`<div class="mc-checks">${items.map(([id,title])=>
    `<label><input type="checkbox" name="${key}" value="${esc(id)}" ${selected.includes(id)?'checked':''}>${esc(title)}</label>`).join('')}</div>`
  let form
  function create(m,request) {
    if (!state.spaces.length) return showSpace()
    const source=m?.spec
    const eligible=state.spaces.filter(s=>!s.container && (!s.ssh || s.runner))
    if (!eligible.length) return showSpace()
    const candidate=eligible.find(s=>s.id===(request?.space || focusSpace)) || (state.demo && space('stream')) || eligible.find(s=>s.mode==='work') || eligible[0]
    const draft=state.demo?'为待办事项应用增加批量归档，保留尚未完成的任务。':''
    const title=source?.title || '',goal=source?.goal ?? request?.body ?? draft
    const scope=source?.scope ?? {nodes:state.demo?['local','demo-lab']:['local'],spaces:[candidate.id],agents:state.demo?['codex','claude','pi','dsh']:[candidate.agent],
      copies:state.demo?['worktree','docker']:['worktree'],templates:state.demo?['node24']:[]}
    const limits=source?.limits ?? {steps:16,parallel:2,attempts:3,reworks:1,seconds:7200,timeout:1200}
    const known=Object.entries(state.agents).filter(([,a])=>!a.custom)
    const planners=known.map(([id,a])=>[id,agentLabel(id)+(state.demo || a.path?'':' · 未检测到')])
    const projectChoices=state.spaces.filter(s=>!s.container && (!s.ssh || s.runner))
      .map(s=>[s.id,s.label+' · '+(s.runner || '本机')+' · '+(s.mode==='work'?'可改动':'分析')])
    const numbers=Object.entries({parallel:'并发上限',reworks:'返工上限',seconds:'总时长（秒）',timeout:'单步超时（秒）',
      steps:'步骤上限',attempts:'每步尝试上限',tokens:'Token 硬上限',costCents:'费用硬上限（美分）'}).map(
      ([id,label])=>field(label,'ml-'+id,limits[id] ?? '',id==='tokens' || id==='costCents'?'未设置':'使用默认值',
        'type="number" step="1" min="'+(id==='reworks'?0:1)+'"')).join('')
    sheet('missionDraft',m?'修改目标和授权范围':'新建超级任务',
      (request?notice('来自 '+esc(sourceLabel(request.source))+' 的目标提议 #'+request.id+'。请核对文字、验收标准和可用范围。','shield','warm'):'')+
      area('希望完成什么？','mGoal',goal,'目标、预期效果和需要给你的交付物',4000)+
      area('验收标准 · 每行一条','mCriteria',source?.acceptance.join('\n') ?? (state.demo?'只归档已完成的待办\n回归测试通过且无阻塞审查意见':''),'例如，自动化测试覆盖成功与异常路径',4200)+
      `<section class="mc-field"><h3>工作区与执行节点</h3>${checks('mSpace',projectChoices,scope.spaces)}
      ${projectChoices.length?'':hint('请先登记本机目录或 Runner 来源工作区。')}</section>
      ${state.demo?`<label class="group"><input type="checkbox" id="mLab" ${scope.nodes?.includes('demo-lab')?'checked':''}>允许演示机器 demo-lab 运行测试（可模拟断线）</label>`:''}
      <section class="mc-field"><h3>允许参与的 Agent 和验证程序</h3>${checks('mAgent',agentOptions(),scope.agents)}</section>
      <div class="cols">${select('自主程度','mMode',Object.entries(modeNames),source?.mode || 'plan')}
      ${select('本机规划 Agent','mPlanner',planners,state.demo?'claude':known.find(([id,a])=>a.path && scope.agents.includes(id))?.[0] || known.find(([,a])=>a.path)?.[0])}</div>
      <details class="mc-advanced"><summary>背景、副本策略与预算</summary>
        <div class="col">${field('任务名称','mTitle',title,'默认使用目标首行','maxlength="120"')}
        ${area('背景与限制','mContext',source?.context,'只用于规划和人工核对',3000)}
        ${checks('mCopy',[['worktree','Git Worktree'],['copy','源码副本'],['docker','托管 Docker']],scope.copies)}
        ${field('允许的 Docker 模板 ID','mTemplates',scope.templates.join(','),'多个用逗号分开')}
        <div class="cols">${numbers}</div>
        ${hint('缺少可靠用量时，设置 Token 或费用硬上限会阻止启动。计时从首次启动开始，包含等待确认的时间。')}</div></details>`+
      (request?.source==='dsh' && request.space?`<label class="mc-permit"><input type="checkbox" id="mShare">
        <span>允许原 dsh 工作区查询进度${hint('仅限 '+request.space+' 单项目，仅分享阶段和完成步数。改变目标或授权范围后自动关闭。')}</span></label>`:'')+
      notice(state.demo?'临时演示库只使用内置数据，无需配置 Agent。':'智能生成会把目标、验收要求、预算和所选项目名片交给本机规划 Agent，可能产生费用。不会附加文件或记忆正文。','shield'),
      cancel()+(m?mbtn('scope','继续编辑步骤','btn'):mbtn('manual','手动编排')+mbtn('templates','套用模板')+mbtn('generate','智能生成','btn','branch')),
      {m,request,key:crypto.randomUUID()})
    $('#mGoal').focus()
  }
  function spec() {
    const spaces=selected('mSpace'),nodes=[...new Set(spaces.map(id=>space(id)?.runner || 'local'))]
    if (state.demo && checked('mLab')) nodes.push('demo-lab')
    const limits={}
    for (const el of $$('input[id^="ml-"]')) if (el.value) limits[el.id.slice(3)]=Number(el.value)
    return {goal:val('mGoal'),acceptance:lines('mCriteria'),mode:val('mMode'),...(val('mTitle')?{title:val('mTitle')}:{}),
      context:val('mContext'),limits,scope:{spaces,nodes,agents:selected('mAgent'),copies:selected('mCopy'),templates:csv('mTemplates')}}
  }
  function templates(input,key) {
    const {request}=currentSheet,share=!!$('#mShare')?.checked,planner=val('mPlanner')
    const desc={feature:'分析 → 开发 → 受控测试 → 独立审查',bug:'复现失败后再开发修正，重新核实同一用例',
      compare:'同一基线并行开发，每个版本分别测试，由你选择',
      review:'交付一份已验收成果，多位 Agent 交叉检查，汇总分歧',
      research:'分别分析授权的项目，只交接你确认的摘要'}
    const choices=Object.entries(state.missions.templates).map(([id,title])=>
      `<button class="row" data-action="mission/edit/template/${id}">${round('branch','good')}
        <span class="grow"><b>${esc(title)}</b>${hint(desc[id])}</span>${icon('next',14)}</button>`).join('')
    sheet('missionTemplates','选择工作流模板',hint('将按已选工作区与 Agent 生成可编辑的草稿。首个工作区为主要项目。')+
      `<div class="rows">${choices}</div>`+field('仅并行审查需要填写已验收的成果 ID','mImported','','从成果详情复制')+
      notice('开发、修复和方案对比需要已配置的受控验证程序。演示中请选择 Pi、托管 Docker 和 node24。','shield'),
      mbtn('return','返回目标','ghost push')+cancel(),{input,key,request,share,planner})
  }
  function edit(m) {
    const plan=m.proposal || m.plan?.workflow || {title:m.spec.title,summary:m.spec.goal.slice(0,800),steps:[]}
    form={m,spec:m.spec,plan:JSON.parse(JSON.stringify(plan))}
    editor()
  }
  function preview({spec,workflow}) {
    form={key:crypto.randomUUID(),m:null,spec,plan:workflow}
    editor()
  }
  function editor() {
    const {plan,spec}=form
    const row=(s,i)=>`<div class="row mc-edit-row"><b>${i+1}</b><button class="grow" data-action="mission/edit/step/${i}">
      <span class="ell">${esc(s.title)}</span>${hint([kinds[s.kind],s.id,s.workspace,s.agent?agentLabel(s.agent):'',s.dependsOn.length?'依赖 '+s.dependsOn.join('、'):'起点'].filter(Boolean).join(' · '))}</button>
      ${i?mbtn('up/'+i,'上移','link'):''}${i<plan.steps.length-1?mbtn('down/'+i,'下移','link'):''}
      ${mbtn('step/'+i,'编辑','link')}${mbtn('remove/'+i,'移除','link')}</div>`
    const tests=(state.missions?.rules || []).filter(r=>spec.scope.spaces.includes(r.workspace))
    sheet('workflowEdit','编排计划草稿',
      `<div class="between"><div class="grow"><h3>${esc(spec.title || spec.goal)}</h3>${hint(spec.scope.spaces.join('、')+' · '+modeNames[spec.mode])}</div>
        ${mbtn('settings','修改范围','small-btn')}</div>`+
      field('计划名称','mPlanTitle',plan.title)+area('计划摘要','mSummary',plan.summary,'说明拆分理由与分工',1200)+
      `<div class="between"><h3>步骤与依赖</h3>${mbtn('step/new','添加步骤','small-btn','plus')}</div>
      <div class="rows">${plan.steps.map(row).join('') || hint('先添加第一个步骤，之后可以指定多个前置依赖。')}</div>`+
      hint(tests.length?'已配置的受控验证 · '+tests.map(r=>r.agent+' / '+r.workspace+' / '+Env.mode(r.copy)).join('、'):
        '受控测试需先在 config.json 的 verifications 绑定验证程序。')+
      notice('保存会在所选节点检查工作区、程序和实际基线，生成待审版本。不会派发任务或自动取得交接权限。','shield'),
      cancel()+mbtn('save','核实并保存版本','btn','check',plan.steps.length?'':'disabled'))
  }
  function updateHeader() {
    if ($('#mPlanTitle')) {
      form.plan.title=val('mPlanTitle')
      form.plan.summary=val('mSummary')
    }
  }
  function editStep(pos) {
    const {steps}=form.plan,{scope}=form.spec
    const index=pos==='new'?steps.length:Number(pos)
    const old=steps[index]
    const candidates=steps.filter((_,i)=>i!==index)
    const s=old || {id:'step'+(steps.length+1),kind:'implementation',title:'',dependsOn:[],prompt:'',
      workspace:scope.spaces[0],agent:scope.agents[0],copy:scope.copies[0],inputs:[],acceptance:form.spec.acceptance}
    const deps=candidates.map(x=>{
      const choices=[]
      if (['implementation','integration','artifact'].includes(x.kind)) choices.push(['patch','累计补丁'])
      if (x.kind!=='artifact') choices.push(['summary','摘要'])
      if (x.kind==='review') choices.push(['review','审查意见'])
      if (x.kind==='test') choices.push(['evidence','实测证据'])
      const inputs=s.inputs?.filter(i=>i.from===x.id) || []
      const reports=x.kind==='test' && x.reports?.length?`<select id="report-${x.id}" aria-label="指定一份报告">
        ${options([['','不交接附件'],...x.reports.map(path=>[path,'报告 · '+path])],inputs.find(i=>i.type==='report')?.report)}</select>`:''
      return `<div class="mc-dependency"><label class="group"><input type="checkbox" name="mDep" value="${esc(x.id)}" ${s.dependsOn.includes(x.id)?'checked':''}>
        <span class="ell">${esc(x.id+' · '+x.title)}</span></label>
        <div class="mc-input">${checks('mInput-'+x.id,choices,inputs.map(i=>i.type))}${reports}</div></div>`
    }).join('')
    const decisions=candidates.filter(x=>x.kind==='approval').flatMap(x=>x.choices.map(c=>[JSON.stringify({step:x.id,choice:c}),x.id+' · '+c]))
    sheet('workflowStep',old?'编辑步骤':'添加步骤',
      `<div class="cols">${field('步骤 ID','msId',s.id,'小写英文开头',old?'readonly':'')}
      ${select('类型','msKind',Object.entries(kinds),s.kind)}</div>`+
      field('名称','msTitle',s.title,'例如，编写回归测试','maxlength="120"')+
      `<div id="msMachine" class="cols">${select('工作区 · 节点','msSpace',spaceOptions().filter(([id])=>scope.spaces.includes(id)),s.workspace)}
        ${select('Agent / 验证程序','msAgent',scope.agents.map(id=>[id,agentLabel(id)]),s.agent)}
        ${select('独立副本','msCopy',scope.copies.map(id=>[id,Env.mode(id)]),s.copy)}
        ${select('Docker 模板','msTemplate',scope.templates.map(id=>[id,id]),s.template)}
        ${state.demo && scope.nodes.includes('demo-lab')?select('演示节点','msNode',[['local','本机'],['demo-lab','demo-lab · 模拟机器']],s.demoNode):''}</div>
      <div id="msApproval">${area('选项 · 每行一项','msChoices',s.choices?.join('\n') || '确认')}
        ${field('对比时填写开发步骤 ID','msCompare',s.compare?.join(','),'可选，用逗号分开')}</div>
      <div id="msImport">${field('已验收的累计成果 ID','msArtifact',s.artifact)}</div>`+
      area('发送给本步骤的说明','msPrompt',s.prompt,'写清本步骤的范围与约束，其他步骤正文不会自动附加。',4000)+
      area('验收条件 · 每行一条','msCriteria',s.acceptance.join('\n'))+
      (deps?`<div class="mc-deps"><h3>前置依赖与授权输入</h3>${hint('选中前置步骤后可指定多项输入。留空表示只等待完成。')}${deps}</div>`:'')+
      `<details class="mc-advanced"><summary>分支、返工、会话与验证</summary><div class="col">
      ${select('满足人工选择时执行','msWhen',[['','总是执行'],...decisions],s.when?JSON.stringify(s.when):'')}
      ${select('发现阻塞问题时建议返回','msRework',[['','停止并核实'],...candidates.filter(x=>['implementation','integration'].includes(x.kind)).map(x=>[x.id,x.title])],s.rework)}
      ${select('测试预期','msExpect',[['0','退出 0 · 正常通过'],['1','退出 1 · 问题复现']],String(s.expect || 0))}
      ${field('基线提交','msBase',s.base,'HEAD 或完整提交 ID')}
      ${field('单步超时（秒）','msTimeout',s.timeout,'沿用任务预算','type="number" min="1"')}
      ${area('指定报告相对路径 · 每行一条','msReports',s.reports?.join('\n') || '')}
      <label class="group"><input type="checkbox" id="msObserve" ${s.observe?'checked':''}>仅收集对比结果，未通过也交给最终人工决策</label>
      <label class="group"><input type="checkbox" id="msInteractive" ${s.interactive?'checked':''}>使用原生交互会话，工具请求单独审批</label>
      </div></details>`,mbtn('back','返回')+mbtn('apply/'+index,'保存步骤','btn'))
    for (const dep of $$('input[name="mDep"]')) dep.onchange=updateKind
    $('#msKind').onchange=updateKind
    $('#msCopy').onchange=updateKind
    updateKind()
  }
  function updateKind() {
    const k=val('msKind'),machine=!['approval','artifact'].includes(k)
    $('#msMachine').hidden=!machine
    $('#msImport').hidden=k!=='artifact'
    $('#msApproval').hidden=k!=='approval'
    $('#msTemplate').disabled=val('msCopy')!=='docker'
    for (const row of $$('.mc-dependency')) {
      row.querySelector('.mc-input').hidden=!machine || !row.querySelector('[name="mDep"]').checked
      for (const item of row.querySelectorAll('.mc-input label,.mc-input select'))
        item.hidden=k==='test' && item.querySelector('input')?.value!=='patch'
    }
    $('#msObserve').disabled=!['test','review'].includes(k)
    $('#msRework').disabled=!['test','review'].includes(k)
    $('#msExpect').disabled=k!=='test'
    $('#msInteractive').disabled=!machine || k==='test'
    for(const id of ['msBase','msReports','msTimeout']) $('#'+id).disabled=!machine
  }
  function apply(index) {
    const kind=val('msKind'),dependsOn=selected('mDep')
    const s={id:val('msId'),title:val('msTitle'),prompt:val('msPrompt'),acceptance:lines('msCriteria'),kind,dependsOn}
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(s.id) || form.plan.steps.some((x,i)=>i!==index && x.id===s.id))
      throw Error('步骤 ID 需唯一，以小写字母开头，仅使用小写英文、数字、- 或 _')
    if (!s.title.trim() || !s.prompt.trim() || !s.acceptance.length) throw Error('请填写步骤名称、说明和验收条件')
    if (val('msWhen')) s.when=JSON.parse(val('msWhen'))
    if (kind==='approval') {
      s.choices=lines('msChoices')
      if (val('msCompare')) s.compare=csv('msCompare')
    }
    else if (kind==='artifact') s.artifact=val('msArtifact')
    else {
      Object.assign(s,{agent:val('msAgent'),workspace:val('msSpace'),copy:val('msCopy'),
        inputs:dependsOn.flatMap(from=>{
          const items=selected('mInput-'+from).filter(type=>kind!=='test' || type==='patch').map(type=>({from,type}))
          const report=kind!=='test' && val('report-'+from)
          if (report) items.push({from,type:'report',report})
          return items
        })})
      // An edit to the title must not change the approved order of patch
      // application. Keep surviving inputs in their existing order.
      const old=form.plan.steps[index]
      const rank=i=>old?.inputs?.findIndex(h=>h.from===i.from && h.type===i.type) ?? -1
      const position=i=>rank(i)<0?Infinity:rank(i)
      s.inputs.sort((a,b)=>position(a)-position(b))
      if (old) s.dependsOn.sort((a,b)=>(old.dependsOn.includes(a)?old.dependsOn.indexOf(a):Infinity)-
        (old.dependsOn.includes(b)?old.dependsOn.indexOf(b):Infinity))
      if (val('msNode')==='demo-lab') s.demoNode='demo-lab'
      if (!$('#msObserve').disabled && checked('msObserve')) s.observe=true
      if (s.copy==='docker') s.template=val('msTemplate')
      if (kind==='test') s.expect=Number(val('msExpect'))
      if (val('msTimeout')) s.timeout=Number(val('msTimeout'))
      if (val('msBase')) s.base=val('msBase')
      if (lines('msReports').length) s.reports=lines('msReports')
      if (!$('#msRework').disabled && val('msRework')) s.rework=val('msRework')
      if (!$('#msInteractive').disabled && checked('msInteractive')) s.interactive=true
    }
    form.plan.steps[index]=s
    editor()
  }
  async function handle(key,arg) {
    if (key==='return') {
      const {input,key:token,request,share,planner}=currentSheet
      create(null,request)
      if ($('#mShare')) $('#mShare').checked=share
      $('#mPlanner').value=planner
      const set=(id,value)=>{ if ($('#'+id)) $('#'+id).value=value ?? '' }
      set('mGoal',input.goal);set('mTitle',input.title);set('mContext',input.context)
      set('mCriteria',input.acceptance.join('\n'));set('mMode',input.mode)
      set('mTemplates',input.scope.templates.join(','))
      for (const [k,list] of Object.entries({mSpace:input.scope.spaces,mCopy:input.scope.copies,mAgent:input.scope.agents}))
        for (const box of $$('input[name="'+k+'"]')) box.checked=list.includes(box.value)
      for (const [k,n] of Object.entries(input.limits)) set('ml-'+k,n)
      if ($('#mLab')) $('#mLab').checked=input.scope.nodes.includes('demo-lab')
      currentSheet.key=token
      return
    }
    if (key==='template') {
      const {input,key:token,request,share}=currentSheet
      const workflow=await rpc('missionTemplate',{template:arg,spec:input,artifact:val('mImported')})
      if (currentSheet?.key!==token) return
      const m=await rpc('missionCreate',{spec:input,key:token,workflow,event:request?.id,share})
      dismiss()
      const saved=await Missions.open(m.id)
      if (saved) edit(saved)
      return
    }
    if (['generate','manual','scope','templates'].includes(key)) {
      const input=spec(),planner=val('mPlanner')
      if (!input.goal || !input.acceptance.length || !input.scope.spaces.length || !input.scope.agents.length ||
        !input.scope.copies.length) throw Error('请填写目标、验收标准并选择工作区、Agent 和副本策略')
      if (key==='templates') return templates(input,currentSheet.key)
      if (key==='scope') { form.spec=input;return editor() }
      const m=await rpc('missionCreate',{spec:input,key:currentSheet.key,event:currentSheet.request?.id,share:!!$('#mShare')?.checked})
      if (key==='generate') await rpc('missionPlan',{id:m.id,generation:m.generation,planner})
      dismiss()
      const saved=await Missions.open(m.id)
      if (key==='manual' && saved) edit(saved)
      return
    }
    updateHeader()
    if (key==='settings') return create({...form.m,spec:form.spec})
    if (key==='step') return editStep(arg)
    if (key==='back') return editor()
    if (key==='apply') return apply(Number(arg))
    const {plan,spec:input,m}=form
    if (key==='save') {
      const token=currentSheet
      const draft=form
      if (!m) {
        const created=await rpc('missionCreate',{spec:input,key:draft.key,workflow:plan})
        draft.m=created
        if (currentSheet!==token) return
      }
      await rpc('missionSave',{id:draft.m.id,generation:draft.m.generation,spec:input,workflow:plan})
      if (currentSheet===token) {dismiss();return Missions.open(draft.m.id)}
      return
    }
    const i=Number(arg)
    if (key==='remove') plan.steps.splice(i,1)
    if (key==='up' || key==='down') plan.steps.splice(i+(key==='up'?-1:1),0,plan.steps.splice(i,1)[0])
    editor()
  }
  return {create,edit,preview,handle,kinds,modeNames}
})()
