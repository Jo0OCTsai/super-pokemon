'use strict'

function routingChanged(previous,next) {
  return previous.enabled!==next.enabled || previous.agent!==next.agent || previous.spaces.join(',')!==next.spaces.join(',')
}
function routingSettings() {
  const {enabled,agent,spaces}=state.semanticRouting
  return `<div class="row"><div class="grow"><h3>智能语义路由</h3>${hint(enabled?
    agentLabel(agent)+' · 已授权 '+spaces.length+' 个工作区 · 仅在规则无法确定时可用':
    '默认关闭。匹配分不足或并列时，可请 Agent 根据工作区职责推荐去向。')}</div>
    ${action('routingEdit',enabled?'管理':'配置','small-btn','settings')}</div>`
}
function routingSheet() {
  const {enabled,agent,spaces}=state.semanticRouting
  const resume=currentSheet?.kind==='draft'?{job:draft,prompt:val('prompt'),agent:val('agent')}:null
  const agents=Object.entries(state.agents).filter(([,a])=>!a.custom)
    .map(([id,a])=>[id,agentLabel(id)+(a.path||state.demo?'':' · 未检测到')])
  const choices=state.spaces.map(s=>`<label class="check-line row">
    <input name="routeSpace" type="checkbox" value="${s.id}" ${spaces.includes(s.id)?'checked':''}>
    <span class="grow"><span class="ell">${esc(s.label)} · #${s.id}</span>
    <small class="plan-description">${esc([s.summary,s.keywords].filter(Boolean).join('　')||'尚未填写用途和关键词')}</small></span></label>`).join('')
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
  if (!route || draft.space || draft.parent || draft.direct || !val('prompt').trim() ||
    !(route.kind==='semantic' || ['weak','tie'].includes(route.code))) return scopeSummary()
  if (!config.enabled) return `<div class="tint between route-help">
    ${hint('可手动选择，或启用智能语义路由，请 Agent 根据工作区职责推荐。')}
    ${action('routingEdit','配置语义路由','small-btn','settings')}</div>`
  const agent=agentLabel(config.agent)
  const description=state.demo?'演示使用模拟回复，不调用外部程序。':
    '将任务和获准的工作区摘要交给 '+agent+'，可能产生费用。'+(config.agent==='zcode'?'提示会出现在进程参数中。':'')
  const waiting=!!draft.routingRequest
  return `<div class="tint between route-help" role="status"><div class="grow">
    <h3>${waiting?icon('busy',15)+' 正在比较工作区职责…':'按任务意图推荐'}</h3>
    ${hint(waiting?'可随时取消或手动选择工作区。':description)}</div>
    ${waiting?action('stopRouting','取消推荐','small-btn'):action('semanticSuggest',route.kind==='semantic'?'重新推荐':'语义推荐','ghost','star')}</div>`
}
function resetRouting() {
  if (!draft) return
  const request=draft.routingRequest
  draft.routingRequest=null
  draft.routeToken=null
  if (request) rpc('cancelSemantic',{request}).catch(()=>{})
}
function applySuggestion(route) {
  draft.suggestion=route
  $('#space').value=route.space||''
  $('#agent').innerHTML=options(draftAgents(space(route.space)),draft.requestedAgent||route.agent)
  showRouteText(route,ruleText(route))
}
function showRouteText(route,text) {
  const el=$('#route')
  el.classList.toggle('semantic',route?.kind==='semantic')
  el.textContent=text
}
async function requestSuggestion() {
  if (val('space') || draft.fixed || draft.routingRequest) return
  const request=String(++seq)
  draft.routingRequest=request
  $('#scopeSummary').innerHTML=routingHelp()
  const save=$('[data-action="draftOnly"]')
  if (save) save.disabled=true
  try {
    const result=await rpc('semanticSuggest',{prompt:val('prompt'),id:draft.id||null,request,expected:state.semanticRouting})
    if (draft?.routingRequest!==request) return
    draft.routeToken=result.token
    applySuggestion(result.route)
  } catch (err) {
    if (draft?.routingRequest===request) report(err)
  } finally {
    if (draft?.routingRequest===request) {
      draft.routingRequest=null
      await updateDraft(false)
    }
  }
}
