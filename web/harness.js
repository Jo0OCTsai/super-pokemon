'use strict'

// Advice is an explanation of the server preview. Only a choice key goes
// back to the service. Scope, capabilities and reasons are never trusted.
window.HarnessUI=(()=>{
  const modes={smart:'智能选择',prefer:'优先使用',fixed:'固定使用',legacy:'沿用原设置'}
  const names={once:'单次任务',read:'读取文件',write:'修改文件',commands:'运行命令',events:'结构化事件',tools:'工具调用',
    toolEvents:'工具事件',usage:'用量事件',interactive:'多轮交互',resume:'原生恢复',steering:'运行中追加',followUp:'轮后消息',
    approval:'交互审批',questions:'交互提问',mcp:'MCP',cancel:'取消'}
  const keyOf=t=>t.capabilities.version?t.instance:t.id+':command'
  const label=key=>{
    if (!key) return '待选择'
    const [id,kind]=key.split(':')
    const name=kind==='command'?agentLabel(id):AITools.name({id})
    return name+(kind==='command'?' · 命令配置':kind==='managed'?' · 托管':' · 外部')
  }
  function policyLabel(s) {
    const p=s.harness
    if (!p || p.mode==='legacy') return agentLabel(s.agent)+' · 原设置'
    return modes[p.mode]+(p.preferred?' '+label(p.preferred):'')
  }
  const local=s=>s?.kind==='local' && !state.demo && !draft?.environment && !CopyChoice.selected()
  const enabled=s=>local(s) && s.harness?.mode!=='legacy'
  const rows=a=>[...a.eligible,...a.unavailable]
  function optionsFor(s,selected,advice) {
    const entries=state.onboarding.tools.filter(t=>t.capabilities.version && t.detected)
      .map(t=>[t.instance,AITools.title(t)])
    for (const t of advice?rows(advice):[]) {
      if (t.installed && t.instance && !entries.some(([key])=>key===t.key)) entries.push([t.key,label(t.key)])
    }
    if (selected && AITools.selection(selected).instance && !entries.some(([key])=>key===selected))
      entries.push([selected,label(selected)+' · 请检查'])
    const choices=entries.map(([key,name])=>{
      const item=advice && rows(advice).find(t=>t.key===key)
      const tag=item && !item.eligible?'暂不可用':advice?.recommended===key && !advice?.manual?'推荐':''
      return [key,name+(tag?' · '+tag:'')]
    })
    const commands=agentOptions(s).filter(([key])=>state.agents[key]?.path || selected===key)
    const category=(title,items)=>items.length?'<optgroup label="'+title+'">'+options(items,selected)+'</optgroup>':''
    const auto=advice?.evidence==='tie'?'请选择一个工具':!choices.length?'接入后自动推荐':'按本次任务推荐'
    return options([['',auto]],selected)+category('安装实例',choices)+
      category('进阶 · 命令配置与独立环境',commands.map(([id,name])=>[id,name+' · 命令配置']))
  }
  function comparison(t,a) {
    const selected=t.key===a.selected
    const stateOf=v=>v==null?'未知':v?'支持':'未开放'
    const facts=Object.entries(names).map(([key,name])=>`<div><span>${name}</span><span>${t.declared.includes(key)?'有声明':'未知'}</span>
      <span>${stateOf(t.adapter[key])}</span><span>${t.verified.features.includes(key)?'有记录':'未知'}</span>
      <span>${t.effective[key]===true?'可请求':stateOf(t.effective[key])}</span></div>`).join('')
    const title=label(t.key)
    const reason=t.reason || t.why.join('，') || '满足本次所需能力'
    const source=t.sourceJob?action('harness/source/'+t.sourceJob,'查看任务 #'+t.sourceJob,'link','document'):''
    return `<div class="h-candidate">
      <div class="between"><div class="grow"><b>${esc(title)}</b>${t.version?'　'+esc(t.version):''}
        ${t.key===a.recommended?chip('推荐','good'):''}${hint(reason)}</div>
        ${selected?chip('当前选择'):t.eligible?action('harness/choose/'+t.key,'本次使用','small-btn'):''}</div>
      ${source?source+'<div id="h-history-'+t.sourceJob+'-'+t.id+'"></div>':''}
      ${selected && t.eligible?group(action('harness/fixed','此项目固定使用','link'),action('harness/prefer','设为项目首选','link')):''}
      <details class="h-facts"><summary>能力与检查记录</summary>
      ${hint('本机 · '+t.profile+(t.configuration?' · 配置标识 '+t.configuration.slice(0,10):'')+' · '+(t.protocol || '协议待确认'))}
      <small class="path">${esc(t.path || '本机未检测到')}</small>
      ${hint('版本'+(t.verified.version?'已查':'未知')+' · '+(t.account==='signedOut'?'尚未登录':t.verified.account?'上次检查已登录':'账号待核实')+' · '+
        (t.lastCheck?AITools.label(t.lastCheck.state)+' '+formatTime(t.lastCheck.at):'调用未验证'))}
      ${t.installed?hint(AITools.cost(t)+(t.model?' · '+t.model:'')):''}
      <div class="h-grid"><div><b>能力</b><b>官方</b><b>适配器</b><b>最近调用</b><b>本次配置</b></div>${facts}</div>
      ${hint('最近调用只列工具回报的事件。未记录的能力仍未知，文件内容和实际测试需另行核对。交互能力还取决于协议协商。')}
      </details></div>`
  }
  function details(a) {
    if (!a) return ''
    const list=rows(a)
    const reasons=Object.entries(names).filter(([key])=>a.needs.required.includes(key)).map(([,title])=>title).join('、')
    const hidden=list.filter(t=>!t.installed && t.key!==a.selected && t.key!==a.policy.preferred)
    const visible=list.filter(t=>!hidden.includes(t))
    const count=a.eligible.length
    return `<details id="hCompare"><summary>${count>1?'比较 '+count+' 个可用工具':'工具详情与其他候选'}</summary><div class="col">
      <div>${hint(a.needs.title+' · 需要'+reasons)}
      ${a.manual?hint('自动推荐 · '+(a.recommended?label(a.recommended)+' · ':'')+a.basis):''}
      ${a.policy.history?'':hint('已关闭本项目的工具历史推荐。')}</div>
      <label class="group"><input id="taskCommands" type="checkbox" ${draft.commands?'checked':''}>本次必须能执行命令</label>
      ${visible.map(t=>comparison(t,a)).join('')}
      ${hidden.length?'<details><summary>本机未检测到 · '+hidden.length+'</summary>'+hidden.map(t=>comparison(t,a)).join('')+'</details>':''}
      ${action('harness/policy/'+val('space'),'管理项目工具、历史与全局偏好','link','settings')}
    </div></details>`
  }
  function brief(a) {
    if (!a) return ''
    const extra=a.needs.notices.map(t=>hint(t)).join('')+
      (a.fallback && !a.manual && a.recommended?hint('请核对备选工具和费用，确认后才会执行。'):'')
    const restored=a.manual?action('harness/auto','恢复推荐','link','retry'):''
    const fixed=a.policy.mode==='fixed' && !a.manual && a.policy.preferred?.endsWith(':command')
    const command=fixed && rows(a).find(t=>t.key===a.policy.preferred && t.installed)
    const use=command && !a.needs.dialog && !a.needs.independent?action('harness/choose/'+command.id,'本次使用命令配置','link'):''
    const main=`<div class="h-why between" role="status"><span>${esc(a.summary)}</span>${restored}${use}</div>`
    const dialog=a.needs.dialog && !draft.parent && (!draft.id || draft.origin==='manual')?
      action('harness/dialog',a.needs.resume?'查看原会话':'用这段话新建会话','link','chat'):''
    return main+extra+dialog
  }

  async function policySheet(id,quick) {
    const dialog=currentSheet
    const resume=dialog?.kind==='draft'?taskState():null
    const data=await rpc('harnessPolicy',{space:id})
    if (dialog!==currentSheet) return
    const {policy:p}=data, s=space(id)
    const all=state.onboarding.tools
    const keys=[...new Set([...all.map(keyOf),...p.allowed || [],...p.excluded,p.preferred,data.preference].filter(Boolean))]
    const choices=keys.map(k=>[k,label(k)])
    const priorKey=keyOf(all.find(t=>t.id===s.agent && t.source==='external') || {id:s.agent,capabilities:{}})
    const mode=quick || (p.mode==='legacy'?'smart':p.mode)
    const chosen=quick?val('agent'):p.preferred
    const primary=chosen && chosen.includes(':')?chosen:chosen?chosen+':command':''
    const rows=keys.map(k=>{
      const tool=all.find(t=>keyOf(t)===k)
      const status=tool?.detected?(tool.version?tool.version+' · ':'')+AITools.label(tool.state):'未检测到'
      const value=p.excluded.includes(k)?'exclude':p.mode==='legacy'?k===priorKey?'allow':'off':p.allowed && !p.allowed.includes(k)?'off':'allow'
      return `<div class="between"><div class="grow"><b>${esc(label(k))}</b>${hint(status)}</div>
        <select class="h-allow" data-tool="${esc(k)}" aria-label="${esc(label(k))}的使用范围">
          ${options([['allow','允许'],['off','不在名单'],['exclude','排除']],value)}</select></div>`
    }).join('')
    sheet('harness','项目工具 · '+s.label,`<div class="col h-policy">
      ${p.mode==='legacy'?notice('此项目沿用升级前的 '+esc(agentLabel(s.agent))+' 设置。保存后才启用下方范围。','shield','warm'):''}
      <div class="cols">${select('选择方式','hMode',[['smart','智能选择'],['prefer','优先使用'],['fixed','固定使用']],mode)}
        ${select('指定安装','hPreferred',[['','请选择'],...choices],primary)}</div>
      <div id="hRule"></div>
      <h3>本机原目录允许的工具</h3>
      ${hint('只有检查通过的安装才参与自动推荐。命令配置需手动选择。排除始终生效，独立副本和远端须另行授权。')}
      <div class="h-list">${rows}</div>
      <label class="group"><input type="checkbox" id="hClosed" ${p.allowed || p.mode==='legacy'?'checked':''}>只允许名单中的安装，今后新增工具需要单独允许</label>
      <label class="group"><input id="hHistory" type="checkbox" ${p.history?'checked':''}>参考本项目中我标记有帮助的相似任务</label>
      <details ${data.preference?'open':''}><summary>全局偏好 · ${data.preference?esc(label(data.preference)):'未设置'}</summary>
        ${select('其他已启用智能选择的项目也参考此偏好','hGlobal',[['','无偏好'],...choices.filter(([k])=>!k.endsWith(':command'))],data.preference || '')}
        ${hint('本次手选和项目限制优先。清除偏好会保留固定要求、允许范围、排除项和项目知识。')}
        ${action('harness/clear','清除项目与全局偏好','link','retry')}</details>
      </div>`,action('dismiss','取消','link push')+action('harness/save',resume?'保存并返回任务':'保存设置','btn','check'),
      {data,resume})
    updateRule()
  }
  function updateRule() {
    const mode=val('hMode')
    $('#hPreferred').disabled=mode==='smart'
    $('#hRule').innerHTML=hint(({smart:'按任务能力、可用状态和已认可历史推荐。条件相同时由你选择。',
      fixed:'只允许指定的这一项。缺少安装、版本或账号失效时暂停，原会话也不能改用其他工具。',
      prefer:'通常用指定工具。不满足要求时说明原因，由你确认是否使用备选。'})[mode])
  }
  async function savePolicy() {
    const dialog=currentSheet,{data}=dialog
    const rows=$$('.h-allow')
    const list=value=>rows.filter(el=>el.value===value).map(el=>el.dataset.tool)
    const policy={mode:val('hMode'),preferred:val('hPreferred') || null,history:checked('hHistory'),
      allowed:checked('hClosed')?list('allow'):null,excluded:list('exclude')}
    const changed=await rpc('saveHarnessPolicy',{...data,policy,confirm:true,preference:val('hGlobal')||null})
    if (dialog!==currentSheet) return
    space(changed.space).harness=changed.policy
    dismiss()
    render()
    toast('工具设置已保存，执行仍需确认')
  }
  document.addEventListener('change',event=>{
    if (event.target.id==='hMode') updateRule()
    if (event.target.matches('.h-allow') && event.target.value==='off') $('#hClosed').checked=true
    if (event.target.id==='hClosed' && !event.target.checked)
      for (const el of $$('.h-allow')) if (el.value==='off') el.value='allow'
  })
  function part(item,i) {
    return `<label class="h-item"><input name="hPart" type="checkbox" value="${i}">
      <span><b>${esc(item.title)}</b>${item.author?' · '+esc(agentLabel(item.author)):''}
      <span class="reading selectable">${esc(item.text)}</span></span></label>`
  }
  async function inspectChanges(i) {
    const dialog=currentSheet
    const {packet}=dialog
    const area=$('#hDiff'+i)
    const {key,seal}=packet.items[i]
    const {items}=await rpc('taskTransfer',{id:packet.source,change:{key,seal}})
    if (currentSheet!==dialog || !area?.isConnected || area.dataset.inspected) return
    area.dataset.inspected='1'
    area.innerHTML=items.length?hint('仅展示可核验的小型文本改动，最多 24 个文件。内容可能敏感，请逐行检查后再勾选。')+
      items.map(item=>part(item,packet.items.push(item)-1)).join(''):
      hint('没有可交接的改动行。归档不可核验、文件过大、类型受限或检测到敏感内容时会跳过。')
  }
  async function transfer(id) {
    const dialog=currentSheet
    const packet=await rpc('taskTransfer',{id})
    if (dialog!==currentSheet) return
    const items=packet.items.map((item,i)=>part(item,i)+(item.canInspect?
      `<div class="col h-changes" id="hDiff${i}">${action('harness/changes/'+i,'查看可交接的改动行','small-btn','document')}</div>`:''))
    sheet('transfer','交给其他工具',`<div class="col h-transfer">
      <h3>${esc(labelOf(packet.space))} · 来自 ${esc(agentLabel(packet.agent))} 的任务 #${id}</h3>
      ${hint('只勾选要交出的内容。将新建一次独立分析，不转发聊天记录、原生会话标识或其他自动摘录。')}
      ${items.join('')}
      ${packet.answer?`<details><summary>从这次回答选择一段</summary>
        <textarea id="hAnswer" aria-label="原回答" readonly>${esc(packet.answer)}</textarea>
        ${action('harness/excerpt','使用选中文字','small-btn','copy')}
        ${area('回答选段','hExcerpt','','也可以在此粘贴一段连续原文',2400)}</details>`:''}
      ${area('交给新工具的要求','hRequest','请独立复核下列材料，核对原始依据，指出不确定之处和下一步建议。')}
      ${notice('接收工具可以按分析权限读取该项目。下一步可核对实际材料、原目录和费用。','shield')}
      </div>`,action('dismiss','取消','link push')+action('harness/prepare','预览交接任务','btn','arrow'),{packet})
  }
  function prepare() {
    const {packet}=currentSheet
    const parts=$$('input[name="hPart"]:checked').map(el=>{
      const {key,seal}=packet.items[Number(el.value)]
      return {key,seal}
    })
    const excerpt=val('hExcerpt').trim()
    if (!parts.length && !excerpt) throw new Error('请勾选要交接的材料，或指定回答选段。')
    if (excerpt && !packet.answer.includes(excerpt)) throw new Error('请使用原回答中连续的一段文字。')
    const prompt=val('hRequest').trim()
    if (!prompt) throw new Error('请填写希望新工具完成的任务。')
    const transfer={source:packet.source,parts,excerpt}
    jobDraft({prompt,transfer,parent:packet.source,relation:'transfer'},packet.space)
  }

  async function handle(cmd) {
    const [,kind,arg]=cmd.split('/')
    switch (kind) {
      case 'policy':return policySheet(arg)
      case 'fixed':case 'prefer':return policySheet(val('space'),kind)
      case 'clear':
        if (val('hMode')!=='fixed') {
          $('#hMode').value='smart'
          $('#hPreferred').value=''
        }
        $('#hGlobal').value=''
        return updateRule()
      case 'save':return savePolicy()
      case 'transfer':return transfer(Number(arg))
      case 'changes':return inspectChanges(Number(arg))
      case 'prepare':return prepare()
      case 'excerpt': {
        const answer=$('#hAnswer')
        const text=answer.value.slice(answer.selectionStart,answer.selectionEnd).trim()
        if (!text || text.length>2400) throw new Error('请先选中 1 至 2400 字的原回答。')
        $('#hExcerpt').value=text
        return
      }
      case 'choose':case 'auto':
        draft.requestedAgent=arg || null
        draft.automatic=!arg
        $('#agent').value=arg || ''
        return updateDraft(false)
      case 'dialog': {
        const resume=taskState()
        if (!draft.needsResume) return Chats.newSheet(null,resume)
        if (resume.prompt.trim()) await saveDraft(false)
        else dismiss()
        return Chats.forProject(resume.selected)
      }
      case 'source': {
        const panel=$('[id^="h-history-'+Number(arg)+'-"]')
        if (!panel) return
        if (panel.childElementCount) { panel.replaceChildren();return }
        const item=await rpc('job',{id:Number(arg)})
        if (!panel.isConnected || item.space!==val('space')) return
        if (item.feedback!=='useful') return updateDraft(false)
        panel.innerHTML='<div class="tint selectable">'+hint('已认可 · '+formatTime(item.updated))+
          '<div class="reading">'+esc(item.prompt)+'</div></div>'
      }
    }
  }
  return {label,local,enabled,policyLabel,brief,details,optionsFor,handle}
})()
