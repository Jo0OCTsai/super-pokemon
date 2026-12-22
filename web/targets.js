'use strict'

function showRoot(s) {
  return state.demo && s.root.startsWith(state.home+'/sample/') ? s.root.replace(state.home+'/sample/','~/超级精灵示例/') : s.root
}
function environment(s) {
  return [(s.ssh?'SSH · '+s.ssh:'本机'),s.container?'Docker · '+s.container:'宿主'].join(' → ')
}
function showPath(s) {
  return [s.ssh,s.container,showRoot(s)].filter(Boolean).join(' → ')
}

function locationFields(s,edit) {
  const fixed=edit?'disabled':''
  const resources=[...new Set(state.spaces.map(item=>item.resource).filter(Boolean))]
  return `<div class="cols">
    ${select('执行节点','transport',[['local','本机'],['ssh','远程主机 · SSH']],s.transport)}
    ${select('运行环境','runtime',[['host','宿主进程'],['docker','已有 Docker 容器']],s.runtime)}</div>
    <div class="node-fields" id="nodeFields">
      ${field('SSH 别名或 user@host','ssh',s.ssh,'例如 dev-01',fixed)}
      ${field('运行中的容器名或 ID','container',s.container,'例如 api-dev',fixed)}</div>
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
  const fields=['root','container','containerId','resource','spaceId','label','summary','keywords','agent','mode','outputMode','policy','refs']
  return {values:Object.fromEntries(fields.map(k=>[k,val(k)])),personal:checked('personal'),ssh:val('ssh')}
}
function updateLocation() {
  const remote=val('transport')==='ssh', docker=val('runtime')==='docker', local=!remote&&!docker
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
  $('#transport').disabled=$('#runtime').disabled=!!id
  $('#nodeFields').hidden=local
  $('#ssh').parentElement.hidden=!remote
  $('#container').parentElement.hidden=!docker
  $('#identity').hidden=!docker
  $('#localScan').hidden=!local || !!id
  $('#root').parentElement.firstChild.textContent=docker?'容器内绝对路径':remote?'远端绝对路径':'本机绝对路径'
  $('#root').placeholder=docker?'/workspace':remote?'/srv/app':'/Users/me/work'
  $('#refBox small').textContent=local?'只读指定的文本文档，不会自动修改仓库。':'只将相对路径交给目标 Agent 核对，不自动下载文件。'
  $('#agent').innerHTML=options(agentOptions({kind:local?'local':'remote'}),val('agent'))
}

function destinationInfo(s,actual) {
  const id=actual||s?.containerId
  const place=s?`<b>执行环境</b><span class="path">${esc(environment(s))}</span>
    <b>工作目录</b><span class="path">${esc(showRoot(s))}</span>`:'<b>执行目标</b>'+hint('未记录完整的原执行目标')
  return place+(id?`<b>容器 ID</b><span class="path mono container-id">${esc(id)}</span>`:'')+
    (s?.resource?`<b>共享资源</b><span class="path">${esc(s.resource)}</span>`:'')
}

async function verifySheet(id) {
  const source=currentSheet
  const job=await rpc('job',{id})
  if(currentSheet!==source) return
  if(job.status!=='unverified') return showJob(id,source)
  const waiting=state.monitor.queued.filter(r=>r.reasons.some(reason=>reason.job===id))
  const next=waiting.length?waiting.length+' 个等待任务可能立即执行。':'其他任务将能使用此资源。'
  sheet('verify','核实任务 #'+id+' 的执行现场',
    notice('请在目标环境检查 Agent 和相关子进程，确认已停止写入，并核对文件变更。','shield','warm')+
    `<div class="tint summary-grid"><b>工作区</b><span class="path">${esc(labelOf(job.space))} · ${esc(agentLabel(job.agent))}</span>
      ${destinationInfo(job.destination,job.dispatch?.containerId)}</div>`+
    field('核实依据（可选）','verificationReason','','例如已核对进程和工作目录，请勿填写凭据','maxlength="240"')+
    hint(next+'解除占用不会停止进程、回滚文件或重试原任务。'),
    '<label class="check-line push"><input type="checkbox" id="targetStopped">已核实目标端的相关进程已停止</label>'+
    action('job/'+id,'返回任务')+action('confirmRelease/'+id,'确认解除占用','btn','check','id="releaseHold" disabled'),{id})
}
