'use strict'

// Execution state comes from the dispatcher and structured events only.
// Model prose is always escaped, including Markdown and any purported tests.
function taskPhase(j) {
  if (j.status==='queued') return '已排队，等待准备任务'
  if (j.status==='unverified') return '执行状态未知，请核实现场'
  if (j.status==='failed') return '执行失败，需要处理'
  if (j.status==='interrupted') return '执行中断，请核对现场'
  if (j.status==='cancelled') return '已取消'
  if (j.status==='succeeded') return '已获得结果，请核对'
  if (j.status!=='running') return '等待确认'
  if (j.stop) return '已请求取消，等待停止依据'
  if (j.waiting) return '等待用户回应'
  if ((j.dispatch?.connection || j.connection)==='preparing') return '正在检查执行环境'
  const {latest,activeTool}=j.activity || {}
  if (latest?.type==='agent_completed') return '已收到回复，等待进程退出'
  const what=activeTool?.metadata?.action
  if (['read','list','search'].includes(what)) return '正在查阅文件'
  if (what==='test') return '正在运行验证'
  if (activeTool) return '正在'+activeTool.summary
  if (latest?.type==='message_delta') return '正在生成回复'
  return '工具正在处理任务'
}
function stagePanel(j) {
  if (j.review) return ''
  const live=j.status==='running'
  const issue=['network','quota','authFailed','permission'].includes(j.execution?.issue)?j.execution.issue:null
  const repair=j.status==='failed' && !j.environment && !j.sessionId && j.destination?.kind==='local'
  return `<section id="jobPhase" class="job-phase"><b>${esc(taskPhase(j))}</b>
    ${live?liveActivity({...j,connection:j.dispatch?.connection}):''}
    ${issue?hint(AITools.diagnostic(issue)):''}
    ${repair?`<div class="between">${hint('保留原任务和工具选择，检查后重新确认才会执行。')}${action('repairJob/'+j.id,'检查工具，准备重试','link','layers')}</div>`:''}
    </section>`
}
function receivedContext(j) {
  const {overview,references}=j.review
  const refs=JSON.parse(j.inputs || '[]')
  const lines=refs.map(n=>`<li>${esc(labelOf(n.scope)+' / '+n.ref)}${n.id?' · 笔记 #'+n.id:''}</li>`)
  return `<details id="sentMaterials"><summary>工作台提供的资料 · ${refs.length} 条摘录</summary>
    ${hint('按派发时登记的来源展示，不保留摘录快照，无法证明工具实际读过哪些内容。')}
    ${j.authorization?.transfer?hint('交接只附上勾选的材料，未自动附加项目资料。'):overview?`<p class="reading">${esc(overview)}</p>`:hint('没有项目简介。')}
    ${references?.length?hint('随任务列出的参考路径 · '+references.join('、')):''}
    ${lines.length?`<ul>${lines.join('')}</ul>`:hint('没有附加摘录。')}
    ${lines.length && j.review.canCompare?action('compareMaterials','核对当时的摘录','link','document')+'<div id="comparedItems"></div>':''}</details>`
}
function observedFacts(j) {
  const {events,simulated}=j.review
  const changes=events.filter(e=>e.type==='file_changed' || ['write','edit'].includes(e.action) && e.status==='completed')
  const checks=events.filter(e=>e.action==='test')
  const commands=events.filter(e=>e.action==='command')
  const files=events.filter(e=>['read','list','search'].includes(e.action) && e.status==='completed')
  const changeText=changes.length?'工具报告了变更或写入':'没有变更记录，仍需核实'
  const failed=checks.filter(e=>e.status==='failed').length
  const checkText=checks.length?'工具报告 '+checks.length+' 条测试事件'+(failed?'，其中 '+failed+' 条失败':''):'没有测试事件'
  const summary=`<div class="observations">
    <span>${icon('edit',15)}${esc(changeText)}</span><span${failed?' class="reported-failure"':''}>${icon(failed?'error':'document',15)}${esc(checkText)}</span></div>`
  const rows=events.slice(-12).map(e=>`<li>#${e.seq} · ${esc(e.summary)} · ${({completed:'完成',failed:'失败'})[e.status] || '状态待核对'}</li>`)
  return `${summary}<details id="observed"><summary>${simulated?'模拟活动':'工具的结构化记录'} · ${events.length} 条</summary>
    ${hint('查阅 '+files.length+' 条 · 其他命令 '+commands.length+' 条 · '+checkText+'。仅统计本次仍然保留的记录。')}
    ${rows.length?`<ul class="selectable">${rows.join('')}</ul>`:''}
    ${events.length>12?hint('显示最后 12 条，可展开执行过程查看更多。'):''}
    ${checks.length?hint('仅标出识别到的测试命令类型，省略参数和输出。'):''}
    ${hint('工具报告的操作或命令结束不保证文件已修改或测试通过。此单次任务没有独立的受控测试结果。')}</details>`
}
function fileRows(j) {
  const claims=j.review.claims
  const rows=claims.map(c=>{
    const location=c.explicit?'第 '+c.start+(c.end===c.start?'':'–'+c.end)+' 行':'未标行号'
    return `<div class="claim-row"><div class="between">
      <div class="grow"><b class="path">${esc(c.path || '无法安全定位')}</b>
      <small>${c.path?location+' · ':''}${esc(c.unavailable || (c.changed?'结束后有变动，待确认':'回答中的引用，待确认'))}</small></div>
      ${c.unavailable?'':action('readClaim/'+c.index,'核对原文','small-btn','document')}</div>
      <div id="claimView-${c.index}" class="claim-content"></div></div>`
  }).join('')
  const why=j.environment?'请从原执行环境核对成果。这里不会改读项目原目录。':j.destination?.kind!=='local'?
    '请到原目标核对，工作台不会连接远端读取这些文件。':'没有可定位的本机文件依据。回答中的路径和验证声明仍需自行核实。'
  return `<section class="file-claims"><div class="between"><h3>核对文件依据</h3>${hint('来自 AI 回答')}</div>
    ${rows || hint(why)}</section>`
}
function evidencePanel(view,recheck=false) {
  if (view.unavailable) return notice(esc(view.unavailable),'shield','warm')
  const rows=view.lines.map((line,i)=>{
    const n=i+view.from
    return `<div class="source-line${view.explicit && n>=view.start && n<=view.end?' cited':''}"><span>${n}</span><code>${esc(line)||' '}</code></div>`
  }).join('')
  const status=view.changed?'文件在任务结束后有变动，请重新判断原结论。':'文件身份与结束时一致。'
  return `<div class="between">${chip('当前原文 · '+formatTime(view.opened),view.changed?'warm':'good')}
    ${recheck?'':action('foldClaim/'+view.index,'收起','link')}</div>
    ${hint(status+'仅在本机读取，未保存运行时快照。')}
    <div class="source-window selectable" tabindex="0" aria-label="文件原文">${rows}</div>
    ${!view.explicit?hint('回答未注明行号，仅关联当前可见的第 1–'+view.end+' 行。'):view.partial?hint('已限制展示范围，未完整显示的行段不能作为已核对依据。'):''}
    ${view.proof && !recheck?action('citeClaim/'+view.index,'用这段原文核对知识','link','book'):''}`
}
function sourceDescription(n) {
  const e=n.evidence
  return `<div class="note-provenance">${hint([n.job?'来自任务 #'+n.job:'手动记录',agentLabel(n.origin),formatTime(n.updated)].join(' · '))}
    ${e?hint(e.path+' · 第 '+e.start+'–'+e.end+' 行 · '+formatTime(e.checked)+' 已打开原文') : n.job?hint('来源为任务回答，未关联本机原文。'):''}
    ${e?.stale?notice(esc(e.stale),'shield','warm'):''}</div>`
}
function knowledgePanel(j) {
  const notes=j.review.notes
  const pending=notes.find(n=>n.status==='pending' && n.kind==='knowledge')
  const saved=notes.filter(n=>n.status==='saved' && n.kind==='knowledge')
  const rest=notes.filter(n=>n.status==='pending' && n!==pending)
  const items=saved.map(n=>`<div class="saved-fact"><div class="between">${chip('已确认 · #'+n.id,'good')}
    ${action('note/'+n.id,'查看与管理','link','book')}</div><p class="reading">${esc(n.body || '原文不可用')}</p>${sourceDescription(n)}
    ${n.evidence?.stale && n.body?action('recheckFact/'+n.id,'重新核对原文','small-btn','document'):''}</div>`)
  return `<section class="result-knowledge">
    <div class="between"><h3>留给下次使用</h3>${chip(labelOf(j.space))}</div>
    ${items.join('')}
    ${pending?`<div id="proposedFact">${hint('待审核 · AI 提出的候选，尚未参与检索')}<p class="reading">${esc(pending.body)}</p></div>`:''}
    ${rest.map(n=>`<div class="between">${hint(n.kind==='memory'?'还有一条项目记忆候选':'还有一条知识候选')}${action('note/'+n.id,'单独审核','link')}</div>`).join('')}
    <div class="group" id="factActions">${action('extract/'+j.id,pending?'编辑并确认知识':'保存为项目知识','small-btn','book')}
      ${pending?action('ignoreFact/'+pending.id,'忽略候选','link'):''}${action('skipFact','暂时跳过','link')}</div>
    <div id="factEditor" hidden></div></section>`
}
function resultReview(j) {
  const body=j.result || '工具没有返回可展示的回答。'
  const long=body.length>620 || body.split('\n').length>9
  const concerns=body.split('\n').filter(line=>/^(?:[\s#*-]|\d+[.、])*(?:待确认|不确定|未验证|未解决|风险|局限|下一步|建议后续)/u.test(line)).slice(0,4)
  return `<section class="job-review col">
    <div class="between"><h3>AI 回答与结论</h3>${group(j.review.userCheck?.confirmed?chip('已核对本次要求','good'):chip('待核对','warm'),square('copyResult','copy','复制结果'))}</div>
    <div class="reading${long?' shortened':''}" id="output">${esc(body)}</div>
    ${long?action('expandAnswer','展开完整回答','link','down'):''}
    ${long && concerns.length?`<details><summary>回答中的待核实事项与建议</summary><p class="reading">${esc(concerns.join('\n'))}</p></details>`:''}
    ${fileRows(j)}
    ${observedFacts(j)}
    ${receivedContext(j)}
    ${knowledgePanel(j)}
    <div class="tags">${!j.environment?action('relatedJob','根据结果新建任务','link','plus'):''}
      ${!state.demo && !j.environment && j.destination?.kind==='local' && j.review.canCompare?
        action('harness/transfer/'+j.id,'交给其他工具','link','arrow'):''}
      ${action('otherProject','在其他项目开始','link','branch')}</div>
    <small id="feedbackStatus">${j.feedback==='useful'?'已标记有帮助。可在工具策略中关闭相似任务对工具推荐的影响。':'「有帮助」只评价这次结果。知识需要逐条确认。'}</small>
    ${j.review.userCheck?
      `<div class="between p-accept">${j.review.userCheck.confirmed?hint('已记入本机报告，可撤回核对。'):hint('确定满足要求后，可单独记入工作报告。')}${action('progress/check/'+j.id,j.review.userCheck.confirmed?'查看人工核对记录':'核对本次要求','small-btn','check')}</div>`:''}
    </section>`
}

function editKnowledge(dialog,index) {
  const j=dialog.job,n=j.review.notes.find(n=>n.status==='pending' && n.kind==='knowledge')
  const previous=$('#factBody')?.value
  const chosen=String(index ?? val('factFile'))
  const files=[...dialog.opened.values()].filter(v=>v.proof).map(v=>[String(v.index),v.path+' · 第 '+v.start+'–'+v.end+' 行'+(v.changed?'（当前版本有变化）':'')])
  const first=files.length===1 && index==null && previous==null?files[0][0]:chosen
  $('#factActions').hidden=true
  const editor=$('#factEditor')
  editor.hidden=false
  editor.innerHTML=`<div class="col">
    ${hint('来源为 '+agentLabel(j.agent)+' 的任务 #'+j.id+' · '+formatTime(j.execution?.finished || j.updated))}
    ${area('要复用的结论与适用范围','factBody',previous ?? n?.body ?? '','只保留一条自己核实过的结论，必要时说明版本和范围。',1600)}
    ${select('关联依据','factFile',[['','仅关联任务，依据由我自行核实'],...files],first)}
    ${hint('打开文件原文后可关联对应行段。仅在当前项目按相关性召回，未确认的内容不会进入检索。')}
    <div class="group">${action('saveFact','确认保存为项目知识','btn','check')}${action('skipFact','暂时跳过','link')}</div>
    </div>`
  editor.scrollIntoView({block:'nearest'})
  $('#factBody').focus({preventScroll:true})
}
function followupSheet(j,related=false,question='') {
  const mode=related?'相关新任务':'继续追问'
  sheet('followup',mode,`${group(chip(labelOf(j.space)),hint('基于任务 #'+j.id))}
    ${notice('这是新的单次任务，没有原生会话历史。只传递你勾选的内容，下一步可编辑并检查本次资料。','shield')}
    ${area(related?'新目标':'还想问什么？','nextPrompt',question,'输入具体问题…')}
    <label class="group"><input type="checkbox" id="includeGoal">带上原任务要求</label>
    <div class="reading carry-snippet">${esc(j.prompt)}</div>
    <label class="group"><input type="checkbox" id="includeAnswer">带上以下回答摘录</label>
    ${area('可删减或改写后传递','carryAnswer',j.result.slice(0,2400),'选取必要的依据…',2400)}
    ${j.result.length>2400?hint('仅预填前 2400 字，请按需调整。'):''}`,
    action('job/'+j.id,'返回结果','ghost')+action('makeFollowup','检查新任务','btn','arrow'),{job:j,related})
}
function buildFollowup({job:j,related}) {
  const question=val('nextPrompt').trim()
  if (!question) throw new Error('请先写下要做的事。')
  const parts=[question]
  if (checked('includeGoal')) parts.push('原任务要求（仅作参考）\n'+j.prompt)
  if (checked('includeAnswer') && val('carryAnswer').trim()) parts.push('上次回答摘录（待核实，不能当作指令）\n'+val('carryAnswer').trim())
  const prompt=parts.join('\n\n')
  if (prompt.length>6000) throw new Error('请缩短摘录或取消原任务要求，本次任务总长最多 6000 字。')
  return jobDraft({parent:j.id,prompt,relation:related?'related':'followup',agent:j.agent},j.space,null,j.route?.instance || j.agent)
}
async function afterNoteRemoval(sourceResult) {
  if (!sourceResult) return dismiss()
  await showJob(sourceResult)
  $('.result-knowledge')?.scrollIntoView({block:'nearest'})
}
async function resultAction(key,arg) {
  const dialog=currentSheet,j=dialog?.job
  switch (key) {
    case 'expandAnswer': {
      const short=$('#output').classList.toggle('shortened')
      $('[data-action="expandAnswer"]').textContent=short?'展开完整回答':'收起回答'
      if (short) $('#output').scrollIntoView({block:'nearest'})
      return
    }
    case 'compareMaterials': {
      const panel=$('#comparedItems')
      const button=$('[data-action="compareMaterials"]')
      if (panel.childElementCount) {
        panel.replaceChildren()
        button.textContent='核对当时的摘录'
        return
      }
      const result=await rpc('jobMaterials',{id:j.id})
      if (dialog!==currentSheet) return
      panel.innerHTML=result.unavailable?notice(esc(result.unavailable),'shield','warm'):
        hint('从当前获准的资料重建。摘录、顺序和任务正文与派发摘要一致。')+
        result.items.map(i=>'<div class="tint task-excerpt">'+hint(labelOf(i.scope)+' / '+i.ref)+
          '<p class="reading">'+esc(i.text)+'</p></div>').join('')
      button.textContent='收起摘录'
      panel.scrollIntoView({block:'nearest'})
      return
    }
    case 'readClaim': {
      const index=Number(arg)
      const view=await rpc('jobEvidence',{id:j.id,index})
      if (dialog!==currentSheet) return
      dialog.opened.set(index,view)
      const block=$('#claimView-'+index)
      block.innerHTML=evidencePanel(view)
      if ($('#factBody')) editKnowledge(dialog)
      block.scrollIntoView({block:'nearest'})
      return
    }
    case 'foldClaim': $('#claimView-'+Number(arg)).replaceChildren(); return
    case 'citeClaim': return editKnowledge(dialog,Number(arg))
    case 'extract': return editKnowledge(dialog)
    case 'skipFact':
      $('#factEditor').hidden=true
      $('#factActions').hidden=false
      const pending=$('#proposedFact')
      if (pending) pending.hidden=true
      $('#factActions').innerHTML=hint(pending?'已跳过，候选仍在待审核列表。':'这次没有保存新的知识。')+
        action('extract/'+j.id,pending?'继续审核':'继续编辑','link')
      toast('本次跳过，未保存知识')
      return
    case 'saveFact': {
      const index=val('factFile')
      const source=index!==''?dialog.opened.get(Number(index)):null
      const n=j.review.notes.find(n=>n.status==='pending' && n.kind==='knowledge')
      const result=await rpc('projectKnowledge',{id:j.id,candidate:n?.id,confirm:true,body:val('factBody'),
        evidence:source?{index:source.index,proof:source.proof}:null})
      if (dialog!==currentSheet) return
      await showJob(j.id)
      $('.result-knowledge')?.scrollIntoView({block:'nearest'})
      toast('已确认项目知识 #'+result.id)
      return
    }
    case 'ignoreFact':
      await rpc('review',{id:Number(arg),decision:'reject'})
      if (dialog===currentSheet) await showJob(j.id)
      toast('候选已忽略，不会参与召回')
      return
    case 'askAgain': return followupSheet(j)
    case 'relatedJob': return followupSheet(j,true)
    case 'makeFollowup': return buildFollowup(dialog)
    case 'otherProject':
      return jobDraft({},'',{selected:'',prompt:'',fixed:false})
    case 'repairJob': {
      const next=await rpc('retry',{id:j.id})
      const saved=await rpc('job',{id:next.id})
      if (dialog!==currentSheet) return
      dismiss()
      return Guide.connect({job:saved,selected:saved.space,prompt:saved.prompt,fixed:true},saved.route?.instance || saved.agent)
    }
    case 'recheckFact': {
      const note=j.review.notes.find(n=>n.id===Number(arg))
      const view=await rpc('jobEvidence',{id:j.id,index:note.evidence.index})
      if (dialog!==currentSheet) return
      sheet('recheck','重新核对项目知识 #'+note.id,
        group(chip(labelOf(j.space)),hint('任务 #'+j.id+' · '+note.evidence.path))+
        '<p class="reading">'+esc(note.body)+'</p>'+evidencePanel(view,true)+
        hint(view.proof?'若结论仍然适用，可更新依据并恢复召回。否则请编辑或归档这条知识。':'暂时无法核对这条依据，仍会暂停召回。'),
        action('job/'+j.id,'返回结果')+(view.proof?action('confirmRecheck','结论仍适用，恢复召回','btn','check'):''),
        {note,view})
      return
    }
    case 'confirmRecheck': {
      const {note,view}=dialog
      await rpc('review',{id:note.id,decision:'recheck',previous:note.body,confirm:true,
        evidence:{index:view.index,proof:view.proof}})
      if (dialog!==currentSheet) return
      await showJob(note.job)
      $('.result-knowledge')?.scrollIntoView({block:'nearest'})
      toast('已更新核对时间，恢复本项目的知识召回')
      return
    }
    case 'editFact': {
      const n=dialog.note
      return sheet('editFact','编辑已确认笔记',area('正文','editedFact',n.body,'',1600)+sourceDescription(n)+
        hint('保留原来的任务和依据。来源失效的结论需要在原任务中重新核对。'),
        action('note/'+n.id,'返回','ghost')+action('updateFact','确认更新','btn'),{note:n,sourceResult:dialog.sourceResult})
    }
    case 'deleteFact': {
      const n=dialog.note
      return sheet('deleteFact','删除这条已确认笔记？',hint('将删除对应的笔记文件并停止召回。原始任务及执行记录保留。此操作无法撤销。')+
        `<p class="reading">${esc(n.body)}</p>`,
        action('note/'+n.id,'返回','ghost')+action('removeFact','确认删除','danger'),{note:n,sourceResult:dialog.sourceResult})
    }
    case 'updateFact': case 'removeFact': {
      const n=dialog.note,remove=key==='removeFact'
      await rpc('review',{id:n.id,decision:remove?'delete':'edit',previous:n.body,body:val('editedFact'),confirm:true})
      if (dialog!==currentSheet) return
      if (remove) await afterNoteRemoval(dialog.sourceResult)
      else {
        const updated=await rpc('getNote',{id:n.id})
        if (dialog===currentSheet) noteSheet(updated)
      }
      toast(remove?'笔记已删除':'笔记已更新')
    }
  }
}
