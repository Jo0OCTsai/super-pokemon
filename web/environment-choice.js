'use strict'

// A pending isolation choice never resolves to direct execution. The
// environment and the later prompt each have their own confirmation.
const CopyChoice=(()=>{
  const direct='direct'
  const node=s=>s?.runner?'Runner · '+s.runner:'本机'
  const current=()=>currentSheet?.copy
  const active=slot=>!!slot && current()===slot && !!$('#envPicker')
  const ready=()=>!current() || (!current().busy && (current().mode===direct || !!current().selected))
  const selected=()=>current()?.selected?.id
  const value=()=>{
    if (!ready()) throw new Error('请先核对并创建独立环境')
    return selected()
  }
  function sync() {
    if (currentSheet?.kind==='draft') updateDraft(false).catch(report)
    if (currentSheet?.kind==='chatNew') Chats.syncEnvironment()
  }
  function invalidate() {
    for (const el of $$('#sendNow,#createChat,[data-action="draftOnly"]')) el.disabled=true
    if (currentSheet?.kind==='draft') {
      revision++
      draft.stamp=null
      $('#scopeSummary').innerHTML=''
      $('#preview').innerHTML=''
    }
  }
  const candidates=c=>(state.environments || []).filter(e=>e.space===c.s.id && e.agent===c.agent && e.available && (!c.chat || e.sessionAllowed))
  const approvedTemplates=c=>(c.caps?.templates || []).filter(t=>t.agents[c.agent] &&
    (!c.chat || c.caps.sessionTemplates?.[c.agent]?.includes(t.id)))
  function choices(c) {
    const {s,caps,agent}=c
    const entries=[]
    if (c.copyOnly && !c.standalone && !c.mode) entries.push(['',c.pinned?'请选择独立环境':'此 Agent 未授权'])
    else if (c.reselect && !c.mode) entries.push(['',caps?.direct===false?'节点仅允许独立副本':'请重新选择执行环境'])
    if (!c.standalone && !c.fixed && !c.copyOnly && caps?.direct!==false) entries.push([direct,'使用原工作区 · 不创建副本'])
    if (c.fixed && c.id) return [['use:'+c.id,'已绑定 · '+c.id.slice(0,8)]]
    if (c.standalone && !c.mode) entries.push(['','选择副本类型'])
    for (const m of caps?.modes ?? []) {
      if (m==='docker' && !approvedTemplates(c).length) continue
      if (c.chat && caps.remote && !caps.sessions) continue
      if (c.chat && m!=='docker' && currentSheet.choices?.find(a=>a.agent===agent)?.containerAvailable) continue
      if (caps.remote && agent!==s.agent && !c.pinned) continue
      entries.push([m,'新建 · '+Env.mode(m)])
    }
    if (!c.standalone) {
      for (const row of candidates(c)) entries.push(['use:'+row.id,'复用 · '+Env.mode(row.mode)+' · '+row.id.slice(0,8)])
      if (c.selected && !entries.some(([id])=>id==='use:'+c.selected.id))
        entries.push(['use:'+c.selected.id,'复用 · '+Env.mode(c.selected.mode)+' · '+c.selected.id.slice(0,8)])
    }
    return entries
  }
  function draw(c) {
    if (!active(c)) return
    const {s,caps}=c
    const modes=choices(c)
    const container=c.mode==='docker'
    const approved=approvedTemplates(c)
    const template=approved.find(t=>t.id===c.template) || approved[0]
    const use=c.mode.startsWith('use:')
    const disabled=c.busy || c.fixed
    const modeList=modes.map(([id,name])=>`<option value="${esc(id)}" ${id===c.mode?'selected':''}>${esc(name)}</option>`).join('')
    const prompt=s.runner && !caps && (!c.copyOnly || c.pinned) && !c.fixed ? action('copy/check','检查节点策略','small-btn','retry',c.busy?'disabled':''):''
    const header=`<div class="copy-pick"><label for="envMode">执行环境</label>
      <select id="envMode" ${disabled?'disabled':''}>${modeList}</select>${prompt}</div>`
    const issue=c.error || (c.copyOnly && !c.pinned?'请在 Runner 工作区为此 Agent 固定独立环境版本。':'') || (c.reselect && !c.mode && caps?.direct!==false?'工作区或 Agent 已变化，需重新选择执行环境。':'') || (caps?.reason || (caps?.remote && c.chat && !caps.sessions?'节点策略未开放独立会话。':''))
    let content=''
    if (c.selected) {
      const {plan:p,id,resources:r}=c.selected
      content=`<div class="copy-bound"><div class="between wrap">${group(icon(Env.symbol(p.mode)),chip(Env.mode(p.mode),'good'),
        `<code>${esc(id.slice(0,8))}</code>`)}${hint(node(s)+' · '+Env.short(p.source.revision || p.source.snapshot))}</div>
        <small class="path">${esc(r.work)}</small>
        ${hint(p.template?network(p.template)+' · '+p.template.name+' · UID '+p.template.uid:
          p.mode==='worktree'?'独立 HEAD 和索引，共享 Git 对象、引用与配置。':'独立文件目录，不含 .git。')}
        ${hint('保留至验收 · 只在此副本继续。原工作区不会自动同步。')}</div>`
    } else if (c.busy) {
      content=`<div class="copy-progress" role="status">${icon('busy')}<span id="envOperation">${esc(c.busy)}</span></div>`
    } else if (c.mode && c.mode!==direct && !use) {
      const advanced=`<details class="copy-advanced" ${c.advanced?'open':''}><summary>成果范围与保留设置</summary>
        <div class="col">${field('报告或其他成果的相对路径','envReports',c.reports?.[0] || '',
          '例如 reports/tests.xml','maxlength="240"')}
          ${area('其他路径（可选，每行一个）','envMore',(c.reports?.slice(1) || []).join('\n'),'不使用通配符',2800)}
          ${caps?.remote?hint('节点允许 · '+(caps.reports.join('、') || '仅变更与补丁')):''}
          ${field('保留期（天）','envDays',String(c.days ?? 7),'7','type="number" min="1" max="'+(caps?.days || 365)+'"')}
          ${template?.autoCleanup && container?`<label class="group"><input type="checkbox" id="envAuto" ${c.auto?'checked':''}>验收后允许按模板到期回收</label>`:''}
          ${hint('默认到期仅提醒检查。无论何时，未验收的成果都不会自动清除。')}</div></details>`
      const inputs=`<div class="cols">${field('基线版本','envBase',c.base || 'HEAD','HEAD、分支或提交 SHA','maxlength="240"')}
        ${container?select('容器模板','envTemplate',approved.map(t=>[t.id,t.name]),template?.id):
          `<div class="copy-host"><b>执行节点</b><div class="group">${icon(s.runner?'ssh':'local',16)}${esc(node(s))} · 宿主进程</div></div>`}</div>`
      const warnings=container && template?hint(template.image+' · '+network(template)+' · '+template.cpus+' CPU · '+template.memoryMiB+' MiB'):
        hint(c.mode==='worktree'?'适合可信仓库的并行开发。共享 Git 元数据，无法隔离宿主权限。':'Git 使用已提交版本，其他项目使用筛选后的快照。副本不包含 .git。')
      const consent=c.preview?authorization(c):''
      content=`<div class="copy-config col">${inputs}${warnings}${advanced}${consent}
        <div class="between">${hint(c.preview?'确认后只创建环境，任务与会话另行发送。':'检查仓库、磁盘和权限，不发送任务。')}
        ${c.preview?action('copy/create','确认创建环境','btn','check'):action('copy/preview','核对配置','small-btn','shield')}</div></div>`
    }
    $('#envPicker').innerHTML=header+content+(issue?`<small class="copy-warning">${esc(issue)}</small>`:'')
  }
  function network(t) {
    return t.network==='none'?'断网 · 仅回环':'Bridge · 可出站，无域名白名单'
  }
  function authorization(c) {
    const {plan:p,free}=c.preview
    const {source:s,template:t}=p
    const row=(label,content)=>`<b>${label}</b><span class="path">${esc(content)}</span>`
    const version=s.revision?s.base+' · '+s.revision:'文件快照 · '+s.snapshot
    const dirty=s.state?'排除暂存 '+s.state.staged+'、未暂存 '+s.state.unstaged+' 和未跟踪 '+s.state.untracked+' 项':'按当前文件快照复制'
    return `<section id="envConsent"><div class="between"><h3>核对授权</h3>${chip(p.simulated?'模拟资源':node(c.s),'good')}</div>
      <div class="copy-facts">
      ${row('创建',Env.mode(p.mode)+' · '+agentLabel(p.agent)+(p.version?' '+p.version:t?' '+t.agents[p.agent]:'')+' · '+modes[p.agentMode])}
      ${p.adapter?row('固定程序','自定义启动配置 · '+p.adapter.digest.slice(0,12))+(p.adapter.passEnv.length?row('额外变量',p.adapter.passEnv.join('、')):''):''}
      ${row('来源',s.root)}
      ${s.state?row('当前版本',(s.state.branch || 'detached HEAD')+' · '+Env.short(s.state.head)+(s.repo?.linked?' · 链接工作树':'')):''}
      ${row('基线',version)}${row('本地改动',dirty)}
      ${s.repo?row('Git 信息',p.mode==='worktree'?'独立 HEAD 与索引，共享对象、引用和配置。':'仅复制筛选后的源码，不挂载 .git。'):''}
      ${row('内容',s.files+' 个文件 · '+Env.size(s.bytes)+' · 已排除 '+s.excluded+' 项')}
      ${s.warnings.length?row('过滤',s.warnings.join('；')):''}
      ${row('副本目录',p.storage.root+' / 独立 ID'+(free?' · 可用 '+Env.size(free):''))}
      ${t?row('镜像',t.image+' · '+t.imageId)+row('权限',t.uid+':'+t.gid+' · 只读根目录 · '+t.workdir+
        (p.agentMode==='work'?' 可写':' 只读')+' · 独立 HOME 和临时目录')+
        row('资源',t.cpus+' CPU · '+t.memoryMiB+' MiB · '+t.pids+' PID')+row('网络',network(t))+
        row('凭据引用',t.credentials.join('、') || '不传递宿主凭据')+
        (t.bindAccess==='private-parent'?row('挂载兼容','宿主私有父目录内放宽副本和专用 HOME 的文件权限。'):''):
        row('权限','使用节点账号与宿主网络。独立副本不限制宿主文件访问。')}
      ${row('成果',p.reports.join('、') || '变更清单与补丁')}
      ${row('保留',p.days+' 天后'+(p.autoCleanup?'按授权回收已验收的闲置资源':'提醒检查，手动回收')+' · 不自动写回原项目')}
      </div>${p.grants?hint('成果原地保存 · '+(p.grants.transfer?'读取和导出需另行授权':'节点禁止传输')+' · '+(p.grants.cleanup?'授权手动回收':'仅节点管理员可回收')+(p.grants.sessions?' · 支持会话':' · 仅单次任务')+(p.grants.discard?' · 可确认放弃':'')):''}
      ${t?.network==='none'?hint('断网环境无法直接使用云端模型或下载依赖。'):''}</section>`
  }
  function defaults(c) {
    const t=c.mode==='docker' && approvedTemplates(c).find(t=>!c.template || t.id===c.template)
    c.template=t?.id
    c.reports=t?.reports ?? []
    c.days=Math.min(t?.days ?? 7,c.caps?.days ?? 365)
    c.auto=false
  }
  async function load(c,method,work) {
    if (!active(c) || c.busy || !c.s) return
    const lock=method!=='读取环境选项…'
    if (lock) invalidate()
    c.busy=method
    c.error=null
    draw(c)
    try { await work() }
    catch(error) {
      c.error=error.message
      c.preview=null
    } finally {
      c.busy=null
      if (active(c)) { draw(c);sync() }
    }
  }
  function mount(s,agent,id,standalone=false) {
    const box=$('#envPicker')
    if (!box) return
    const chat=currentSheet.kind==='chatNew'
    const old=current()
    const reselect=!!old && old.mode!==direct && !standalone
    if (AITools.selection(agent).instance) {
      if (reselect || id || standalone) {
        invalidate()
        currentSheet.copy={mode:''}
        box.innerHTML=hint('此安装仅支持本机原工作区。如需切换，请先返回原 Agent，明确选择使用原工作区。')
      } else {
        currentSheet.copy=null
        box.innerHTML=hint('此安装仅用于本机原工作区。')
      }
      return
    }
    if (!s || !agent) {
      if (reselect) invalidate()
      currentSheet.copy=reselect?{mode:''}:null
      box.innerHTML=reselect?hint('请先选择工作区和 Agent，再重新核对执行环境。'):''
      return
    }
    if (old?.s?.id===s.id && old.agent===agent && old.id===id) return
    const fixed=!!id
    const copyOnly=!!s.runner && s.agent!==agent
    const pinned=copyOnly && s.environmentAgents?.[agent]
    const mode=fixed?'use:'+id:standalone || reselect || copyOnly?'':direct
    const c=currentSheet.copy={s,agent,mode,chat,standalone,fixed,id,reselect,copyOnly,pinned}
    if (reselect || copyOnly) invalidate()
    if (s.container || s.ssh && !s.runner) {
      const note=s.container?'已有容器只支持原工作区。独立环境请登记宿主上的来源目录。':
        'SSH 直连使用原工作区。创建远端环境需先登记 Runner。'
      if (reselect || fixed) {c.error=note;draw(c)}
      else box.innerHTML=hint(note)
      return
    }
    draw(c)
    if (fixed) return choose(c)
    if (!s.runner) return loadCapabilities(c)
  }
  function loadCapabilities(c) {
    return load(c,'读取环境选项…',async()=>{
      c.caps=await rpc('environmentCapabilities',{space:c.s.id,agent:c.agent})
      if (!active(c)) return
      if (c.caps.direct===false && c.mode===direct) {
        c.mode=''
        c.reselect=true
        invalidate()
      }
      if (c.standalone && c.caps.modes.length) {
        c.mode=c.caps.modes.find(m=>m!=='docker' || approvedTemplates(c).length) || ''
        defaults(c)
      }
    })
  }
  function choose(c) {
    c.selected=c.preview=c.error=null
    invalidate()
    if (c.mode.startsWith('use:')) return load(c,'核对副本登记…',async()=>{
      const detail=await rpc('environmentDetail',{id:c.mode.slice(4)})
      if (c.chat && !detail.sessionAllowed) throw new Error('该环境没有交互会话授权或缺少兼容的 Agent')
      if (detail.agent!==c.agent || detail.space!==c.s.id || !detail.available) throw new Error('这个副本暂不可用，请核实占用与原环境。')
      c.selected=detail
    })
    defaults(c)
    draw(c)
    sync()
  }
  function capture(c) {
    c.base=val('envBase').trim() || 'HEAD'
    c.reports=[val('envReports'),...val('envMore').split('\n')].map(s=>s.trim()).filter(Boolean)
    c.days=Number(val('envDays'))
    c.auto=checked('envAuto')
    c.advanced=$('.copy-advanced')?.open
    c.template=val('envTemplate') || undefined
    return {space:c.s.id,agent:c.agent,mode:c.mode,base:c.base,template:c.template,reports:c.reports,days:c.days,autoCleanup:c.auto}
  }
  function standalone() {
    const allowed=state.spaces.filter(s=>!s.container && (!s.ssh || s.runner))
    if (!allowed.length) return sheet('envHelp','先登记来源目录',notice('请选择本机项目或 SSH + Runner 的宿主目录。'),
      action('dismiss','取消')+action('spaceNew','添加工作区','btn','plus'))
    const s=allowed[0]
    sheet('envNew','新建执行环境',`<div class="cols">${select('工作区','envSpace',allowed.map(s=>[s.id,s.label]),s.id)}
      ${select('执行 Agent','envAgent',draftAgents(s,true),s.agent)}</div><div id="envPicker"></div>`,action('dismiss','关闭'))
    mount(s,s.agent,null,true)
  }
  async function handle(cmd) {
    const c=current()
    if (cmd==='new') return standalone()
    if (!active(c) || c.busy || !c.s) return
    if (cmd==='check') return loadCapabilities(c)
    if (cmd==='preview') {
      const data=capture(c)
      await load(c,'正在核对仓库、基线和可用空间…',async()=>{
        c.preview=await rpc('environmentPreview',data)
        c.config=data
        c.key=crypto.randomUUID()
      })
      if (active(c)) $('#envConsent')?.scrollIntoView({block:'start'})
    }
    if (cmd==='create' && c.preview) {
      if (JSON.stringify(capture(c))!==JSON.stringify(c.config)) throw new Error('设置已变化，请重新核对')
      await load(c,'正在登记并准备独立副本…',async()=>{
        const result=await rpc('environmentCreate',{...c.config,key:c.key,stamp:c.preview.stamp})
        if (!active(c)) return
        if (!result.available) throw new Error('环境已登记，请在「执行环境」中核实状态')
        if (c.standalone) return Env.open(result.id)
        c.selected=result
        c.mode='use:'+result.id
        c.preview=null
      })
    }
  }
  document.addEventListener('change',event=>{
    const id=event.target.id
    const c=current()
    if (id==='envSpace' || id==='envAgent') {
      const s=space(val('envSpace'))
      if (id==='envSpace') $('#envAgent').innerHTML=options(draftAgents(s,true),s.agent)
      mount(s,val('envAgent'),null,true)
    } else if (active(c) && id==='envMode') {
      c.mode=val(id)
      if (c.mode && c.mode!==direct && currentSheet.kind==='draft') draft.fixed=true
      c.template=null
      choose(c)
    } else if (active(c) && id==='envTemplate') {
      capture(c)
      defaults(c)
      c.preview=null
      draw(c)
    }
  })
  document.addEventListener('input',event=>{
    const c=current()
    if (!active(c) || !c.preview || !event.target.closest('.copy-config')) return
    c.preview=null
    $('#envConsent')?.remove()
    const button=$('[data-action="copy/create"]')
    if (button) { button.dataset.action='copy/preview';button.textContent='重新核对配置' }
  })
  return {mount,handle,ready,value,selected,current}
})()
