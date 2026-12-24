'use strict'

// A single editor for guide, discovery, saved jobs, retries and the workbench.
// Its in-memory state never grants permission to start an execution.
let updateTimer
function taskTool(s,agent) {
  if (!s || state.demo || s.kind!=='local' || draft?.environment) return agent || ''
  if (draft?.batch && !draft.id) return ''
  if (agent==='codex' && !state.agents.codex?.custom) {
    const installs=state.onboarding.tools.filter(t=>t.connected && t.detected)
    if (installs.length>1) return ''
    const [only]=installs
    if (only && (only.available || only.state!=='detected')) return only.instance
    if (draft?.fromGuide || !state.agents.codex?.path) return ''
  }
  return agent || ''
}
function draftOptions(s,agent) {
  if (HarnessUI.enabled(s)) return HarnessUI.optionsFor(s,draft.requestedAgent || '')
  const choices=draftAgents(s,!!draft.environment)
  if (!draft.environment && s?.kind==='local' && !state.demo) {
    choices.unshift(['','稍后选择 AI 工具'])
    const plain=choices.find(([id])=>id==='codex')
    if (plain && !state.agents.codex?.custom) plain[1]='Codex · 命令行默认配置'+(!state.agents.codex?.path?' · 未检测到':'')
  }
  const selected=draft.requestedAgent ?? taskTool(s,agent)
  if (!s && !state.demo) {
    if (draft.batch || !state.spaces.length) choices[0][1]='稍后选择 AI 工具'
    for (const t of state.onboarding.tools.filter(AITools.ready)) choices.push([t.instance,AITools.title(t)+' · '+t.version])
  }
  if (selected && !choices.some(([id])=>id===selected)) {
    const label=selected==='codex:managed'?'Codex · 托管':selected==='codex:external'?'Codex · 外部':agentLabel(selected)
    choices.push([selected,label+' · 请检查'])
  }
  if (state.demo || draft.environment || s && s.kind!=='local') return options(choices,selected)
  // List account-bound installs before raw CLI configurations. A project
  // may still use a different, explicitly selected command or adapter.
  const group=(title,rows)=>rows.length?'<optgroup label="'+title+'">'+options(rows,selected)+'</optgroup>':''
  const installs=choices.filter(([id])=>id && AITools.selection(id).instance)
  const commands=choices.filter(([id])=>id && !AITools.selection(id).instance)
  return options(choices.filter(([id])=>!id),selected)+group('安装实例',installs)+
    group('命令行与自定义工具',commands.filter(([id])=>state.agents[id]?.path))+
    group(s?'本机未检测到':'本机未检测到 · 可先选项目',commands.filter(([id])=>!state.agents[id]?.path))
}
function taskCost(info,agent) {
  if (state.demo) return '演示模拟，无模型费用'
  if (!info) return '尚未选择工具，预览不调用模型'
  if (!info.instance || info.id!=='codex') return '账号、模型与费用待核实，可能计费'+((info.id || agent)==='dsh' && !info.custom?'，工具可能另发含任务文字的标题生成请求':'')
  const provider=info.provider==='loopback'?'本机服务':info.provider==='openai'?'OpenAI':'服务待核实'
  const method=info.method==='apiKey'?(info.provider==='openai'?'API Key 按量计费':'API Key'):
    info.method==='chatgpt'?(info.provider==='openai'?'ChatGPT 套餐额度':'ChatGPT 登录'):''
  return [provider,method,info.model || '默认模型',info.account==='signedOut'?'尚未登录':info.account==='signedIn' && info.state!=='authFailed'?'上次检查已登录':'账号待核实',
    info.provider==='loopback'?'上游费用待核实':'可能用掉额度或产生费用'].filter(Boolean).join(' · ')
}
function scopeSummary(s,agent,info,blocked,advice,blockReason) {
  if (!s) return hint(state.spaces.length?'选择项目后可以查看执行位置、权限和资料。':'可先保存草稿，稍后从「待确认」继续。')
  const local=s.kind==='local', work=s.mode==='work'
  const tool=info?.instance?AITools.title(info):agentLabel(agent)
  const mode=chip(work?'允许修改文件':'分析模式',work?'warm':'good')
  if (local && !agent) return `<div class="task-scope h-idle">
    <div class="between"><b>${esc(advice?.evidence==='tie'?'请为本次任务选择工具':'先核对项目资料')}</b>${mode}</div>
    ${advice?HarnessUI.brief(advice):''}${hint('可以先保存草稿。接入工具并确认前不会调用模型。')}</div>`
  const label=advice?.manual?'本次选择':advice?.policy.mode==='fixed'?'固定使用':advice?.fallback && advice?.recommended?'备选待确认':advice?.recommended?'智能推荐':''
  const text=`<div class="task-scope ${blocked?'h-blocked':''}">
    <div class="between"><div class="tags"><b>${esc(tool)}</b>${label?chip(label,blocked || advice?.fallback?'warm':'good'):''}</div>${mode}</div>
    ${advice?HarnessUI.brief(advice):''}
    <div class="h-price">${esc(taskCost(info,agent))}</div>
    <div class="path">${esc(environment(s))} → ${esc(showRoot(s))}</div>
    ${s.runner?`<small class="path">实例 ${esc(s.runnerId)} · 固定版本 ${esc(s.agentVersion)} · 断线后可在节点继续运行</small>`:''}
    ${s.containerId?`<small class="path">容器 ID <span class="mono container-id">${esc(s.containerId)}</span></small>`:''}
    ${s.resource?hint('共享资源 · '+s.resource):''}
    ${hint(work?'可读取和修改项目文件，取消不会回滚。资料可能发往模型服务。':'要求工具只读分析，实际隔离取决于工具。项目资料可能发往模型服务。')}
    ${agent?`<details class="h-program"><summary>程序位置与版本${info?.version?' · '+esc(info.version):''}</summary>
      <small class="path">${local?esc(info?.path || '本机未找到程序'):'目标环境中的工具'}${info?.instance?' · '+esc(AITools.label(info.state)):''}</small>
      ${hint((info?.protocol==='text'||s.output==='text'?'文本模式仅记录执行状态。':'')+'工具还可能自行读取项目文件。确认时只批准本次目标。')}</details>`:''}
    </div>`
  const extra=[]
  if (blocked && !advice) extra.push(blockReason || AITools.diagnostic(info?.state))
  if (info?.custom) extra.push('自定义程序自行决定权限。')
  if (info?.argv) extra.push('ZCode 的任务和上下文会短暂出现在目标机的进程参数中。')
  if (s.container&&!s.containerId) extra.push('首次派发前按名称绑定容器 ID。')
  if (!local) extra.push('任务和资料将发送至目标环境。断线或取消后，未确认停止的任务仍占用资源。')
  if (local && !state.demo && !blocked && (!agent || !info?.path)) extra.push(agent?'本机未找到该程序，请检查工具或先存草稿。':'可先核对资料或保存草稿，接入工具后再执行。')
  return text+(extra.length?notice(esc(extra.join(' ')),blocked?'error':'leaf',agent?'warm':''):'')
}
function contextPreview(p) {
  if (p.space.transfer) return `<details id="taskContext" open><summary>本次只交接这 ${p.items.length} 项</summary>
    <div class="col">${hint('不附加其他聊天、项目简介或自动召回。工具仍可按本次权限自行读取项目。')}
      ${p.items.map(t=>`<div class="tint task-excerpt"><b>${esc(t.ref)}</b><p class="reading">${esc(t.text)}</p></div>`).join('')}</div></details>`
  const notes=[]
  const check=(id,title)=>p.space.kind==='local' && !p.space.environment?
    action('previewSource/'+id,title,'link','document')+'<div class="preview-source" id="previewSource-'+id+'"></div>':''
  const rows=p.items.map((item,i)=>{
    const origin=p.origins?.[i], evidence=origin?.evidence
    const what=item.scope==='personal'?'个人'+(item.kind==='memory'?'记忆':'知识'):item.kind==='reference'?'文档摘录':
      item.kind==='knowledge'?(origin?.id?'已确认的项目知识':'项目知识文档'):'项目记忆'
    if (origin?.id && item.scope!=='personal' && item.kind==='knowledge') notes.push('#'+origin.id)
    const source=origin?.job?'任务 #'+origin.job+' · '+agentLabel(origin.origin)+' · '+formatTime(origin.updated):''
    return `<div class="tint task-excerpt"><div class="tags">${chip(what,origin?.job?'good':'')}<span class="path sub">${esc(item.ref)}</span></div>
      ${source?hint(source):''}${evidence?hint(evidence.path+' · 第 '+evidence.start+'–'+evidence.end+' 行，核对于 '+formatTime(evidence.checked)):''}
      <p class="reading">${esc(item.text)}</p>${evidence?check(origin.id,'查看知识依据'):''}</div>`
  }).join('')
  const skipped=p.skipped || []
  return `<details id="taskContext"><summary>随任务发送的资料 · ${p.items.length} 条摘录${notes.length?' · 项目知识 '+notes.join('、'):''}</summary>
    <div class="col">
      <div><h3>项目基本资料</h3>${hint('项目标识 '+p.workspace+' · '+(p.space.personal?'允许匹配个人上下文':'个人上下文关闭'))}
        ${p.overview?`<p class="reading">${esc(p.overview)}</p>`:hint('未填写项目简介。')}</div>
      <div><h3>已登记的参考文档</h3>${hint(p.references?.length?'发送相对路径作为线索，全文不会随路径附上。':'没有登记参考文档。')}
        <p class="path">${esc(p.references?.join('、'))}</p></div>
      <div><h3>本次实际摘录</h3>${hint('下面是会附加到当前任务的文字。核对资料后再确认。')}</div>
      ${rows||hint('没有匹配的摘录，可以继续。')}</div></details>
    ${skipped.length?notice('未发送 '+skipped.map(n=>'知识 #'+n.id+'（任务 #'+n.job+'）').join('、')+'。原始依据已变化或不可访问。','shield','warm')+
      skipped.map(n=>check(n.id,'核对知识 #'+n.id+' 的当前依据')).join(''):''}`
}
function taskState() {
  return {job:draft.original,selected:val('space'),prompt:val('prompt'),tool:val('agent'),fixed:draft.fixed,
    automatic:draft.automatic,commands:draft.commands,batch:draft.batch,direct:draft.direct,write:draft.write,clientKey:draft.clientKey,reroute:draft.reroute}
}
function draftValues() {
  const s=space(val('space')), choice=AITools.selection(val('agent'))
  const environment=CopyChoice.value()
  const smart=HarnessUI.enabled(s) && !environment
  const automatic=smart && draft.automatic
  return {environment,space:s?.id || null,prompt:val('prompt'),...(automatic?{agent:null,instance:null}:choice),allowUnavailable:true,
    selection:smart?(automatic?'auto':'manual'):undefined,commands:!!(smart && draft.commands),
    transfer:!draft.id?draft.transfer:undefined,
    deferTool:!smart && !choice.agent && (!s || s.kind==='local'),unselected:!s,direct:draft.direct,routeToken:draft.routeToken,
    id:draft.id || null,revision:draft.revision,clientKey:draft.clientKey,batch:draft.batch,
    reroute:!!(draft.id && !draft.fixed && (draft.reroute || val('prompt')!==draft.prompt || draft.suggestion?.space)),
    allowWrite:!!draft.write,analysisOnly:!!(s?.kind==='local' && !environment && s.mode==='work' && !draft.write),
    parent:draft.id?undefined:draft.parent,relation:draft.relation}
}
function draftReason(route,s) {
  if (draft.fixed) {
    const source=route?.kind==='rules' && route?.space===s.id?ruleText(route):''
    const old=route?.space && route.space!==s.id?'原目标 '+labelOf(route.space):''
    const basis=route?.kind==='semantic'?[old,ruleText(route)].filter(Boolean).join(' · '):
      source || old || (draft.parent?'沿用原任务的项目':'')
    return '已指定 '+s.label+(basis?' · '+(draft.id && draft.prompt!==val('prompt')?'提交时的依据 · ':'')+basis:'')
  }
  if (!route) return draft.reason || '请选择项目'
  return (route.space?'推荐 '+labelOf(route.space)+' · ':'')+(draft.batch?route.reason:ruleText(route))
}
function clarify(matches,route) {
  if (!val('prompt').trim() || !matches?.length || route?.space || draft.fixed) return ''
  const choices=matches.slice(0,3).map(({space:id,reason})=>{
    const s=space(id)
    if (!s) return ''
    return action('chooseTaskSpace/'+id,`<strong>${esc(s.label)}</strong><small>${esc(s.summary || s.keywords || reason)}</small>`,'task-option')
  }).join('')
  return `<section class="task-clarify"><div class="between"><b>请选择本次要检查的项目</b>
    ${action('otherTaskSpace','其他项目','link')}</div><div class="task-options">${choices}</div></section>`
}

async function draftIdeas(s) {
  const current=draft
  if (current.ideasKey===s?.id) return
  current.ideasKey=s?.id
  current.ideas=[]
  $('#taskIdeas').innerHTML=''
  if (!s || draft.parent || draft.id && draft.origin!=='manual') return
  const ideas=await rpc('taskIdeas',{space:s.id})
  if (current!==draft || current.ideasKey!==s.id || !$('#taskIdeas')) return
  current.ideas=ideas
  $('#taskIdeas').innerHTML=`<small>试试</small>`+ideas.map(({title,prompt},i)=>
    action('taskIdea/'+i,esc(title),'idea-link','','title="'+esc(prompt)+'"')).join('')
}
function syncTaskControls(s,agent,instance) {
  const local=s?.kind==='local' && !draft.environment && !CopyChoice.selected()
  const connect=$('[data-action="connectDraft"]')
  if (connect) connect.hidden=!!s && !local
  const more=$('#taskAdvanced')
  more.hidden=draft.relation==='transfer' || !s || !agent || !!instance && !CopyChoice.current()
  if (s && (!local || !CopyChoice.ready() && CopyChoice.current()?.mode!=='direct')) more.open=true
  $('#writeBox').hidden=!(local && s.mode==='work') || draft.relation==='transfer'
  $('#allowWrite').checked=draft.write
  const edit=$('[data-action="editTaskProject"]')
  if (edit) edit.hidden=!local || draft.relation==='transfer'
  const policy=$('#taskPolicy')
  if (policy) policy.innerHTML=local?action('harness/policy/'+s.id,'工具策略','link','settings'):''
}
async function updateDraft(recommend) {
  if (currentSheet?.kind!=='draft') return
  clearTimeout(updateTimer)
  $('#sendNow').disabled=true
  const save=$('[data-action="draftOnly"]')
  if (save) save.disabled=true
  draft.stamp=null
  const tick=++revision,prompt=val('prompt'),active=()=>tick===revision && currentSheet?.kind==='draft'
  const reroute=(recommend || draft.routedPrompt!==prompt) && !draft.fixed && !draft.routeToken
  // Invalidate the previous scope synchronously. It must not be possible to
  // submit/reopen an old routing grant while intent resolution is in flight.
  if (reroute) $('#scopeSummary').replaceChildren()
  // A lookup has no execution target. Resolve it before recommendations,
  // document retrieval, semantic routing or program inspection.
  const local=!draft.id && !draft.parent && !draft.environment && !draft.routeToken && prompt.trim() && draft.asTask!==prompt?
    await rpc('progressIntent',{prompt,batch:draft.batch,space:draft.fixed?val('space'):undefined}):null
  if (!active()) return
  draft.intent=local
  $('#taskIntent').innerHTML=local?Progress.intent(local):''
  for (const element of [$('#taskIdeas'),$('.task-fields'),$('#scopeSummary'),$('#preview'),$('#harnessDetails'),$('#sendNow'),save])
    if (element) element.hidden=!!local
  if (local) {
    draft.intentPrompt=prompt
    $('#taskAdvanced').hidden=true
    return
  }
  // A snapshot may arrive between compositionend and the project reply.
  // Never replace that pending lookup with a tool-only preview for an old
  // prompt or for an empty project.
  if (reroute) {
    const id=!draft.space && !draft.parent?draft.id:null
    let result
    if (!prompt.trim()) result={route:{reason:draft.batch?'仅在本批已登记的项目内推荐。':'可以先描述任务，也可以直接选择项目。'}}
    else if (draft.batch) {
      const {matches,...route}=await rpc('projectRecommend',{spaces:draft.batch,prompt})
      result={route:{kind:'rules',...route},matches}
    } else result=await rpc('suggest',{prompt,id,withScope:true,clarify:true})
    if (!active()) return
    draft.routedPrompt=prompt
    draft.routingScope=result.scope
    draft.matches=result.matches
    applySuggestion(result.route)
  }
  const s=space(val('space')),{agent,instance}=AITools.selection(val('agent'))
  $('#taskClarify').innerHTML=s?'':clarify(draft.matches,draft.suggestion)
  draftIdeas(s).catch(report)
  const detailsOpen=$('#taskContext')?.open
  const compareOpen=$('#hCompare')?.open
  $('#harnessDetails').innerHTML=''
  $('#preview').innerHTML=''
  if (instance && s && s.kind!=='local') {
    $('#scopeSummary').innerHTML=notice('原工具在当前环境不可用，请重新选择项目或工具。','shield','warm')
    return
  }
  CopyChoice.mount(s,instance || agent,draft.environment)
  syncTaskControls(s,agent,instance)
  if (!CopyChoice.ready()) {
    $('#scopeSummary').innerHTML=''
    return
  }
  // A tool-only refresh may finish after the user opened the route preview.
  // Prompt changes clear the preview before any asynchronous lookup starts.
  const expanded=$('#routingScope')?.open
  $('#scopeSummary').innerHTML=s?'':draft.batch?hint('仅在本批 '+draft.batch.length+' 个项目中按已确认资料匹配。'):routingHelp()
  if (expanded && $('#routingScope')) $('#routingScope').open=true
  if (!s) {
    if (save) save.disabled=!prompt.trim() || !!draft.parent
    return
  }
  const values=draftValues()
  let payload
  try { payload=await rpc('context',values) }
  catch (error) {
    if (!active()) return
    if (draft.routeToken) { resetRouting(); await updateDraft(true) }
    if (draft.relation==='transfer') {
      const from=draft.transfer?.source || draft.route?.task?.transfer?.source
      $('#scopeSummary').innerHTML=notice(esc(error.message),'shield','warm')+
        (from?action('harness/transfer/'+from,'从原任务重新选择材料','small-btn','retry'):'')
      return
    }
    throw error
  }
  if (!active()) return
  draft.stamp=payload.stamp
  const route=payload.route || draft.route?.followup || draft.route?.recommendation || draft.suggestion
  showRouteText(route,draftReason(route,s))
  if (payload.advice) {
    draft.needsResume=payload.advice.needs.resume
    const selected=payload.instance || payload.agent || ''
    $('#agent').innerHTML=HarnessUI.optionsFor(s,selected,payload.advice)
    $('#harnessDetails').innerHTML=HarnessUI.details(payload.advice)
    if (compareOpen) $('#hCompare').open=true
  }
  $('#scopeSummary').innerHTML=scopeSummary(payload.space,payload.agent,payload.agentInfo,payload.blocked,payload.advice,payload.blockReason)
  if (payload.unavailableRoot) $('#scopeSummary').innerHTML+=notice('原项目目录已移动或无法访问，请核对位置。仍可保存草稿。','shield','warm')
  $('#preview').innerHTML=contextPreview(payload)
  if (detailsOpen) $('#taskContext').open=true
  $('#sendNow').disabled=payload.blocked || payload.unavailableRoot || !payload.agent || !prompt.trim() || (!state.demo && payload.space.kind==='local' && !payload.agentInfo?.path)
  if (save) save.disabled=!prompt.trim()
}

function jobDraft(job={},target='',resume=null,chosen) {
  resetRouting()
  const setup=job.route?.task
  const batch=resume?.batch ?? setup?.batch
  const selected=resume?.selected ?? (job.id?job.space||'':target || focusSpace || (state.spaces.length===1?state.spaces[0].id:''))
  const s=space(selected)
  const tool=chosen ?? resume?.tool ?? resume?.agent ?? job.route?.instance ?? job.agent ??
    (job.id && (job.space || setup?.deferTool)?'':null)
  const fixed=resume?.fixed ?? !!selected
  const relation=setup?.relation || job.relation
  const incoming=job.event && s?.harness && s.harness.mode!=='legacy'
  const automatic=resume?.automatic ?? (!chosen && !job.route?.reviews && (setup?.selection==='auto' || !setup?.selection && setup?.suggestTool || !tool))
  draft={...job,original:job,fromGuide:!!resume?.fromGuide,fixed,batch,relation,automatic,
    commands:resume?.commands ?? setup?.commands,requestedAgent:automatic?null:tool,
    reroute:resume?.reroute,clientKey:resume?.clientKey || crypto.randomUUID(),direct:resume?.direct ?? (fixed && !job.id && !batch),
    write:resume?.write ?? (state.demo || !!job.id && !job.parent && !setup?.analysisOnly && (!incoming && job.origin!=='manual' || !!setup?.write)),
    suggestion:job.route?.followup || job.route?.recommendation}
  const prompt=area('想完成什么？','prompt',resume?.prompt ?? job.prompt,'描述一个具体问题，或写下想得到的结果…')
  const prefix=job.id?'任务 #'+job.id:''
  const details=job.parent?'关联任务 #'+job.parent+' · '+(relation==='followup'?'单次追问，工具只会收到下方输入':relation==='related'?'另建任务':relation==='transfer'?'交给其他工具独立复核':'重新执行，仍需确认'):prefix
  const recheck=job.id && (job.route?.reviews || /配置.*变化|容器身份发生变化/.test(job.reason))?
    notice(esc(job.reason.replace(/[。.!！]+$/u,''))+'。请重新核对目标、权限和资料。','shield','warm'):''
  const all=spaceOptions().filter(([id])=>!batch || batch.includes(id))
  const label=batch?'本批项目 · '+batch.length+' 个':'项目'
  const simple=!job.environment && !state.demo
  const canSave=!job.id || job.origin==='manual' && !job.event && !!job.revision
  sheet('draft',job.id?'确认任务 #'+job.id:relation==='followup'?'继续追问':relation==='transfer'?'核对交接任务':'准备任务',
    `${job.id && job.origin!=='manual'?group(chip(sourceLabel(job.origin)),hint(details)):job.parent?hint(details):''}
    ${recheck}${planLink(job)}
    <section class="task-input">${prompt}<div class="tags" id="taskIdeas"></div></section>
    <div id="taskIntent" role="status"></div>
    <section class="task-fields">
      <div class="cols">
        <div>${select(label,'space',[['','按内容推荐'],...all],selected)}
          ${simple && !batch && !job.parent?action('addTaskProject','添加项目','link','plus'):''}
          ${simple?action('editTaskProject','补充职责','link','edit','hidden'):''}</div>
        <div><label>执行工具<select id="agent">${draftOptions(s,s?.agent)}</select></label>
          ${simple?action('connectDraft','接入或检查工具','link','layers'):''}<span id="taskPolicy"></span></div>
      </div>
      <div id="route" role="status">${esc(job.reason || (selected?'已选择项目':'输入任务后在本机推荐。'))}</div>
      <div id="taskClarify"></div>
      <label id="writeBox" class="group" hidden><input type="checkbox" id="allowWrite">本次允许修改项目文件</label>
    </section>
    <div class="col" id="scopeSummary"></div><div id="harnessDetails"></div><div id="preview"></div>
    <details id="taskAdvanced" hidden><summary>进阶设置 · 执行环境</summary><div id="envPicker"></div></details>
    ${state.demo?notice('演示模式只模拟执行，不调用外部程序。','star'):''}`,
    (job.id?action('cancel/'+job.id,'取消任务','danger'):action('dismiss','取消','link push'))+
    (canSave?action('draftOnly',job.id?'更新草稿':'保存草稿','ghost'):'')+
    action('sendNow','确认执行','btn','plane','id="sendNow" disabled'),{id:job.id})
  if (job.environment || job.parent && job.origin!=='planner') $('#space').disabled=true
  if (job.environment) $('#agent').disabled=true
  if (!job.id) $('#prompt').focus()
  updateDraft(!fixed).catch(report)
}
function chooseTaskProject(id) {
  const s=space(id)
  if (!s || draft.routingRequest) resetRouting()
  draft.fixed=!!s
  if (!s) { draft.direct=false; draft.reroute=true }
  else if (!draft.id && !val('prompt').trim() && !draft.batch) draft.direct=true
  draft.write=state.demo
  $('#space').value=id
  $('#agent').innerHTML=draftOptions(s,s?.agent)
  $('#route').textContent=s?'已指定 '+s.label:'按任务内容推荐'
  return updateDraft(!draft.fixed)
}
function interruptDraft(project=false) {
  if (CopyChoice.current() && CopyChoice.current().mode!=='direct')
    throw new Error('请先明确选择使用原工作区，再接入本机工具或添加项目。')
  const resume=taskState()
  dismiss()
  return Guide.connect(resume,resume.tool,project)
}
async function previewSource(id,reconfirm) {
  const panel=$('#previewSource-'+id)
  if (!panel) return
  if (reconfirm) {
    const {note,view}=panel.review
    await rpc('review',{id,decision:'recheck',previous:note.body,confirm:true,evidence:{index:view.index,proof:view.proof}})
    if (!panel.isConnected) return
    toast('已更新依据，请重新核对此次预览')
    return updateDraft(false)
  }
  if (panel.childElementCount) {panel.replaceChildren();return}
  const note=await rpc('getNote',{id})
  if (!panel.isConnected || note.scope!==val('space') || !note.evidence || note.status!=='saved') return
  const view=await rpc('jobEvidence',{id:note.job,index:note.evidence.index})
  if (!panel.isConnected) return
  panel.review={note,view}
  panel.innerHTML='<div class="col">'+sourceDescription(note)+'<p class="reading">'+esc(note.body)+'</p>'+
    evidencePanel(view,true)+(view.proof && note.body && note.evidence.stale?
      action('restoreSource/'+id,'确认结论仍适用，恢复本项目召回','ghost','check'):'')+
    action('previewSource/'+id,'收起原文','link')+'</div>'
  panel.scrollIntoView({block:'nearest'})
}
async function taskAction(key,arg) {
  switch (key) {
    case 'previewSource': case 'restoreSource': return previewSource(Number(arg),key==='restoreSource')
    case 'taskIdea': {
      const idea=draft.ideas[Number(arg)]
      if (!idea) return
      const field=$('#prompt')
      const combined=field.value.trim()?field.value+'\n'+idea.prompt:idea.prompt
      if (combined.length>6000) throw new Error('加上这条建议会超过 6000 字，请先精简任务。')
      field.value=combined
      draft.fixed=!!val('space')
      draft.write=false
      field.focus()
      resetRouting()
      return updateDraft(true)
    }
    case 'otherTaskSpace': {
      $('#space').focus()
      try { $('#space').showPicker() } catch { /* keyboard selection remains available */ }
      return
    }
    case 'addTaskProject': return interruptDraft(true)
    case 'connectDraft': return interruptDraft()
    case 'chooseTaskSpace': return chooseTaskProject(arg)
    case 'editTaskProject': {
      const s=space(val('space'))
      const resume=taskState()
      sheet('taskProfile','补充项目职责',`<h3>${esc(s.label)}</h3>
        ${area('用途和职责','roleEdit',s.summary,'例如，移动端的离线内容和图片展示',800)}
        ${field('关键词','wordsEdit',s.keywords,'用逗号分隔','maxlength="360"')}
        ${hint('只更新项目资料。权限和已填写的任务保持不变。')}`,
        action('dismiss','取消')+action('saveTaskProject','保存并返回','btn'),{resume,s})
      return
    }
    case 'saveTaskProject': {
      const sheet=currentSheet,{s}=sheet
      const updated=await rpc('projectUpdate',{id:s.id,touched:s.touched,summary:val('roleEdit'),keywords:val('wordsEdit')})
      if (currentSheet!==sheet) return
      Object.assign(space(s.id),updated)
      dismiss()
    }
  }
}
async function saveDraft(send) {
  const current=draft, values=draftValues()
  if (current.intent) throw Error('请先选择查看记录或按普通任务准备。')
  if (current.busy) return
  if (values.space && !current.stamp) throw new Error('请等待本机预览完成。')
  current.busy=true
  const inPlan=!!draft.item
  let saved
  try {
    saved=await rpc(send?'dispatch':'propose',{...values,stamp:current.stamp})
  } catch (error) {
    if (draft===current) {
      current.busy=false
      if (send) await updateDraft(false)
      else if (draft.routeToken) { resetRouting(); await updateDraft(true) }
    }
    throw error
  }
  if (draft!==current) return
  draft.routeToken=null
  dismiss()
  if (send && values.environment && page==='environments') await Env.open(values.environment)
  else navigate(page==='monitor'?'monitor':inPlan?'plans':'home')
  toast(send?'已加入执行队列':values.id?'草稿已更新':'已保存到待确认任务')
  if (send && !state.demo && !values.environment && !inPlan && space(values.space)?.kind==='local') await showJob(saved.id)
}
