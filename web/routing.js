'use strict'

function routingChanged(previous,next) {
  return previous.enabled!==next.enabled || previous.agent!==next.agent || previous.spaces.join(',')!==next.spaces.join(',')
}
document.addEventListener('toggle',event=>{
  const details=event.target
  if(details.id==='routingScope' && details.open && details.isConnected)
    details.parentElement.scrollIntoView({block:'nearest'})
},true)
function routingSettings() {
  const {enabled,agent,spaces}=state.semanticRouting
  return `<div class="row"><div class="grow"><h3>智能语义路由</h3>${hint(enabled?
    agentLabel(agent)+' · 已授权 '+spaces.length+' 个工作区 · 仅在规则无法确定时可用':
    '默认关闭。匹配分不足或并列时，可请 Agent 根据工作区职责推荐去向。')}</div>
    ${action('routingEdit',enabled?'管理':'配置','small-btn','settings')}</div>`
}
function routingCard(s) {
  return `<span class="grow routing-card"><span>${esc(s.label)} · #${esc(s.id)}</span>
    <small class="plan-description">${esc([s.summary,s.keywords].filter(Boolean).join('　')||'尚未填写用途和关键词')}</small></span>`
}
function routingSheet() {
  const {enabled,agent,spaces}=state.semanticRouting
  const resume=currentSheet?.kind==='draft'?taskState():null
  const agents=Object.entries(state.agents).filter(([,a])=>!a.custom)
    .map(([id,a])=>[id,agentLabel(id)+(a.path||state.demo?'':' · 未检测到')])
  const choices=state.spaces.map(s=>`<label class="check-line row">
    <input name="routeSpace" type="checkbox" value="${s.id}" ${spaces.includes(s.id)?'checked':''}>
    ${routingCard(s)}</label>`).join('')
  const warning=state.demo?'演示模式不会调用真实模型。可勾选山野手册，再新建任务「写一份新手入门指南」试用。':
    '本机 Agent 可能将任务正文和候选工作区的 ID、名称、用途、关键词发送给模型服务，并产生费用。使用 ZCode 时，这些内容也会出现在本机进程参数中。'
  sheet('routing','智能语义路由',
    `<label class="check-line"><input id="routingEnabled" type="checkbox" ${enabled?'checked':''}>启用智能语义路由</label>`+
    hint('规则匹配分不足或并列时，工作台可点击「语义推荐」，终端 suggest 和 ask 会自动尝试。外部消息不会触发调用。')+
    select('负责推荐的本机 Agent','routingAgent',agents,agents.some(([id])=>id===agent)?agent:agents[0]?.[0])+
    `<div class="col"><div class="between"><h3>允许发送摘要的工作区</h3>${hint('最多 12 个')}</div>
    ${choices?'<div class="rows">'+choices+'</div>':hint('请先添加工作区。')}</div>`+
    notice(warning,'shield')+hint('不附加目录、文档、记忆或历史任务。推荐不会批准任务，执行前仍需你确认。'),
    action('dismiss','取消')+action('saveRouting',resume?'保存并返回任务':'保存设置','btn'),{resume})
}
async function saveRouting() {
  const enabled=checked('routingEnabled')
  const agent=val('routingAgent')||state.semanticRouting.agent
  const spaces=$$('input[name="routeSpace"]:checked').map(el=>el.value)
  const dialog=currentSheet
  const options=await rpc('semanticRouting',{enabled,agent,spaces})
  if(currentSheet!==dialog) return
  state.semanticRouting=options
  dismiss()
  toast(enabled?'已启用智能语义路由':'已关闭智能语义路由')
}

function routingHelp() {
  const route=draft.suggestion
  const config=state.semanticRouting
  if (draft.batch || !route || draft.space || draft.parent || draft.direct || !val('prompt').trim() ||
    !(route.kind==='semantic' || ['weak','tie'].includes(route.code))) return scopeSummary()
  if (!config.enabled) return `<div class="tint between route-help">
    ${hint('可手动选择，或启用智能语义路由，请 Agent 根据工作区职责推荐。')}
    ${action('routingEdit','配置语义路由','small-btn','settings')}</div>`
  const scope=draft.routingScope
  if (!scope || scope.overridden || !scope.cards.length) {
    const issue=scope?.overridden?'路由 Agent 已被自定义程序覆盖，请更换内置 Agent。':
      '本次候选中没有已授权的工作区，可调整授权或手动选择。'
    return `<div class="tint between route-help">${hint(issue)}${action('routingEdit','管理语义路由','small-btn','settings')}</div>`
  }
  const agent=agentLabel(scope.agent)
  const description=state.demo?'演示使用模拟回复，不调用外部程序。':
    '任务正文和以下摘要将交给 '+agent+'，可能产生费用。'+(scope.agent==='zcode'?'提示会出现在进程参数中。':'')
  const waiting=!!draft.routingRequest
  const compare=action('semanticSuggest',route.kind==='semantic'?'重新推荐':'语义推荐','ghost','star')
  const summary=`<details id="routingScope"><summary>本次比较的工作区 · ${scope.cards.length} 个</summary>
    <div class="col">${scope.cards.map(routingCard).join('')}</div></details>`
  return `<div class="tint between route-help" role="status"><div class="grow">
    <h3>${waiting?icon('busy',15)+' 正在比较工作区职责…':'按任务意图推荐'}</h3>
    ${hint(waiting?'可随时取消或手动选择工作区。':description)}</div>
    ${waiting?action('stopRouting','取消推荐','small-btn'):group(square('routingEdit','settings','管理语义路由'),compare)}</div>${waiting?'':summary}`
}
function resetRouting() {
  if (!draft) return
  const {routingRequest:request,routeToken}=draft
  draft.routingRequest=null
  draft.routeToken=null
  if (request || routeToken) rpc('cancelSemantic',{request,routeToken}).catch(()=>{})
}
function applySuggestion(route) {
  draft.suggestion=route
  if (!state.demo && val('space')!==(route.space || '')) draft.write=false
  $('#space').value=route.space||''
  $('#agent').innerHTML=draftOptions(space(route.space),route.agent)
  // Refresh eligible cards without replacing a saved explanation or treating
  // the old model reply as a new recommendation.
  const saved=draft.route?.recommendation
  if(saved?.kind==='semantic' && !draft.space && val('prompt')===draft.prompt && route.kind==='rules' && !route.space)
    showRouteText(saved,'提交时的依据 · '+ruleText(saved))
  else showRouteText(route,ruleText(route))
}
function showRouteText(route,text) {
  const el=$('#route')
  el.classList.toggle('semantic',route?.kind==='semantic')
  if (route?.kind==='rules' && route.space && text.includes('匹配分')) {
    const summary=text.replace(/ · 匹配分 \d+.*$/u,'').replace(/ \+\d+/gu,'')
      .replace('命中关键词','匹配').replace('另有匹配词','也提到了').replace('概况匹配','符合项目职责')
    const open=el.querySelector('details')?.open
    el.innerHTML='<details'+(open?' open':'')+'><summary>'+esc(summary)+'</summary>'+hint(text)+'</details>'
  } else if (!draft.fixed && route?.kind==='rules' && !route.space) {
    el.textContent=({empty:'添加项目后即可预览。',weak:'线索不足，请选择项目或补充说明。',tie:'多个项目匹配度并列，请选择一个。'})[route.code] || route.reason
  } else el.textContent=text
}
async function requestSuggestion() {
  const scopeStamp=draft.routingScope?.stamp
  if (!scopeStamp || val('space') || draft.fixed || draft.routingRequest) return
  revision++
  resetRouting()
  $('#inline-error').classList.remove('on')
  const request=String(++seq)
  draft.routingRequest=request
  $('#scopeSummary').innerHTML=routingHelp()
  const save=$('[data-action="draftOnly"]')
  if (save) save.disabled=true
  try {
    const result=await rpc('semanticSuggest',{prompt:val('prompt'),id:draft.id||null,request,scopeStamp,expected:state.semanticRouting})
    if (draft?.routingRequest!==request) return
    draft.routeToken=result.token
    applySuggestion(result.route)
  } catch (err) {
    if (draft?.routingRequest===request) report(err)
  } finally {
    if (draft?.routingRequest===request) {
      draft.routingRequest=null
      await updateDraft(!draft.routeToken)
    }
  }
}
