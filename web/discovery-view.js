'use strict'

window.DiscoveryPages=(()=>{
  const manual={choose:'选择文件夹',drop:'拖入',paste:'粘贴路径',scan:'目录查找',hint:'dsh 目录建议',retry:'重新检查'}
  const issues={
    missing:'目录已移动或删除',inaccessible:'无法访问，请检查权限或挂载状态',file:'请选择文件夹',
    protected:'工作台数据或受管副本，不能重复添加',overlap:'包含工作台资料或受管副本，请选择子目录',
    invalid:'路径无效',private:'工具资料或敏感目录，已跳过',ambiguous:'有多个旧登记，请在工作区核实',outside:'超出所选范围',
    scope:'请指定可访问的具体开发目录，避开主目录、受保护位置和链接',
    timeout:'已达查找时限，请缩小范围',absent:'未找到这个位置的记录，可手动添加',
    version:'工具版本尚未通过兼容性检查',sdk:'未找到通过校验的 Claude Agent SDK',
    changed:'工具或历史位置已变化，请重新打开发现页',
    index:'索引或配套文件不可用。可在原工具打开后重试，也可手动添加',
    protocol:'未能安全取得列表，请检查工具版本或手动添加',
  }
  const button=(cmd,label,style='ghost',ic='',off=false)=>action('discover/'+cmd,label,style,ic,off?'disabled':'')
  const name=(d,id)=>{
    const s=d.sources.find(s=>s.instance===id)
    if (!s) return manual[id] || '手动'
    return s.id==='codex'?AITools.title(s):s.id==='dsh'?'DeepSeek Harness':s.id==='pi'?'Pi':agentLabel(s.id)
  }
  const title=(step,heading,copy)=>`<div class="discover-title">
    <div class="between"><h1>${heading}</h1><ol class="discovery-steps" aria-label="发现项目的步骤">${['选来源','挑项目','核对资料','试任务'].map((label,i)=>
      `<li ${i===step?'aria-current="step"':''} class="${i<=step?'reached':''}"><b>${i<step?icon('check',13):i+1}</b>${label}</li>`).join('')}</ol></div>
    ${copy?`<p>${copy}</p>`:''}</div>`
  const empty=(heading,copy,ic='local')=>`<div class="discovery-empty">${round(ic,'good')}<h3>${heading}</h3><p>${copy}</p></div>`

  function choose(d) {
    const enabled=d.sources.filter(t=>t.stamp)
    const disabled=d.sources.filter(t=>!t.stamp)
    const hintDir=state.directoryHint
    const multi=d.rows.length>0
    const list=enabled.map(t=>`<div class="discover-source">
      <label><input type="checkbox" name="historySource" value="${esc(t.instance)}" ${d.allowed.has(t.instance)?'checked':''}>
        <strong>${esc(name(d,t.instance))}</strong></label>
      <details><summary>程序位置</summary><div class="path">${esc(t.path)}${t.version?' · '+esc(t.version):''}</div></details>
      <span class="path">${esc(t.location)}</span></div>`).join('')
    return title(0,multi?'补充项目':'发现项目','可以从工具记录中找回项目，也可以直接添加文件夹。确认清单后才会登记。')+`
    <div class="discover-columns">
      <section class="panel col discover-origins">
        <div class="flex">${round('layers','good')}<h2 class="grow">从 AI 工具找回</h2>${button('refresh','重新检测','link','retry')}</div>
        ${enabled.length?`<p>只在本机查看工作目录、更新时间和记录数。所选位置可能含多个账号的记录。</p>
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
    <div class="discover-privacy">${icon('shield',16)}<span>关闭窗口即清除候选，不调用模型，不授予执行权限。${enabled.length?'官方列表可能附带摘要，工作台随即丢弃。':''}${enabled.some(t=>t.id==='pi')?'Pi 仅读取 v3 会话首行。':''}</span></div>
    ${multi?`<div class="discover-footer">${button('results','返回 '+d.rows.length+' 个候选','ghost','back')}</div>`:''}`
  }

  const eligible=r=>!r.existing && !r.issue
  function filter(d) {
    const query=d.search.trim().toLowerCase()
    const rows=d.rows.filter(row=>(!d.source || row.sources.includes(d.source)) &&
      (!query || [row.label,row.root,row.alias,row.type,...row.markers,...row.sources.map(s=>name(d,s))].join(' ').toLowerCase().includes(query)))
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
          <span class="path">${esc(row.root)}</span>
          ${row.alias?`<span class="path discover-alias">来自 ${esc(row.alias)}${row.aliases>1?' 等 '+row.aliases+' 个别名':''}</span>`:''}
          ${row.notes.length?`<span class="discover-note">${esc(row.notes.join(' · '))}</span>`:''}</span></label>
      <div class="discover-history"><span>${row.sources.map(i=>esc(name(d,i))).join(' · ')}</span>${recent || hint(issue?'暂不可添加':'目录可用')}</div>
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
        empty('还没有候选项目','可重新选择工具，或直接拖入文件夹。'))}</div>`
  }
  function report(d) {
    const s=d.status
    const warnings=(s.results || []).filter(r=>r.issue).map(r=>`<div class="between">${notice(esc(name(d,r.source))+' · '+esc(issues[r.issue]),'error','warm')}
      ${button('again/'+r.source,'重新选择','link','retry')}</div>`)
    const notes=[s.canceled?'已取消，保留已找到的目录':'',s.issue?issues[s.issue]:'',
      s.skipped?'已跳过 '+s.skipped+' 项不可用记录或无效路径':'',s.truncated?'已达本轮上限，请缩小范围后重试':'',
      s.type==='scan'&&!s.issue?'本次已检查 '+s.visited+' 个目录':''].filter(Boolean)
    return warnings.join('')+(notes.length?notice(esc(notes.join(' · ')),'leaf'):'')
  }
  function results(d) {
    const sources=[...new Set(d.rows.flatMap(r=>r.sources))]
    return title(1,'选择要管理的项目','从下方勾选，或拖入更多文件夹。核对资料时才会读取所选项目的常用说明文件开头和小型 package.json。')+`
      ${report(d)}
      <div class="discover-filter">
        <label class="query">${icon('search',16)}<input type="search" id="discoverSearch" placeholder="搜索项目、目录或类型" aria-label="搜索项目" value="${esc(d.search)}"></label>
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
            `<span data-profile-status>${chip(p.edited?'已调整':'本机建议','sky')}</span>`}</div>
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
    return title(2,'核对项目资料','下方是本机规则生成的建议，可以直接确认，也可改名或补充一句职责。项目保留在原目录，工具记录只作参考。')+
      d.review.map(p=>reviewItem(d,p)).join('')+`
      <details class="discover-future"><summary>需要更深入的项目分析？</summary><p>这里使用本机规则。需要更多信息时，可在下一步明确选择项目和工具，预览一条分析任务，再决定是否批准。当前没有自动分析源码或对话。</p></details>
      <div class="discover-footer between">${hint('新增项目使用分析模式 · 个人上下文关闭')}
        <div class="group">${d.added.size?button('task','先用已添加项目','ghost','arrow'):''}
        ${pending?button('commit','确认添加 '+pending+' 个项目','btn','check'):button('results','返回清单','ghost','back')}</div></div>`
  }
  function matchText(d) {
    const m=d.match,chosen=d.added.get(d.project)
    if (!m) return d.manual && chosen?'已指定 '+chosen.label:'输入任务后，根据项目名称、职责和关键词匹配。'
    const recommended=m.space && d.added.get(m.space)
    const explain=recommended?'推荐 '+recommended.label+' · '+m.reason:
      m.code==='tie'?'有多个项目同分，请选择一个。':'线索不足，请选择项目或补充职责。'
    return explain+(d.manual && chosen?'　已指定 '+chosen.label:'')
  }
  function suggestion(d) {
    const s=d.added.get(d.project)
    const m=d.match
    const uncertain=m && !m.space
    const info=d.rows.find(r=>r.existing===d.project)
    return `<div class="discover-decision ${uncertain?'unsure':''}">
        <div class="between"><div class="grow">${icon(uncertain?'search':'leaf',16)} ${esc(matchText(d))}</div>
          ${d.manual && m?.space?button('auto','采用推荐','link','retry'):''}</div>
        ${uncertain && m.matches.length?`<p>${m.matches.slice(0,3).map(r=>esc(d.added.get(r.space).label+' · '+r.reason)).join('　')}</p>`:''}
      </div>
      ${s?`<div class="between"><div class="grow"><span class="path">${esc(s.root)}</span>
        <p>${esc(s.mode==='plan'?'分析模式':'允许修改文件')} · ${s.personal?'可附带个人资料':'个人上下文关闭'}${info?.count?' · 曾用 '+esc(info.sources.filter(i=>i.includes(':')).map(i=>name(d,i)).join('、')):''}</p>
      </div>${button('edit','补充职责','link','edit')}</div>`:''}`
  }
  function task(d) {
    const projects=[...d.added.values()]
    const candidates=state.onboarding.tools.filter(AITools.canChoose)
    const choices=candidates.map(t=>[AITools.choice(t),AITools.title(t)])
    const existing=d.editing && d.added.get(d.editing)
    return title(3,projects.length===1?'项目已就绪':projects.length+' 个项目已就绪','直接写下第一项任务，或先指定项目。只在这份清单中推荐，不调用模型。')+`
      <section class="panel col discover-task">
        ${area('你想完成什么？','discoverPrompt',d.prompt,'例如，排查退款回调重复，列出可能的原因和依据。')}
        <div class="discover-task-options">
          ${select('项目','discoverProject',[['','根据任务推荐'],...projects.map(s=>[s.id,s.label+' · '+s.root])],d.project)}
          ${select('这次使用的 AI 工具','discoverAgent',[['','稍后选择，先保存草稿'],...choices],d.agent)}
        </div>
        <div id="discoverMatch" class="col" aria-live="polite">${suggestion(d)}</div>
        ${existing?`<div class="discover-edit col"><h3>${esc(existing.label)}</h3>${profileFields(existing,'Edit')}
          <div class="group end">${button('editCancel','取消','ghost')}${button('update','保存并重新匹配','btn','check')}</div></div>`:''}
      </section>
      <div class="discover-footer between">${hint(candidates.length?'需要另行确认才会执行，历史工具不会自动选中。':'没有可用工具也能预览任务和保存草稿。')}
        ${button('preview','本地预览','btn','eye',!d.prompt.trim() || !d.project || !!d.editing)}</div>`
  }
  return {choose,results,progress,progressText,filter,candidates,eligible,review,task,suggestion,matchText}
})()
