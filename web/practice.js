'use strict'

// All document text is plain text. Only indexes in the simulated scenario
// cross the bridge, never a path or an approval for a workbench task.
window.Practice = (() => {
  function introduction() {
    const step=(ic,title,body)=>`<div class="row">${round(ic,'good')}<div><h3>${title}</h3><p>${body}</p></div></div>`
    return `<div class="guide-title"><h1>第一次和 AI Agent 合作</h1>
      <p>把要做的事告诉它，它可以查看你指定的文件、给出建议，并向你请求修改。</p></div>
      <section class="rows guide-intro">
        ${step('chat','说出你想要的结果','比如「请对照产品需求和开发计划，找出没做完的工作」。')}
        ${step('book','对照原文判断','点开文件依据，看看它有没有漏掉重要的事。')}
        ${step('shield','自己决定是否修改','先看它想改什么。你可以拒绝、补充要求，再查看修改前后的差异。')}
      </section>
      <div class="guide-footer">${hint('接下来使用临时文件模拟执行，无需账号或网络。')}${action('guide/practice','开始离线练习','btn','arrow')}</div>`
  }
  function compose(label,text,cmd,title,ready=true) {
    return `<div class="practice-compose"><label for="practiceText">${label}</label>
      <div class="flex"><textarea maxlength="300" rows="2" id="practiceText">${esc(text)}</textarea>
      ${action('practice/'+cmd,title,'btn','plane',ready?'':'disabled')}</div></div>`
  }
  function findings(s, prompt) {
    const source=s.source
    const tasks=s.findings.map((f,i)=>`<div class="practice-finding">
      <h3>${i+1}. ${esc(f.title)}</h3><p>${esc(f.detail)}</p><div class="tags">${f.lines.map((line,file)=>
        action('practice/source/'+file+'/'+i,esc(s.files[file].replace('.md',''))+' · 第 '+line+' 行',
          'citation','document',`aria-pressed="${source?.file===file && source?.item===i}"`)).join('')}</div>
    </div>`).join('')
    const evidence=source?`<div class="between"><strong>${esc(s.files[source.file])}</strong>${chip('原文','good')}</div>
      <div class="source-lines selectable">${source.lines.map((line,i)=>
        `<div class="${i+1===source.highlight?'chosen':''}"><span>${i+1}</span>${esc(line)}</div>`).join('')}</div>`:
      `<div class="practice-empty">${icon('book',32)}<h3>点开左侧的文件依据</h3><p>这里会显示对应的原文和行号。</p></div>`
    return `<div class="guide-title"><h1>找到两项未完成的工作</h1><p class="ell" title="${esc(s.question)}">你问的是「${esc(s.question)}」</p></div>
      <div class="practice-pair"><div class="panel">${tasks}</div><div class="panel practice-source" aria-live="polite">${evidence}</div></div>
      ${compose(source?'核对过依据了？接着请它安排下周的工作。':'先核对一处依据，再生成下周计划。',
        prompt ?? '请把这两项工作整理成下周计划。','plan','生成下周计划',!!source)}`
  }
  function body(s,prompt) {
    switch(s.phase) {
      case 'ask':
        return `<div class="guide-title"><h1>试着让它找出未完成的工作</h1>
          <p>你正在筹备一款徒步应用。请 AI 对照这两份文件，看看出发前还有哪些事要做。</p></div>
          <div class="panel practice-folder"><div class="group">${icon('local',19)}<strong>${esc(s.folder)}</strong>${chip('临时示例')}</div>
          <div class="practice-pair">${s.files.map((file,i)=>`<div class="group">${round('document',i?'sky':'good')}
            <div><h3>${esc(file)}</h3>${hint(i?'已完成和进行中的工作':'用户需要哪些功能')}</div></div>`).join('')}</div></div>
          ${compose('说出目标，可以直接发送这句话，也可以改成自己的说法。','请对照产品需求和开发计划，找出还没完成的工作，标出文件依据。','ask','发送')}`
      case 'findings': return findings(s,prompt)
      case 'permission':
        return `<div class="guide-title"><h1>允许这次修改吗？</h1><p class="ell" title="${esc(s.request)}">你的要求「${esc(s.request)}」</p>
          <p>${s.rejected?'请核对新计划，合适时再允许。':'试试先拒绝，再让它补上验收方法。你也可以直接允许。'}</p></div>
          <div class="panel practice-plan"><div class="between">${group(icon('document'),'<strong>'+esc(s.plan)+'</strong>')}${chip('尚未写入','warm')}</div>
            <div class="practice-pair"><div><h3>原文件</h3><pre class="reading">${esc(s.before)}</pre></div>
              <div><h3>建议改成</h3><pre class="reading">${esc(s.after)}</pre></div></div></div>
          <div class="guide-footer">${hint('只允许修改这个临时文件一次。')}
            ${group(action('practice/deny','拒绝修改','ghost','close'),action('practice/allow','允许本次','btn','check'))}</div>`
      case 'denied':
        return `<div class="guide-title"><h1>已拒绝，文件保持原样</h1><p>你可以让它改进计划，再重新决定。</p></div>
          <div class="panel practice-plan"><h3>${esc(s.plan)}</h3><pre class="reading">${esc(s.before)}</pre></div>
          ${compose('修改要求，试试加上验收方法，或把断点续传排在前面。','请重新生成下周计划，先安排断点续传，并写明每项的验收方法。','plan','重新生成')}`
      case 'review': {
        const previous=s.before.split('\n'), updated=s.after.split('\n')
        const rows=[...previous.filter(line=>!updated.includes(line)).map(line=>['removed','−',line]),
          ...updated.filter(line=>!previous.includes(line)).map(line=>['added','+',line])]
        return `<div class="guide-title"><h1>核对修改前后的差异</h1><p>已写入临时文件。对照你的要求，看看每项安排是否合适。</p></div>
          <div class="panel practice-plan"><div class="between">${group(icon('diff'),'<strong>'+esc(s.plan)+'</strong>')}${hint('− 删除　+ 新增')}</div>
            <div class="practice-diff selectable">${rows.map(([type,mark,line])=>`<div class="${type}"><b>${mark}</b>${esc(line)}</div>`).join('')}</div>
            <details><summary>查看修改后的完整文件</summary><pre class="reading">${esc(s.after)}</pre></details></div>
          <div class="guide-footer">${hint('确认后将清理练习文件。')}${action('practice/confirm','确认结果','btn','done')}</div>`
      }
      case 'complete':
        return `<div class="practice-complete">${sprite('success')}<h1>离线练习完成了</h1>
          <p>你查看了文件依据，${s.rejected?'拒绝后重新提出要求，':''}允许了一次改动，也检查了结果。</p>
          <p>临时文件已清理。可以接入 AI 工具，或先选自己的文件夹保存任务草稿。</p>
          <div class="group">${action('guide/write','开始真实任务','btn','arrow')}${action('guide/tools','接入 AI 工具','ghost','layers')}${action('guide/project','打开我的项目','ghost','local')}</div>
          <div class="group">${action('guide/practice','再练一次','link','retry')}${action('guide/exit','返回工作台','link','home')}</div></div>`
    }
  }
  function render(s,prompt) {
    const step=({ask:0,findings:1,permission:2,denied:2,review:3,complete:4})[s.phase]
    const steps=['描述目标','核对依据','决定修改','检查结果'].map((name,i)=>
      `<li class="${step>=i?'active':''}" ${step===i?'aria-current="step"':''}><b>${step>i?icon('check',14):i+1}</b>${name}</li>`)
    return `<ol class="practice-steps">${steps.join('')}</ol>${body(s,prompt)}`
  }
  return { introduction, render }
})()
