'use strict'

function showRoot(s) {
  return state.demo && s.root.startsWith(state.home+'/sample/') ? s.root.replace(state.home+'/sample/','~/超级精灵示例/') : s.root
}
function environment(s) {
  return [(s.ssh?'SSH · '+s.ssh:'本机'),s.runner?'Runner · '+s.runner:'',s.container?'Docker · '+s.container:'宿主'].filter(Boolean).join(' → ')
}
function showPath(s) {
  return [s.ssh,s.runner?'Runner · '+s.runner:'',s.container,showRoot(s)].filter(Boolean).join(' → ')
}

function locationFields(s,edit) {
  const fixed=edit?'disabled':''
  const resources=[...new Set(state.spaces.map(item=>item.resource).filter(Boolean))]
  const transports=[['local','本机'],['ssh','远程主机 · SSH 直连']]
  if(!state.demo) transports.push(['runner','Remote Runner · SSH'])
  return `<div class="cols">
    ${select('执行节点与连接','transport',transports,s.transport)}
    ${select('运行环境','runtime',[['host','宿主进程'],['docker','已有 Docker 容器']],s.runtime)}</div>
    <div class="node-fields" id="nodeFields">
      ${field('SSH 别名或 user@host','ssh',s.ssh,'例如 dev-01',fixed)}
      ${field('运行中的容器名或 ID','container',s.container,'例如 api-dev',fixed)}</div>
    <div class="tint col" id="runnerFields" hidden>
      <div class="cols">${field('Runner 节点名','runner',s.runner,'例如 build-01',s.runner?fixed:'')}
        ${field('固定 Agent 版本','agentVersion',s.agentVersion,'例如 0.179.0')}</div>
      ${field('Runner 实例 UUID','runnerId',s.runnerId,'来自节点的 spm-runner init 或 status',s.runnerId?fixed:'')}
      ${hint('直接运行仅使用下方默认 Agent，保存后可检查连接。实例绑定后不能切换或退回直连。')}
      <details id="runnerCopies" ${s.environmentAgents?'open':''}><summary>独立环境的其他 Agent（可选）</summary>
        ${area('每行一个 Agent 和精确版本','envAgents',Object.entries(s.environmentAgents || {}).map(([a,v])=>a+'@'+v).join('\n'),'pi@0.87.0',2200)}
        ${hint('仅可在独立副本中使用。须与节点策略一致，原工作区的直接执行权限保持不变。')}</details></div>
    <div class="col" id="identity">
      ${field('固定容器 ID（可选）','containerId',s.containerId,'64 位完整 ID，留空时首次派发前按名称绑定',s.containerId?fixed:'')}
      ${hint('使用执行节点上的本地 Docker 引擎。绑定后，同名容器被替换会停止分发。')}</div>
    <div class="col">
      ${field('工作目录','root',s.root,'/Users/me/work',fixed)}
      <div class="between" id="localScan">
        ${action('chooseSpace','选择目录','ghost','local')}
        ${action('inspect','重新识别文档','link','retry')}</div></div>
    <div class="col resource-field">
      ${field('共享资源标识（可选）','resource',s.resource,'例如 api-repo','list="knownResources"')}
      <datalist id="knownResources">${resources.map(r=>`<option value="${esc(r)}"></option>`).join('')}</datalist>
      ${hint('同一挂载或 SSH 别名填相同标识，相关任务将串行执行。未登记的别名可能无法识别。')}</div>`
}

// Each environment keeps its own unsaved document hints, permissions and
// container identity. Carry the SSH node over only for a new SSH draft.
function locationDraft() {
  const fields=['root','container','containerId','resource','spaceId','label','summary','keywords','agent','mode','outputMode','policy','refs',
    'runner','runnerId','agentVersion','envAgents']
  return {values:Object.fromEntries(fields.map(k=>[k,val(k)])),personal:checked('personal'),ssh:val('ssh')}
}
function updateLocation() {
  const runner=val('transport')==='runner',remote=runner||val('transport')==='ssh',docker=val('runtime')==='docker',local=!remote&&!docker
  const {id,locations,last}=currentSheet
  const key=val('transport')+'-'+val('runtime')
  if(!last) currentSheet.defaults=locationDraft()
  if(last && key!==last) {
    currentSheet.scan=null
    locations[last]=locationDraft()
    const next=locations[key]||currentSheet.defaults
    for(const [name,value] of Object.entries(next.values)) $('#'+name).value=value
    if(remote && locations[key]) $('#ssh').value=next.ssh
    $('#personal').checked=next.personal
    $('#refBox').hidden=val('policy')==='vault'
  }
  currentSheet.last=key
  const upgrade=!!id && !!space(id)?.ssh && !space(id).runner && !state.demo
  $('#transport').disabled=!!id && !upgrade
  $('#transport option[value="local"]').disabled=upgrade
  $('#runtime').disabled=!!id
  $('#nodeFields').hidden=local
  $('#ssh').parentElement.hidden=!remote
  $('#container').parentElement.hidden=!docker
  $('#identity').hidden=!docker
  $('#runnerFields').hidden=!runner
  $('#runnerCopies').hidden=!runner || docker
  $('#containerId').parentElement.firstChild.textContent=runner?'固定容器 ID（必填）':'固定容器 ID（可选）'
  $('#containerId').placeholder=runner?'请在目标节点核对 64 位完整 ID':'64 位完整 ID，留空时首次派发前按名称绑定'
  $('#localScan').hidden=!local || !!id
  $('#root').parentElement.firstChild.textContent=docker?'容器内绝对路径':remote?'远端绝对路径':'本机绝对路径'
  $('#root').placeholder=docker?'/workspace':remote?'/srv/app':'/Users/me/work'
  $('#refBox small').textContent=local?'只读指定的文本文档，不会自动修改仓库。':'只将相对路径交给目标 Agent 核对，不自动下载文件。'
  const perTask=local && !state.demo && (!id || space(id)?.harness?.mode && space(id).harness.mode!=='legacy')
  for (const key of ['spaceToolPolicy','spaceToolHelp','legacyLaunch']) $('#'+key).hidden=!perTask
  const agent=$('#agent')
  const slot=$(perTask?'#legacyAgentSlot':'#spaceAgentSlot')
  // Preserve the legacy form value for CLI and workflow callers. The same
  // control is mandatory and visible for a direct remote target.
  if (agent.parentElement.parentElement!==slot) slot.append(agent.parentElement)
  agent.innerHTML=options(agentOptions({kind:local?'local':'remote'}),val('agent'))
}

function destinationInfo(s,actual) {
  const id=actual||s?.containerId
  const place=s?`<b>执行环境</b><span class="path">${esc(environment(s))}</span>
    <b>工作目录</b><span class="path">${esc(showRoot(s))}</span>`:'<b>执行目标</b>'+hint('未记录完整的原执行目标')
  return place+(id?`<b>容器 ID</b><span class="path mono container-id">${esc(id)}</span>`:'')+
    (s?.runner?`<b>Runner 实例</b><span class="path mono">${esc(s.runnerId)}</span>`:'')+
    (s?.resource?`<b>共享资源</b><span class="path">${esc(s.resource)}</span>`:'')
}

function runnerCapabilities(r) {
  return [r.capabilities?.structuredEvents?'结构化活动':'文本交付',r.capabilities?.toolEvents?'工具事件':'',
    r.capabilities?.usage?'用量':'','断线补发','取消回执'].filter(Boolean).join(' · ')
}
function runnerCard(s) {
  if(!s.runner) return ''
  const c=s.runnerCheck
  return `<div class="between runner-card">
    ${hint('v'+s.agentVersion+' · '+(!c?'尚未检查':c.status==='ready'?'上次检查通过':'需要检查'))}
    ${action('runner/'+s.id,'检查 Runner','link','shield')}</div>`
}
function runnerSheet(s,c=s.runnerCheck) {
  const r=c?.report
  const interaction=c?.interaction
  const dialog=interaction?(interaction.available?'节点与策略支持 v'+interaction.version+'，发送时仍须握手':interaction.detail):
    '未核对或仅支持单次任务'
  const rows=r?`<b>单次任务</b><span>${esc(runnerCapabilities(r))}</span>
    <b>交互会话</b><span>${esc(dialog)}${interaction?' · '+traceTime(interaction.checked):''}</span>
    <b>最后确认</b><span>${traceTime(c.confirmed)} · 基础协议 v${r.v}</span>
    <b>节点名额</b><span>已占用 ${r.used} / ${r.limit} · 执行用户 UID ${r.uid}</span>`:''
  const status=!c?'尚未检查':c.status==='ready'?'检查通过':c.detail+' · '+traceTime(c.checked)
  sheet('runner','检查 Runner · '+s.label,`<div class="tint summary-grid selectable">
    ${destinationInfo(s)}
    <b>执行 Agent</b><span>${esc(agentLabel(s.agent))} ${esc(s.agentVersion)} · ${modes[s.mode]}</span>
    ${rows}</div>
    <div id="runnerProbeStatus" role="status">${notice(esc(status),c?.status==='ready'?'done':'shield',c&&c.status!=='ready'?'warm':'')}</div>
    ${hint('检查会连接指定的 SSH 节点，核对目录、容器、权限和程序版本。不会发送任务或引用资料。')}`,
    action('dismiss','关闭')+action('probeRunner/'+s.id,'检查连接','btn','retry'),{id:s.id})
}
async function checkRunner(id) {
  const panel=currentSheet
  const button=$('[data-action="probeRunner/'+id+'"]')
  button.disabled=true
  $('#runnerProbeStatus').textContent='正在检查 SSH 主机和 Runner 能力…'
  try {
    const c=await rpc('runnerProbe',{space:id})
    if(currentSheet===panel) runnerSheet(space(id),c)
  } finally { button.disabled=false }
}

async function verifySheet(id) {
  const source=currentSheet
  const job=await rpc('job',{id})
  // A live status refresh may have rebuilt the same result sheet while
  // the detail query was in flight. Preserve an intentional navigation.
  if(currentSheet!==source && !(source?.kind==='result' && currentSheet?.kind==='result' &&
      currentSheet.id===id && source.id===id)) return
  if(job.status!=='unverified') return showJob(id,currentSheet)
  const waiting=state.monitor.queued.filter(r=>r.reasons.some(reason=>reason.job===id))
  const next=waiting.length?waiting.length+' 个等待任务可能立即执行。':'其他任务将能使用此资源。'
  const runner=job.runner
  const runId=runner?.runId || (job.destination?.runner && job.attempts[0]?.runId)
  sheet('verify','核实任务 #'+id+' 的执行现场',
    notice('请在目标环境检查 Agent 和相关子进程，确认已停止写入，并核对文件变更。','shield','warm')+
    `<div class="tint summary-grid"><b>工作区</b><span class="path">${esc(labelOf(job.space))} · ${esc(agentLabel(job.agent))}</span>
      ${destinationInfo(job.destination,job.dispatch?.containerId)}
      ${runId?`<b>执行 ID</b><span class="path mono selectable">${esc(runId)}</span>`:''}</div>`+
    (job.destination?.runner?notice('请先在原节点核对 spm-runner status 和未决请求。本机解除后不再接收这次执行的结果，节点占用需在节点单独核实。','shield','warm'):'')+
    field('核实依据（可选）','verificationReason','','例如已核对进程和工作目录，请勿填写凭据','maxlength="240"')+
    hint(next+'解除占用不会停止进程、回滚文件或重试原任务。'),
    '<label class="check-line push"><input type="checkbox" id="targetStopped">已核实目标端的相关进程已停止</label>'+
    action('job/'+id,'返回任务')+action('confirmRelease/'+id,'确认解除占用','btn','check','id="releaseHold" disabled'),{id})
}
