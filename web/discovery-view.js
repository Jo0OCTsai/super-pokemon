'use strict'

window.DiscoveryPages=(()=>{
  const manual={choose:'选择文件夹',drop:'拖入',paste:'粘贴路径',scan:'目录查找',hint:'dsh 目录建议',retry:'重新检查'}
  const issues={
    missing:'目录已移动或删除',inaccessible:'无法访问，请检查权限或挂载状态',file:'请选择文件夹',
    protected:'工作台数据或受管副本，不能重复添加',overlap:'包含工作台资料或受管副本，请选择子目录',
    invalid:'路径无效',private:'工具资料或敏感目录，已跳过',ambiguous:'有多个旧登记，请在工作区核实',outside:'超出所选范围',
    scope:'请指定可访问的具体开发目录，避开主目录、受保护位置和链接',
    timeout:'已达查找时限，请缩小范围',absent:'未找到这个位置的记录，可手动添加',
    version:'工具版本尚未通过兼容性检查',sdk:'指定的 SDK 未通过校验。取消 SPM_CLAUDE_SDK 后可直接读取 Claude Code 记录',
    changed:'工具或历史位置已变化，请重新打开发现页',
    index:'索引或配套文件不可用。可在原工具打开后重试，也可手动添加',
    protocol:'未能核对返回的目录或列表，请检查目标配置',
    connection:'无法连接，请核对 SSH 主机密钥、登录权限及目标端的 sh',
    docker:'无法访问容器，请核对 Docker 权限、运行状态与目标节点的 Unix 套接字',
    containerChanged:'容器 ID 已变，请核对原工作区并重新列出容器',
    runtime:'目标端缺少读取工具，请检查 Node.js 版本或改用目录查找',
    stat:'目标环境缺少可用的 stat，无法核对目录身份',
  }
  const button=(cmd,label,style='ghost',ic='',off=false)=>action('discover/'+cmd,label,style,ic,off?'disabled':'')
  const name=(d,id)=>{
    const s=d.sources.find(s=>s.instance===id)
    if (!s) return d.external.find(t=>t.instance===id)?.label || d.remoteCatalog.find(t=>t.id===id)?.label || manual[id] || '手动'
    return s.id==='codex'?AITools.title(s):s.id==='dsh'?'DeepSeek Harness':s.id==='pi'?'Pi':agentLabel(s.id)
  }
  const title=(step,heading,copy)=>`<div class="discover-title">
    <div class="between"><h1>${heading}</h1><ol class="discovery-steps" aria-label="发现项目的步骤">${['选来源','挑项目','核对资料','试任务'].map((label,i)=>
      `<li ${i===step?'aria-current="step"':''} class="${i<=step?'reached':''}"><b>${i<step?icon('check',13):i+1}</b>${label}</li>`).join('')}</ol></div>
    ${copy?`<p>${copy}</p>`:''}</div>`
  const empty=(heading,copy,ic='local')=>`<div class="discovery-empty">${round(ic,'good')}<h3>${heading}</h3><p>${copy}</p></div>`

  const needsHost=kind=>kind==='ssh' || kind==='ssh-docker'
  const needsContainer=kind=>kind==='docker' || kind==='ssh-docker'
  const ready=d=>(!needsHost(d.kind) || d.ssh.trim()) && (!needsContainer(d.kind) || d.container.trim())
  const where=target=>target?environment(target):'本机'
  const claudeNote=t=>t.id!=='claude'?'':`<span class="path discover-claude">${t.usesSdk?
    '使用指定的 SDK 列出项目，丢弃附带的摘要和首条消息。':
    '会话开头的片段可能含消息，不保存或传回正文。'}</span>`
  function positions(d) {
    return `<div class="discover-positions between">
      <div class="group" role="group" aria-label="查找位置">${['local','ssh','docker','ssh-docker'].map(kind=>
        action('discover/position/'+kind,kind==='local'?'本机':kindLabel(kind),'discover-position',kind,'aria-pressed="'+(kind===d.kind)+'"')).join('')}</div>
      ${d.rows.length || d.hints.length?button('results','返回清单'+(d.rows.length?' · '+d.rows.length:''),'link','back'):''}
    </div>`
  }
  function remote(d) {
    const ssh=needsHost(d.kind),docker=needsContainer(d.kind)
    const hosts=d.hosts || [...new Set(state.spaces.map(s=>s.ssh).filter(Boolean))]
    const list=d.containers || []
    const source=d.remoteCatalog.map(t=>`<label class="discover-remote-source">
      <input type="checkbox" name="remoteHistorySource" value="${esc(t.id)}" ${d.allowed.has(t.id)?'checked':''}>
      <span><strong>${esc(t.label)}</strong><span class="path">${esc(t.location)}</span>${claudeNote(t)}</span>
    </label>`).join('')
    return `<section class="panel discover-node col">
      <div class="discover-connection">
        ${ssh?`<div>
          <div class="between"><label for="discoverHost">SSH 别名或 user@host</label>${button('hosts','读取 SSH 别名','link','search')}</div>
          <input id="discoverHost" value="${esc(d.ssh)}" maxlength="255" placeholder="例如 dev-01" autocomplete="off">
          ${hosts.length?`<select id="discoverHosts" aria-label="选择 SSH 主机">${options([['',d.hosts?'选择主机 · '+hosts.length:'从已登记的主机选择'],...hosts.map(h=>[h,h])],d.ssh)}</select>`:''}
        </div>`:''}
        ${docker?`<div>
          <div class="between"><label for="discoverContainer">运行中的容器名称或 ID</label>
            ${button('containers',ssh?'列出远端容器':'列出本机容器','link','docker',ssh && !d.ssh.trim())}</div>
          <input id="discoverContainer" value="${esc(d.container)}" maxlength="128" autocomplete="off" placeholder="例如 api-dev">
          <select id="discoverContainers" aria-label="选择运行中的容器" ${list.length?'':'hidden'}>${options([['','选择容器 · '+list.length],
            ...list.map(t=>[t.container,t.container+' · '+t.containerId.slice(0,12)])],d.container)}</select>
        </div>`:''}
      </div>
      <div class="discover-connection-note" role="status">${hint(d.connectionNote || (ssh?
          '读取别名只查看本机 SSH 配置。连接需使用已信任、可免交互登录的主机。':'使用本机 Docker 引擎。只进入已运行的容器，并核对完整容器 ID。'))}</div>
    </section>
    <div class="discover-columns discover-remote">
      <section class="panel col">
        <div class="flex">${round('search','good')}<h2>在${docker?'容器':'远端主机'}内查找</h2></div>
        <p>只查看工程标记，跳过链接、隐藏目录和常见依赖。无需安装 Agent。</p>
        ${field('开发目录','discoverRemoteRoot',d.remoteRoot,docker?'例如 /workspace':'例如 ~/projects','maxlength="2048"')}
        <div class="between"><select id="discoverDepth" aria-label="查找深度">${options(['1','2','3','4'].map(n=>[n,'最多 '+n+' 层']),d.depth)}</select>
          ${button('remoteScan','连接并查找','btn','search',!ready(d) || !d.remoteRoot.trim())}</div>
        <details class="discover-scan" ${d.remotePaste?'open':''}><summary>已知目录，直接添加</summary>
          <textarea id="discoverRemotePaste" maxlength="210000" rows="3" aria-label="目标环境的项目路径" placeholder="每行一个绝对路径或 ~/ 下的路径">${esc(d.remotePaste)}</textarea>
          <div class="between">${hint('可添加没有工程标记的目录') }${button('remotePaths','连接并检查目录','ghost','eye',!ready(d) || !d.remotePaste.trim())}</div>
        </details>
      </section>
      <section class="panel col">
        <div class="flex">${round('layers','sky')}<h2>从目标工具找回</h2></div>
        <p>只读目标账号下所选记录。建议目标端使用 Node.js 24 及以上。</p>
        <div class="discover-catalog">${source}</div>
        ${button('remoteHistory','连接并读取所选记录','ghost','search',!ready(d) || !d.allowed.size)}
      </section>
    </div>
    <div class="discover-privacy">${icon('shield',16)}<span>只在所选环境运行只读检查。不会启动容器、安装程序、恢复会话或调用模型。核对资料和确认添加时会重新连接。</span></div>`
  }

  function environmentHints(d) {
    const pending=d.hints.map((h,i)=>({...h,i})).filter(h=>!d.source || d.source===h.source)
    if (!pending.length) return ''
    return `<section class="panel col discover-hints">
      <h3>ZCode 的外部项目线索</h3>
      ${hint('读取本机记录不会自动连接。先核对主机、容器和目录，再决定是否连接检查。')}
      ${pending.map(h=>`<div class="between"><details class="grow"><summary>${esc(where(h))}${h.port?' · 端口 '+h.port:''} · ${h.paths.length} 个目录</summary>
        ${h.paths.map(p=>`<p class="path">${esc(p)}</p>`).join('')}</details>
        ${button('location/'+h.i,'核对位置','small-btn','arrow')}</div>`).join('')}
    </section>`
  }

  function choose(d) {
    const heading=title(0,d.rows.length?'补充项目':'发现项目','选择项目所在的执行环境。核对清单并确认后才会登记。')+positions(d)
    if (d.kind!=='local') return heading+remote(d)
    const enabled=d.sources.filter(t=>t.stamp)
    const disabled=d.sources.filter(t=>!t.stamp)
    const hintDir=state.directoryHint
    const list=enabled.map(t=>`<div class="discover-source">
      <label><input type="checkbox" name="historySource" value="${esc(t.instance)}" ${d.allowed.has(t.instance)?'checked':''}>
        <strong>${esc(name(d,t.instance))}</strong></label>
      <details><summary>程序位置</summary><div class="path">${esc(t.path)}${t.version?' · '+esc(t.version):''}</div></details>
      <span class="path">${esc(t.location)}</span>${claudeNote(t)}</div>`).join('')
    return heading+`
    <div class="discover-columns">
      <section class="panel col discover-origins">
        <div class="flex">${round('layers','good')}<h2 class="grow">从 AI 工具找回</h2>${button('refresh','重新检测','link','retry')}</div>
        ${enabled.length?`<p>显示工作目录、更新时间和记录数。所选位置可能含多个账号的记录。</p>
          <div class="discover-catalog">${list}</div>
          ${button('history','允许读取所选记录','btn','search',!d.allowed.size)}`:
        empty('没有可直接读取的来源','可以选择或拖入多个项目，添加后直接预览任务。','leaf')}
        ${disabled.length?`<details class="discover-limits"><summary>暂不支持 · ${disabled.map(t=>esc(name(d,t.instance))).join('、')}</summary>
          ${disabled.map(t=>`<p><b>${esc(name(d,t.instance))}</b>　${esc(t.reason)}</p>`).join('')}</details>`:''}
      </section>
      <section class="panel col discover-manual">
        <div class="flex">${round('local','sky')}<h2>直接添加文件夹</h2></div>
        <div class="discover-drop">${button('choose','选择多个文件夹',enabled.length?'ghost':'btn','plus')}
          ${hint('也可从访达拖到这里，无需读取工具记录')}</div>
        ${hintDir?`<div class="flex"><span class="path grow">${esc(hintDir.path)}</span>${button('hint','使用 dsh 建议','small-btn')}</div>`:''}
        <label>粘贴路径，每行一个<textarea id="discoverPaste" maxlength="210000" rows="3" placeholder="~/workspaces/公司/后端&#10;~/projects/移动端">${esc(d.paste)}</textarea></label>
        <div class="between">${hint('支持中文和空格，每批最多 100 项')}${button('paste','查看目录','ghost','eye',!d.paste.trim())}</div>
        <div class="sep"></div>
        <details class="discover-scan" ${d.scan?'open':''}><summary>在一个开发目录内查找项目</summary>
          <p>只查找 Git 和常见构建标记。最多 4 层、2,000 个目录、30,000 个条目、400 个候选或 8 秒。跳过链接、隐藏目录和常见依赖。</p>
          <div class="flex"><input id="discoverRoot" aria-label="开发目录" value="${esc(d.scan)}" placeholder="例如 ~/workspaces">${button('root','选择目录','ghost')}</div>
          <div class="between"><select id="discoverDepth" aria-label="查找深度">${options(['1','2','3','4'].map(n=>[n,'最多 '+n+' 层']),d.depth)}</select>
          ${button('scan','开始查找','btn','search',!d.scan.trim())}</div>
        </details>
      </section>
    </div>
    <div class="discover-privacy">${icon('shield',16)}<span>关闭窗口即清除候选，不调用模型，不授予执行权限。${enabled.length?'官方列表可能附带摘要，工作台随即丢弃。':''}${enabled.some(t=>t.id==='pi')?'Pi 仅读取 v3 会话首行。':''}${enabled.some(t=>t.id==='zcode')?'ZCode 只查会话索引，不自动连接外部项目。':''}</span></div>`
  }

  const eligible=r=>!r.existing && !r.issue
  function filter(d) {
    const query=d.search.trim().toLowerCase()
    const rows=d.rows.filter(row=>(!d.source || row.sources.includes(d.source)) &&
      (!query || [row.label,row.root,row.alias,row.type,where(row.target),row.target?.containerId,...row.markers,...row.sources.map(s=>name(d,s))].join(' ').toLowerCase().includes(query)))
    const recent=(a,b)=>(b.at||0)-(a.at||0) || b.count-a.count
    const sorts={recent,frequent:(a,b)=>b.count-a.count || recent(a,b),name:(a,b)=>a.label.localeCompare(b.label,'zh-CN'),
      path:(a,b)=>a.root.localeCompare(b.root,'zh-CN'),default:(a,b)=>Number(eligible(b))-Number(eligible(a)) ||
        Number(!!b.recommended)-Number(!!a.recommended) || recent(a,b)}
    return rows.sort(sorts[d.order])
  }

  function candidate(d,row) {
    const active=d.selected.has(row.id)
    const issue=issues[row.issue]
    const time=row.at?new Date(row.at).toLocaleString('zh-CN',{year:'numeric',month:'short',day:'numeric'}):'时间未知'
    const recent=row.count?`<span class="history-date" title="${row.at?esc(new Date(row.at).toLocaleString('zh-CN')):'来源未提供更新时间'}">${esc(time)} · ${row.count} 条记录</span>`:''
    return `<article class="discover-row ${active?'picked':''} ${row.issue?'unavailable':''}">
      <label class="discover-check"><input type="checkbox" name="candidate" value="${row.id}" ${active?'checked':''} ${eligible(row)?'':'disabled'} aria-label="选择 ${esc(row.label)}">
        <span class="grow"><span class="tags"><strong>${esc(row.label)}</strong>
          ${row.recommended?chip('推荐 · '+row.recommended,'good'):''}${row.existing?chip('已登记','sky'):''}
          ${issue?chip(issue,'warm'):''}${row.type?chip(row.type):''}</span>
          ${row.target || d.external.length || d.hints.length?`<span class="discover-place path">${esc(where(row.target))}${row.target?.containerId?' · '+row.target.containerId.slice(0,12):''}</span>`:''}
          <span class="path">${esc(row.root)}</span>
          ${row.alias?`<span class="path discover-alias">来自 ${esc(row.alias)}${row.aliases>1?' 等 '+row.aliases+' 个别名':''}</span>`:''}
          ${row.notes.length?`<span class="discover-note">${esc(row.notes.join(' · '))}</span>`:''}</span></label>
      <div class="discover-history"><span>${row.sources.map(i=>esc(row.target?name(d,i).split(' · ').at(-1):name(d,i))).join(' · ')}</span>${recent || hint(issue?'暂不可添加':'目录可用')}</div>
      <div class="group">${row.existing && !issue?button('use/'+row.id,'进入','small-btn','arrow'):issue?button('retry/'+row.id,'重试','small-btn','retry'):''}
        ${button('ignore/'+row.id,'忽略','link')}</div></article>`
  }
  function candidates(d) {
    const rows=filter(d)
    const available=rows.filter(eligible)
    return `<div class="between discover-batch"><div class="group">
      ${button('all',available.length>100?'选择前 100 项':'全选可添加项','link','check',!available.length)}
      ${button('none','取消选择','link','',!d.selected.size)}</div>
      ${hint('显示 '+rows.length+' / '+d.rows.length+' 个 · 可添加 '+available.length+' 个')}</div>
      <div class="rows">${rows.map(row=>candidate(d,row)).join('') || (d.rows.length?
        empty('没有匹配的项目','试试其他名称、目录或来源。','search'):
        d.hints.length?'':empty('还没有候选项目','点「补充来源」更换执行环境、工具或开发目录。'))}</div>`
  }
  function report(d) {
    const s=d.status
    const warnings=(s.results || []).filter(r=>r.issue).map(r=>`<div class="between">${notice(esc(name(d,r.source))+' · '+esc(issues[r.issue]),'error','warm')}
      ${button('again/'+r.source,'重新选择','link','retry')}</div>`)
    const notes=[s.canceled?'已取消，保留已找到的目录':'',s.issue?issues[s.issue]:'',
      s.skipped?'已跳过 '+s.skipped+' 项不可用记录或无效路径':'',s.truncated?'已达本轮上限，请缩小范围后重试':'',
      ['scan','remoteScan','remotePaths'].includes(s.type)&&!s.issue?'本次已检查 '+s.visited+' 个目录':''].filter(Boolean)
    return warnings.join('')+(notes.length?notice(esc(notes.join(' · ')),s.issue?'error':'leaf',s.issue?'warm':''):'')
  }
  function results(d) {
    const sources=[...new Set([...d.rows.flatMap(r=>r.sources),...d.hints.map(h=>h.source)])]
    return title(1,'选择要管理的项目','请核对执行环境和路径。预览时仅本机项目读取常用说明文件开头和小型 package.json，外部项目只复核目录和工程标记。')+`
      ${report(d)}${environmentHints(d)}
      <div class="discover-filter">
        <label class="query">${icon('search',16)}<input type="search" id="discoverSearch" placeholder="搜索项目、目录或环境" aria-label="搜索项目" value="${esc(d.search)}"></label>
        <select id="discoverSource" aria-label="来源筛选">${options([['','全部来源'],...sources.map(id=>[id,name(d,id)])],d.source)}</select>
        <select id="discoverOrder" aria-label="排序">${options([['default','推荐优先'],['recent','最近更新'],['frequent','记录最多'],['name','项目名称'],['path','目录路径']],d.order)}</select>
        ${button('more','补充来源','ghost','plus')}
      </div>
      ${d.source?`<div class="between">${hint('关闭此来源只移除它提供的线索，已登记的项目不受影响。')}${button('remove','关闭此来源','link','close')}</div>`:''}
      <div id="discoverRows">${candidates(d)}</div>
      <div class="discover-footer between"><div class="group">${button('clear','清除候选','link','close')}
        ${d.added.size?button('task','使用已添加项目','link','arrow'):''}</div>
        <div class="group"><span id="discoverCount">已选 ${d.selected.size} 项</span>${button('review','核对项目资料','btn','arrow',!d.selected.size)}</div></div>`
  }
  function progressText(d) {
    const s=d.status
    if (s.phase==='connecting') return s.type==='containers'?'正在列出运行中的容器…':'正在连接并核对执行环境…'
    return (s.phase==='history'?'正在读取 '+name(d,s.current)+' 的列表':'正在检查目录')+' · '+s.records+' 条记录 · 已检查 '+s.visited+' 个位置 · 找到 '+s.size+' 个候选'
  }
  function progress(d) {
    return title(1,'正在发现项目','可以随时取消。已找到的目录会保留在本次清单里。')+`
      <div class="panel discover-wait">${round('search','good')}<p role="status" id="discoverProgress">${esc(progressText(d))}</p>
      <progress aria-label="正在查找"></progress>${button('cancel','取消发现','ghost','stop')}</div>`
  }

  const profileFields=(p,suffix)=>`<div class="discover-profile">
    ${field('简介或一句话职责（选填）','role'+suffix,p.summary,'这个项目负责什么？','maxlength="800"')}
    ${field('关键词（选填）','words'+suffix,p.keywords,'2 至 4 个，用逗号隔开','maxlength="360"')}</div>`
  function reviewItem(d,p) {
    const row=d.rows.find(r=>r.id===p.id)
    const ready=p.token && !p.error && !p.project
    return `<section class="panel col discover-item" data-candidate="${p.id}">
      <div class="between"><div class="grow">
        <div class="tags"><h3>${esc(p.project?.label || row.label)}</h3>${chip(row.type || '待检查')}
          ${p.project?chip(p.existing?'已登记 · 保留原配置':'已添加','good'):p.error?chip('待重试','warm'):
            `<span data-profile-status>${chip(p.edited?'已调整':row.target?'目录信息':'本机建议','sky')}</span>`}</div>
        ${row.target?`<p class="discover-place path">${esc(where(row.target))}</p>
          ${row.target.containerId?`<p class="path">容器 ID · ${esc(row.target.containerId)}</p>`:''}`:''}
        <p class="path">${esc(row.root)}</p></div>
        ${ready?field('项目名称','name'+p.id,p.label,'文件夹名','maxlength="64"'):''}
      </div>
      ${ready?profileFields(p,p.id)+`<p class="discover-basis">${esc(row.sources.map(i=>name(d,i)).join('、'))}　·　${esc(p.basis.join('、') || '未找到常用说明文件，职责可以留空')}</p>`:''}
      ${p.error?`<div class="between"><span class="error-text">${esc(p.error)}</span>
      ${p.retryDirectory?button('retry/'+p.id,'重新检查目录','ghost','retry'):
        button('recheck/'+p.id,'重新预览这一项','ghost','retry')}</div>`:''}
    </section>`
  }
  function review(d) {
    const pending=d.review.filter(p=>!p.error && !p.project).length
    return title(2,'核对项目资料','项目保留在原环境。可以改名或补充一句职责，外部项目不读取文档。确认时会重新核对目录。')+
      d.review.map(p=>reviewItem(d,p)).join('')+`
      <details class="discover-future"><summary>需要更深入的项目分析？</summary><p>这里使用本机规则。需要更多信息时，可在下一步明确选择项目和工具，预览一条分析任务，再决定是否批准。当前没有自动分析源码或对话。</p></details>
      <div class="discover-footer between">${hint('新增项目使用分析模式 · 个人上下文关闭')}
        <div class="group">${d.added.size?button('task','先用已添加项目','ghost','arrow'):''}
        ${pending?button('commit','确认添加 '+pending+' 个项目','btn','check'):button('results','返回清单','ghost','back')}</div></div>`
  }
  return {choose,results,progress,progressText,filter,candidates,eligible,review,ready,needsHost,needsContainer,issues}
})()
