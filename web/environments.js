'use strict'
const Env=(()=>{
  const mode=m=>({worktree:'Git Worktree',copy:'源码副本',docker:'托管 Docker'})[m] || '原工作区'
  const symbol=m=>({worktree:'branch',copy:'copy',docker:'docker'})[m] || 'local'
  const short=id=>String(id || '').slice(0,8)
  const size=n=>!Number.isFinite(n)?'尚未统计':n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':
    n<1073741824?(n/1048576).toFixed(1)+' MiB':(n/1073741824).toFixed(1)+' GiB'
  const pastRows=()=>({rows:new Map(),before:undefined,loading:false})
  let past=pastRows()
  const closed=e=>e.cleanup==='cleaned' && !e.profileKept
  const find=id=>state.environments?.find(e=>e.id===id) || past.rows.get(id)
  const heading=e=>e.invalid?'登记校验失败 · '+short(e.id):agentLabel(e.agent)+' · '+labelOf(e.space)
  const light=e=>e.mode==='docker'?'violet':e.mode==='copy'?'sky':'good'
  const phases={requested:'已登记',preparing:'正在准备副本',checking_image:'正在检查镜像',creating_container:'正在创建容器',
    ready:'就绪',checking_agent:'正在检查 Agent',starting:'正在启动容器',running:'正在执行',stopping:'正在停止容器',
    stopped:'已停止',collecting:'正在收集成果',awaiting_review:'等待验收',unknown:'待核实',checking:'正在核实',
    failed:'创建失败',collection_failed:'收集失败',cleaning:'正在回收',cleaned:'已回收',cleanup_failed:'回收失败'}
  const failed=e=>['failed','cleanup_failed','collection_failed'].includes(e.phase)
  const live=e=>e.busy || ['requested','preparing','checking_image','creating_container','checking_agent','running',
    'starting','stopping','collecting','checking','cleaning'].includes(e.phase)
  const offline=e=>e.remote && e.phase==='collecting' && !!e.error
  const rank=e=>e.phase==='unknown'||offline(e)||failed(e)?'bad':live(e)?'sky':e.pending?'warm':
    e.phase==='cleaned'?'':e.retained?'violet':'good'
  const phase=e=>{
    if (!e) return '待核实'
    if (e.neverCreated) return '未创建'
    if (e.phase==='cleaned' && e.profileKept) return '保留专用 HOME'
    if (offline(e)) return '等待节点回执'
    if (e.externalRemoval && e.phase==='stopped') return '容器已丢失'
    const s=e.session && state.managedSessions.find(s=>s.id===e.session)
    if (s?.status==='waiting_approval') return '等待审批'
    if (s?.status==='waiting_input') return '等待输入'
    if (e.phase==='awaiting_review' && !e.pending) return '已验收'
    if (e.busy && ['ready','stopped','awaiting_review'].includes(e.phase)) return '已排队'
    return phases[e.phase] || '待核实'
  }
  const badge=e=>chip(phase(e),rank(e))
  const tag=id=>{
    const e=find(id)
    return `<span class="env-tag">${icon(symbol(e?.mode),14)}${esc(e?mode(e.mode):'独立环境')} · ${esc(short(id))}</span>`
  }
  const link=id=>{
    const e=find(id)
    return `<button class="env-jump" data-action="env/open/${esc(id)}">${tag(id)}
      <span class="grow ell">${esc(e?phase(e)+' · '+short(e.baseline):'查看原环境')}</span>
      ${e?.pending?chip(e.pending+' 份待验收','warm'):''}${icon('next',15)}</button>`
  }
  let selection,revision=0,filter='all',pending=false
  function leave() {
    revision++
    selection=null
    filter='all'
    past=pastRows()
    Artifacts.leave()
  }
  const filters=[
    ['all','全部',()=>true],['live','使用中',live],['review','待验收',e=>e.pending>0],
    ['kept','已保留',e=>e.retained],['cleanup','可回收',e=>e.candidate],
    ['failed','异常',failed],['unknown','待核实',e=>e.phase==='unknown'||offline(e)],['closed','已回收',closed],
  ]
  const fact=(key,value)=>`<b>${key}</b><span class="path">${esc(value)}</span>`
  function list() {
    const current=state.environments || []
    const cursor=past.before===undefined?state.environmentHistory?.before:past.before
    const seen=new Set(current.map(e=>e.id))
    const all=[...current,...Array.from(past.rows.values()).filter(e=>!seen.has(e.id))]
    const total=state.environmentHistory?.total ?? all.length
    const active=all.filter(e=>e.copyPresent)
    const demo=state.demo?action('env/demo',pending?'正在创建…':'体验并行开发','small-btn','play',pending?'disabled':''):''
    const tools=`<div class="group">${demo}${!state.demo?action('env/orphans','检查孤立资源','small-btn','search'):''}</div>`
    if (!all.length) return `<div class="panel env-empty">
      <span class="env-illustration">${icon('layers',32)}</span>
      <h2>为任务准备独立的工作副本</h2>
      <p>从已提交的版本或筛选后的文件快照开始。<br>在这里查看差异和测试报告，验收后再回收。</p>
      <div class="group">${state.spaces.length?action('copy/new','新建环境','btn','plus'):action('spaceNew','添加来源工作区','btn','local')}${tools}</div>
      <div class="env-matrix">${[['worktree','独立 HEAD · 共享 Git 元数据'],['copy','筛选文件 · 不含 .git'],['docker','独立源码 · 限制资源和挂载']].map(
        ([m,d])=>`<div>${icon(symbol(m),21)}<b>${mode(m)}</b>${hint(d)}</div>`).join('')}</div></div>`
    const stat=(text,n)=>`<div><span>${text}</span><strong>${esc(n)}</strong></div>`
    const stats=`<section class="env-overview panel"><div class="env-stats">${stat('工作副本',active.length)}
        ${stat('使用中',all.filter(live).length)}${stat('待验收',state.counts.review)}${stat('文件总量',size(active.reduce((n,e)=>n+(e.bytes||0),0)))}
        </div>${tools}</section>`
    const visible=all.filter(filters.find(f=>f[0]===filter)[2])
    const tabs=`<div class="tabbar wrap">${filters.map(([key,label,test])=>filterTab('env/filter',key,label,
      key==='all'?total:['live','review'].includes(key)?all.filter(test).length:0,filter)).join('')}</div>`
    const more=cursor && (filter==='all' || filter==='closed')?
      action('env/older',past.loading?'正在读取…':'加载更早的回收记录','ghost','archive',past.loading?'disabled':''):''
    const row=e=>`<article class="env-row">
      <button class="env-main" data-action="env/open/${e.id}">
        ${round(symbol(e.mode),light(e))}
        <div class="grow">
          <div class="group"><h3 class="ell">${esc(heading(e))}</h3>${e.retained?chip('已保留','violet'):''}
          ${e.simulated?chip('模拟'):''}</div>
          <div class="ell sub">${esc(e.invalid?e.error:mode(e.mode)+' · '+(e.remote?e.node:'本机')+(e.template?' · '+e.template:''))}</div>
        </div>
        <div class="env-base"><code>${esc(short(e.baseline))}</code>${hint(e.invalid?'待人工核实':size(e.bytes)+' · '+relative(e.used || e.updated))}</div>
        ${badge(e)}
      </button>
      <div class="env-row-actions">
        ${e.latest?action('env/review/'+e.latest,e.pending?'查看成果 '+e.pending:'查看成果','small-btn','diff'):
          e.session?action('chat/open/'+e.session,'打开会话','small-btn','chat'):action('env/open/'+e.id,'查看详情','small-btn','eye')}
        ${square('env/open/'+e.id,'next','环境详情')}
      </div></article>`
    const footer=filter==='cleanup'?'仅列出没有活动引用和待验收成果的候选。回收前还会核实身份、归档和未保存修改。':
      '文件总量按最近一次检查的副本内容估算。已归档的成果单独保留。'
    return stats+`<section class="col env-list">${tabs}<div class="rows">${visible.map(row).join('') ||
      `<div class="env-no-match">当前没有符合条件的环境。${action('env/filter/all','查看全部','link')}</div>`}</div>
      ${more}${hint(footer)}</section>`
  }
  function trail(e,review=false) {
    return `<div class="env-trail">${e.mission?action('mission/open/'+e.mission,'返回超级任务','link','back'):action('env/list','所有环境','link','back')}${icon('next',13)}
      ${review?action('env/open/'+e.id,esc(heading(e)),'link ell'):`<b class="ell">${esc(heading(e))}</b>`}
      ${review?icon('next',13)+'<b>成果验收</b>':''}</div>`
  }
  function retention(e) {
    if (e.cleanup!=='none' || e.phase==='unknown' || live(e)) return ''
    return action('env/retain/'+e.id,e.retained?'解除保留':'保留环境','ghost','archive')
  }
  function continuation(e) {
    if (e.session) return action('chat/open/'+e.session,!e.mission && e.lifecycle==='open'?'继续会话':'查看会话','ghost','chat')
    if (!e.available) return ''
    return action('env/task/'+e.id,e.latest?'继续修改':'新建任务',e.latest?'ghost':'btn',e.latest?'edit':'plus')
  }
  function history(e) {
    const list=e.artifacts.map(a=>{
      const v=a.summary.views.cumulative
      return `<button data-action="env/review/${a.id}" class="row">
        ${round('diff',a.accepted?'good':'sky')}<div class="grow">
        <h3 class="ell">${a.job?'任务 #'+a.job+(a.turn?' · 会话轮次':''):'手动收集'} · ${esc(formatTime(a.created))}</h3>
        <small>${v.files} 个文件　<span class="added">+${v.added}</span>　<span class="deleted">−${v.removed}</span>　${a.summary.reports.length} 份报告</small></div>
        ${chip(a.accepted?'已验收':e.discarded?'已放弃':a.summary.complete?'待验收':'收集不完整',a.accepted?'good':e.discarded?'':a.summary.complete?'warm':'bad')}${icon('next',15)}</button>`
    }).join('')
    return `<section class="col"><div class="between"><h3>成果记录 · ${e.artifacts.length}</h3>
       ${e.pending?hint(e.pending+' 份待验收'):hint('按执行和轮次保留历史')}</div>
       <div class="rows">${list || '<div class="env-no-match">任务或会话结束后将在此显示成果。</div>'}</div></section>`
  }
  function details(e) {
    const p=e.plan,r=e.resources,t=p.template
    const source=p.source
    const available=e.cleanup==='none' && !e.busy && !live(e)
    const removed=e.cleanup==='cleaned'
    const needs=failed(e)||e.phase==='unknown'
    const canClean=!e.mission && !!r.copyId && e.plan.grants?.cleanup!==false && !e.busy && !e.retained && !live(e) && e.phase!=='unknown' && (!e.session || e.lifecycle==='archived') && (!removed || !!(r.profileId && !r.profileRemoved))
    const status=`<section class="panel env-info col">
      <div class="between wrap"><div class="group">${round(symbol(e.mode),light(e))}
        <div><h2>${esc(mode(e.mode))}</h2>${hint((e.remote?'Runner · '+e.node:'本机')+' · '+short(e.id)+(e.copyPresent?' · 副本 '+size(e.bytes):''))}</div>
        ${badge(e)}${e.retained?chip('已保留','violet'):''}</div>
        <div class="group wrap">${e.available && e.sessionAllowed?action('chat/new/'+e.id,'新建会话','ghost','chat'):''}${continuation(e)}</div></div>
      ${e.error?notice(esc(e.error),'error','warm'):''}
      ${r.externalRemoval?notice('登记的容器已在外部移除，无法继续执行。保留的副本仍可收集成果，回收需手动确认。','error','warm'):''}
      ${e.sessionCleared?hint('已清理本机会话记录。保留原环境和成果关联，无法继续原生会话。'):''}
      <div class="copy-facts">${fact('来源目录',source.root)}
        ${source.state?fact('创建时 HEAD',(source.state.branch || 'detached HEAD')+' · '+source.state.head):''}
        ${source.repo?.common && p.mode==='worktree'?fact('共享元数据',source.repo.common):''}
        ${fact('基线',source.revision?(source.base+' · '+source.revision):'文件快照 · '+source.snapshot)}
        ${fact('工作副本',r.neverCreated?'未创建任何副本':removed?'已回收 · 保留成果记录':r.work || '尚未登记路径')}
        ${t && r.profileId?fact('专用 HOME',r.profileRemoved?'已单独回收':r.removed?
          '仍保留原生历史和私有文件，可单独回收。':'位于工作副本之外，容器停止或移除后继续保留。'):''}
        ${fact('使用时间',formatTime(e.used || e.created)+' · '+(removed?'已结束':e.retained?'手动保留':e.autoCleanup?'到期且完成验收后按策略回收':
          formatTime(e.reviewAfter)+' 复核，手动回收'))}
        ${t?fact('容器',r.removed?'已移除':(r.containerId || '尚未登记 ID'))+fact('容器权限',
          t.name+' · UID '+t.uid+' · '+(t.network==='none'?'断网':'Bridge 可出站')+' · '+t.cpus+' CPU · '+t.memoryMiB+' MiB · '+t.pids+' PID'):''}
      </div>
      ${e.remote?notice('成果存放于原节点，仅同步摘要。离线时可查看上次登记。读取文件和导出需显式授权。','ssh'):''}
      <div class="group wrap env-actions">
        ${available&&!needs?action('env/inspect/'+e.id,'检查现场','small-btn','search'):''}
        ${available&&!needs && !e.mission && !e.currentRun?action('env/collect/'+e.id,'收集成果','small-btn','diff'):''}
        ${t && r.running && !e.busy?action('env/stop/'+e.id,'停止容器','small-btn','stop'):''}
        ${!removed && !e.busy?action('env/recover/'+e.id,'核实与恢复',needs?'btn':'small-btn','retry'):''}
        ${e.simulated && available && !needs?action('env/fault/'+e.id,'模拟异常','small-btn','error'):''}
        ${retention(e)}
        ${canClean?action('env/cleanup/'+e.id,'回收资源','danger','archive'):''}
      </div>
      ${!canClean&&!removed?hint(e.mission?'超级任务仍在使用此环境，结束任务后可以回收。':p.grants?.cleanup===false?'此环境的回收权限仅限节点管理员。':e.busy||live(e)?'仍有运行、排队或待核实任务。':e.phase==='unknown'?'请先核实环境与资源身份。':
        e.retained?'手动保留中，请先解除保留。':!r.copyId?'请先核实上次创建操作与实际资源。':'请先归档关联会话。'):''}
    </section>`
    const jobs=e.jobs.map(j=>action('job/'+j.id,'#'+j.id+' · '+esc(j.status==='succeeded'?'执行成功':jobTheme(j)?.[2] || j.status),'small-btn')).join('')
    const verbs={handoff:'交接核对',container_missing:'核实容器缺失',create:'创建环境',admit:'检查授权',execute:'执行',session_clear:'清理会话记录',collect:'收集成果',accept:'验收成果',retain:'保留',release:'解除保留',
      cleanup:'回收',recover:'核实恢复',docker_create:'创建容器',docker_start:'启动容器',docker_stop:'停止容器',export:'导出',inspect:'检查现场',stop:'停止'}
    const entries=e.operations.map(o=>`<div class="env-op"><span>${esc(verbs[o.kind] || o.kind)}</span>
      <span class="ell" title="${esc(o.detail)}">${esc(o.detail || short(o.id))}</span>
      ${chip(({pending:'处理中',done:'已完成',failed:'失败',unknown:'待核实'})[o.status] || o.status)}
      ${hint(formatTime(o.updated))}</div>`).join('')
    return `<div class="env-page col">${trail(e)}${status}${history(e)}
      ${jobs?`<div class="group wrap"><h3>关联任务</h3>${jobs}</div>`:''}
      <details class="env-logs"><summary>身份与操作记录</summary>
      <div class="copy-facts">${fact('环境 ID',e.id)}${fact('控制端',p.owner)}${fact('节点实例',p.instance)}
      ${fact('来源身份',source.repo?.commonId || source.sourceId)}${fact('副本身份',e.physical || '未核实')}
      ${fact('授权摘要',e.intent)}${t?fact('镜像 ID',t.imageId)+fact('原生历史',r.profileRemoved?'已移除':'独立 HOME · 单独回收'):''}</div>
      ${entries}</details></div>`
  }

  function cleanup(e) {
    const r=e.resources
    const copy=e.cleanup!=='cleaned' && (e.mode!=='docker' || r.removed || !r.containerId)
    const choices=[]
    if (r.containerId && !r.removed) choices.push(['container','移除已停止的托管容器','工作副本和原生历史将继续保留。'])
    if (r.profileId && r.removed && !r.profileRemoved) choices.push(['profile','删除专用 HOME 与原生历史','仍保留工作台的会话记录，无法继续原生会话。'])
    if (copy) choices.push(['copy','删除工作副本','已保存成果和历史仍然保留。原项目不会更改。'])
    const body=choices.map(([scope,title,info])=>{
      const locked=scope==='copy' && (e.retained || e.pending || r.incomplete)
      return `<div class="env-scope col"><h3>${esc(title)}</h3>${hint(info)}
        ${scope==='copy' && (locked || e.error)?notice(e.retained?'环境已保留，请先解除保留。':
          '请先验收全部成果。放弃后可能失去未归档的修改。','error','warm'):''}
        ${!locked?action('env/preview/'+scope,'预览回收','ghost','eye'):''}
        ${scope==='copy' && !e.retained && e.plan.grants?.discard!==false?`<details><summary class="caution">放弃未验收或未归档的变更</summary>
          ${hint('此操作不可撤销。原副本中的未归档文件会永久丢失。')}
          ${action('env/abandon/copy','预览放弃并回收','danger')}</details>`:''}</div>`
    }).join('')
    sheet('envCleanup','分项回收',group(tag(e.id),chip(heading(e)))+
      hint('每次只处理选中的一项，不会清理其他容器、分支、卷或已保存成果。')+body,
      action('dismiss','取消'),{e})
  }
  async function previewCleanup(scope,discard) {
    const old=currentSheet,e=old.e
    const data={id:e.id,scope,discard}
    const p=await rpc('environmentCleanup',{...data,dryRun:true})
    if (currentSheet!==old) return
    const label={profile:'专用 HOME 和原生历史',container:'托管容器',copy:'工作副本'}[scope]
    const body=notice(esc(discard?'将放弃未交付和未归档的修改，删除唯一副本。此操作不可撤销。':
      scope==='profile'?'将永久删除容器的专用 HOME，包括原生对话历史和私有文件。这些文件未收集到成果中。':
      '仅删除所选资源。已保存的成果与记录将继续保留。'),'error','warm')+
      `<div class="summary-grid">${fact('环境',heading(e)+' · '+short(e.id))}
      ${fact('执行节点',e.remote?e.node:'本机')+fact('回收范围',label)}
      ${fact('核实身份',p.identity)}${scope==='copy'?fact('副本内容',size(p.bytes)) + fact('路径',e.resources.work):''}
      ${scope==='profile' && p.bytes!=null?fact('磁盘占用',size(p.bytes)+'（估算），包含专用历史和私有文件'):''}
      ${fact('已保存成果',p.archives+' 份，待验收 '+p.awaiting+' 份')}
      ${fact('预览指纹',p.stamp)}</div>`
    const confirm=`<label class="group push"><input id="envAcknowledge" type="checkbox">${discard?'确认放弃尚未保存的修改并删除副本':'我已核对范围，确认删除'+label}</label>`
    sheet('envCleanup','确认回收'+label,body,confirm+action('dismiss','取消')+
      action('env/remove','确认回收','danger','','id="envDelete" disabled'),{e,consent:{...data,confirm:p.stamp}})
  }
  async function open(id,artifact) {
    if (modal.open) dismiss()
    if (page!=='environments') navigate('environments')
    Artifacts.leave()
    selection={id,artifact}
    $('#main').scrollTop=0
    await reload()
  }
  async function reload() {
    if (!selection) return
    const s=selection,version=++revision
    s.snapshot=JSON.stringify(find(s.id))
    s.loading=true
    if (!s.detail) $('#page').innerHTML=hint('正在读取环境登记…')
    try {
      const detail=await rpc('environmentDetail',{id:s.id})
      if (version!==revision || page!=='environments') return
      s.detail=detail
      if (s.artifact) return await Artifacts.open(detail,s.artifact)
      render()
    } catch (error) {
      if (version===revision) {
        $('#page').innerHTML=action('env/list','返回所有环境','link','back')+notice(esc(error.message),'error','warm')
      }
    } finally { if (version===revision) s.loading=false }
  }
  function render() {
    if (page!=='environments') return
    if (selection?.artifact || selection?.loading && !selection.detail) return
    const scroll=$('#main').scrollTop
    const expanded=$('.env-logs')?.open
    $('#page').innerHTML=selection?details(selection.detail):list()
    if ($('.env-logs')) $('.env-logs').open=!!expanded
    $('#main').scrollTop=scroll
  }
  function update() {
    const c=CopyChoice.current()
    if (c?.busy && c.key && $('#envOperation')) {
      const row=state.environments.find(e=>e.creationKey===c.key)
      if (row) $('#envOperation').textContent=phase(row)
    }
    if (page!=='environments' || !selection || selection.loading) return
    const snapshot=JSON.stringify(find(selection.id))
    if (snapshot!==selection.snapshot) reload().catch(report)
  }
  async function handle(cmd) {
    const [,op,id]=cmd.split('/')
    if (op==='demo') {
      if (pending) return
      pending=true
      render()
      try { await rpc('environmentDemo');toast('已创建三个独立的演示任务') }
      finally {pending=false;render()}
      return
    }
    if (op==='open') return open(id)
    if (op==='list') {
      revision++
      selection=null
      Artifacts.leave()
      render()
      $('#main').scrollTop=0
      return
    }
    if (op==='older') {
      const pageState=past
      const before=past.before===undefined?state.environmentHistory?.before:past.before
      if (!before || past.loading) return
      // Keep the previous page edge when a new cleanup arrives while the
      // user is reading history. Current, rechecked entries always win.
      for (const e of state.environments) if (closed(e)) past.rows.set(e.id,e)
      past.loading=true
      render()
      try {
        const result=await rpc('environmentHistory',{before})
        if (pageState!==past) return
        for (const e of result.rows) past.rows.set(e.id,e)
        past.before=result.before
      } finally {
        pageState.loading=false
        if (pageState===past) render()
      }
      return
    }
    if (op==='filter') { filter=id;render();return }
    if (op==='review') {
      const e=state.environments.find(r=>r.latest===id) || Array.from(past.rows.values()).find(r=>r.latest===id) || selection?.detail
      if (e) return open(e.id,id)
      return open((await rpc('artifactSummary',{id})).environment,id)
    }
    if (op==='orphans') {
      const rows=await rpc('environmentOrphans')
      const issues={staging:'发现未完成的收集临时目录',snapshot_changed:'快照对象目录缺失或被替换',
        unregistered_result:'成果目录与登记不匹配',unregistered_archive:'归档目录未登记',archive_changed:'成果、收集回执或内容摘要异常',
        unregistered:'副本目录未登记',unexpected_copy:'回收后路径重新出现',missing_or_replaced:'登记损坏、资源缺失或已被替换',
        unfinished:'副本准备尚未确认',unregistered_container:'带有本机标签但没有匹配的容器登记',engine_changed:'引擎身份已变化',
        missing_container:'未找到原容器或标签已变化',container_changed:'容器身份、挂载或运行状态已变化',engine_unavailable:'Docker 引擎暂不可用，容器尚未核实'}
      return sheet('envOrphans','本机孤立资源检查',
        notice('仅报告可能缺失、被替换或缺少登记的资源。不会根据名称或标签删除。')+
        (rows.length?rows.map(r=>`<div class="summary-grid">${fact('标识',r.id || r.containerId || 'Docker')}${r.artifactId?fact('成果',r.artifactId):''}${fact('异常',issues[r.issue] || '请核实现场')}</div>`).join(''):
          hint('当前受管资源未发现登记差异。')),action('dismiss','完成','btn'))
    }
    if (op==='remove') {
      if (!checked('envAcknowledge') || !currentSheet?.consent) throw new Error('请核对回收预览')
      const data=currentSheet.consent
      await rpc('environmentCleanup',data)
      dismiss()
      toast('所选资源已回收，已保存成果保留')
      return open(data.id)
    }
    if (op==='preview' || op==='abandon') return previewCleanup(id,op==='abandon')
    const e=selection?.detail
    if (!e || e.id!==id) return
    if (op==='task') return jobDraft({agent:e.agent,environment:e.id},e.space)
    if (op==='cleanup') return cleanup(e)
    if (op==='inspect') {
      const result=await rpc('environmentInspect',{id})
      const {usage}=result
      const allocated=(name,row)=>row?fact(name,(row.truncated?'至少 ':'')+size(row.allocated)):''
      return sheet('envInspection','现场检查',group(tag(e.id),chip(result.changed?'已有变更':'未发现变更',result.changed?'warm':'good'))+
        `<div class="summary-grid">${fact('来源',e.plan.source.root)}${fact('内容',result.files+' 个文件 · '+size(result.bytes))}
        ${fact('当前提交',result.head || '独立源码副本')}${fact('未收录',result.excluded+' 项')}
        ${result.container?fact('容器',result.container.running?'运行中':'已停止'):''}</div>`+
        (usage?`<div class="summary-grid">${allocated('工作副本',usage.work)}${allocated('归档与快照',usage.archive)}
        ${allocated('专用 HOME',usage.profile)}${fact('可用空间',size(usage.free))}</div>`+
        hint('按文件已分配块估算，单目录树最多统计 5 万项。共享 Git 元数据、镜像和导出文件另计。'):'')+
        result.warnings.map(v=>notice(esc(v),'error','warm')).join(''),action('dismiss','完成','btn'))
    }
    const task=({retain:'environmentRetain',collect:'environmentCollect',recover:'environmentRecover',
      stop:'environmentStop',fault:'environmentFault'})[op]
    if (!task) return
    const result=await rpc(task,{id,...(op==='retain'?{retain:!e.retained}:{})})
    if (op==='collect') return open(id,result.id)
    toast(({retain:e.retained?'已解除保留':'已保留环境',recover:'已核对原环境',stop:'已确认停止',fault:'已模拟连接中断'})[op])
    return reload()
  }
  document.addEventListener('change',event=>{
    if (event.target.id==='envAcknowledge') $('#envDelete').disabled=!event.target.checked
  })
  return {mode,symbol,phase,short,size,heading,tag,link,trail,continuation,retention,render,update,leave,open,handle,reload}
})()
