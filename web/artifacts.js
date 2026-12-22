'use strict'

// The current review grants transient access to one artifact. File names,
// reports and patches stay out of the periodic state snapshot.
const Artifacts=(()=>{
  const views={cumulative:'累计变更',turn:'本轮变更',index:'暂存区',committed:'已提交'}
  const status={A:'新增',M:'修改',D:'删除',R:'重命名',T:'类型变化'}
  const safeName=s=>String(s).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
  const number=(n,sign)=>n==null?'':`<span class="${sign==='+'?'added':'deleted'}">${sign}${esc(n)}</span>`
  const counts=v=>v.binary===true?chip('二进制'):`<span class="diff-counts">${number(v.added,'+')} ${number(v.removed,'−')}</span>`
  const label=s=>`<span class="ell" title="${esc(safeName(s))}">${esc(safeName(s))}</span>`
  const fact=(k,v)=>`<b>${esc(k)}</b><span class="path">${esc(v)}</span>`
  let current
  const active=c=>current===c && page==='environments'
  function leave() { current=null }

  // Highlight just the visible, bounded text. Escape each source fragment
  // independently. File contents never become attributes, HTML or commands.
  function formatter(name) {
    const ext=name.split('.').at(-1).toLowerCase()
    if (!/^(?:[cm]?[jt]sx?|jsonl?|py|go|rs|java|swift|kt|cs|cpp|cc|c|h|rb|sh|bash|ya?ml|toml|sql)$/.test(ext)) return esc
    const token=/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/.*|#.*|\b(?:export|from|import|const|let|var|class|interface|def|fn|func|function|return|async|await|try|catch|raise|throw|new|if|else|for|while|case|switch|break|continue|in|as|is|public|private|struct|type|enum|impl|use|match|package|select|insert|update|where|into|values|and|or|not|true|false|null|none|undefined|\d+(?:\.\d+)?)\b/gi
    const hashComments=/^(py|rb|sh|bash|ya?ml|toml)$/.test(ext)
    let budget=2200
    return line=>{
      if (line.length>2048 || !budget) return esc(line)
      let html='',from=0
      for (const {0:value,index} of line.matchAll(token)) {
        const first=value[0]
        const note=first==='#' || first==='/'
        if (note && hashComments!==(first==='#')) break
        const kind=note?'comment':/["'`]/.test(first)?'string':/^\d/.test(first)?'number':'key'
        html+=esc(line.slice(from,index))+'<span class="syntax-'+kind+'">'+esc(value)+'</span>'
        from=index+value.length
        if (!--budget) break
      }
      return html+esc(line.slice(from))
    }
  }
  function codeLines(data,report,limit,raw,name) {
    if (data.binary) return notice(esc(data.text),'document')
    const text=data.text.replace(/[\u202a-\u202e\u2066-\u2069]/g,c=>safeName(c))
    const lines=text.split('\n')
    if (!report && !raw) {
      const first=lines.findIndex(line=>line.startsWith('@@ '))
      if (first>0) lines.splice(0,first)
    }
    if (lines.at(-1)==='') lines.pop()
    const render=formatter(name)
    let before,after
    const markup=lines.slice(0,limit).map((line,i)=>{
      let left='',right='',style=''
      const hunk=!report && /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (report) right=i+1
      else if (hunk) {
        before=Number(hunk[1])
        after=Number(hunk[2])
        style='hunk'
      } else if (line.startsWith('diff --git ')) {
        before=after=undefined
        style='file'
      } else if (before==null || line[0]==='\\') style='meta'
      else if (line[0]==='+') {right=after++;style='plus'}
      else if (line[0]==='-') {left=before++;style='minus'}
      else if (line[0]===' ') {left=before++;right=after++}
      return `<div class="diff-line ${style}">${report?'':`<i>${left}</i>`}<i>${right}</i><span>${report || left || right?render(line):esc(line)}</span></div>`
    }).join('')
    const more=lines.length>limit?action('artifact/more','展开下 '+Math.min(250,lines.length-limit)+' 行','link','down'):''
    return (markup?`<div class="diff-body mono selectable">${markup}</div>`:hint('文件内容为空。'))+
      (more?`<div class="diff-more">${more} ${hint('剩余 '+(lines.length-limit)+' 行')}</div>`:'')
  }
  function reader(c) {
    const report=c.report!=null
    const f=report?c.a.summary.reports[c.report]:c.page?.files[c.file-c.page.offset]
    if (!f) return `<div class="env-no-match">${c.loading?'正在读取清单…':'此版本没有文件差异。'}</div>`
    const meta=report?'选定文件':[
      status[f.status] || '其他',f.symlink?'符号链接':'',f.oldMode!==f.mode?f.oldMode+' → '+f.mode:''
    ].filter(Boolean).join(' · ')
    const data=c.data
    const cautions=[]
    if (data?.redacted) cautions.push('预览已遮盖疑似敏感信息')
    if (data?.truncated) cautions.push('预览已截断')
    const details=`<details class="diff-name"><summary>${label(f.name)}${report?'':counts(f)}</summary>
      <div class="copy-facts">${f.from?fact('原路径',safeName(f.from)):''}${fact('路径',safeName(f.name))}
      ${fact('类型',meta+' · '+Env.size(f.bytes))}${f.sha256?fact('SHA-256',f.sha256):''}</div>
      ${!report && !f.binary?action('artifact/raw',c.raw?'折叠 Git 文件头':'显示 Git 文件头','link','document'):''}</details>`
    const tests=report && f.tests
    const summary=tests?`<div class="report-counts group wrap">${chip('报告自述','sky')}
      <b>${esc(tests.passed)} 通过</b><b class="${tests.failed?'deleted':''}">${esc(tests.failed)} 失败</b>
      ${hint('跳过 '+tests.skipped+' · 待办 '+tests.todo+' · 共 '+tests.total+' 项')}</div>`:''
    return details+summary+(cautions.length?`<div class="diff-limit">${esc(cautions.join(' · '))}。导出前请核对原始内容。</div>`:'')+
      `<div class="diff-scroll ${c.wrap?'wrap-code':''}" tabindex="0" aria-label="${report?'报告或附件':'文件差异'}">${data?codeLines(data,report,c.limit,c.raw,f.name):
        c.error?'':hint('正在读取预览…')}</div>`
  }
  function fileList(c) {
    const {page:p,a,report}=c
    const v=a.summary.views[c.view]
    const reports=a.summary.reports
    const change=(f,i)=>`<button type="button" class="diff-item ${report==null && i===c.file?'selected':''}"
        data-action="artifact/file/${i}" aria-label="${esc(status[f.status]+' '+safeName(f.name))}">
        <span class="diff-mark mark-${esc(f.status)}">${esc(f.status)}</span>
        <span class="grow">${label(f.name)}${f.from?`<small>原 ${label(f.from)}</small>`:''}</span>
        ${f.binary?chip('二进制'):counts(f)}</button>`
    const files=p?.files.map((f,i)=>change(f,i+p.offset)).join('')
    const end=p?p.offset+p.files.length:0
    const pager=p && (p.offset || end<v.files)?`<div class="diff-pager between">
        ${action('artifact/previous','上一页','link','',c.pages.length?'':'disabled')}
        ${hint((p.offset+1)+'–'+end)}
        ${action('artifact/next','下一页','link','',end<v.files?'':'disabled')}</div>`:''
    return `<aside class="diff-files">${reports.length?`<h3>报告与附件 <small>${reports.length}</small></h3>
        ${reports.map((f,i)=>`<button class="diff-item ${i===report?'selected':''}" data-action="artifact/report/${i}">
        ${icon('document',15)}${label(f.name)}</button>`).join('')}`:''}
      <h3>文件变更 <small>${v.files}</small></h3>${files || hint(c.loading?'正在读取…':'没有差异')}${pager}</aside>`
  }
  function draw(c,preserve=true) {
    if (!active(c)) return
    const {e,a,view}=c
    const {summary:s}=a
    const v=s.views[view]
    const ready=c.authorized && !c.loading
    const top=$('#main').scrollTop
    const list=$('.diff-files')?.scrollTop || 0
    const body=preserve?$('.diff-scroll')?.scrollTop:0
    const left=preserve?$('.diff-scroll')?.scrollLeft:0
    const expanded=preserve && $('.diff-name')?.open
    const canClean=e.plan.grants?.cleanup!==false && !e.busy && !e.retained && e.phase!=='unknown' && (!e.session || e.lifecycle==='archived') && e.cleanup!=='cleaned'
    const tabs=Object.keys(views).filter(k=>s.views[k]).map(k=>filterTab('artifact/view',k,views[k],0,view)).join('')
    const title=a.job?'任务 #'+a.job+(a.turn?' · 会话轮次':''):'手动收集'
    const exportLabel=c.report!=null?'导出附件':'导出补丁'
    const status=a.accepted?chip('已验收','good'):e.discarded?chip('已放弃'):s.complete?chip('待验收','warm'):chip('不完整','bad')
    const source=`<div class="between wrap"><div class="group wrap">
      ${a.job?action('job/'+a.job,title,'link'):`<h3>${title}</h3>`}${status}${e.simulated?chip('演示'):''}
      ${hint(formatTime(a.created)+' · '+(e.remote?'Runner '+e.node:'本机'))}</div>
      ${Env.tag(e.id)}</div>`
    const tools=`<div class="group wrap review-actions">${Env.continuation(e)}${Env.retention(e)}
      ${canClean?action('env/cleanup/'+e.id,'回收资源','ghost','archive'):''}
      <span class="grow"></span>${action('artifact/export',exportLabel,'ghost','download',
        ready && s.complete && (c.report!=null || v.files) && !c.exporting?'':'disabled')}
      ${a.accepted||e.discarded?'':action('artifact/accept','验收成果','btn','check',ready && s.complete && !c.error?'':'disabled')}</div>`
    const details=`<details class="review-digest"><summary>来源与完整性</summary><div class="copy-facts">
      ${fact('成果 ID',a.id)}${fact('来源仓库',e.plan.source.root)}${fact('基线',e.baseline)}
      ${fact('最终提交',s.head || '文件快照')}${fact('快照',s.tree)}
      ${fact('所选补丁',views[view]+' · '+Env.size(v.bytes))}${fact('SHA-256',v.sha256 || '未生成')}
      ${fact('完整性',s.complete?'已归档'+(v.truncated?' · 部分预览已截断':''):'归档不完整，保留现场')}
      ${a.accepted?fact('验收时间',formatTime(a.accepted)):''}</div></details>`
    const warning=s.warnings.map(t=>e.simulated?hint(t):notice(esc(t),'error','warm')).join('')
    const issue=c.error?notice(esc(c.error)+' '+action('artifact/retry','重试','link','retry'),'error','warm'):''
    const pane=c.authorized?`<section class="panel diff-panel">${fileList(c)}<div class="diff-view">${reader(c)}</div></section>`:
      `<section class="panel col review-permit">${round('ssh','sky')}<h3>成果只保存在 ${esc(e.node)}</h3>
        ${e.plan.grants?.transfer===false?hint('节点未开放此环境的成果传输，请在节点核实。'):`${hint('本次仅授权读取此成果的文件清单与选中内容的预览。离开后需要重新授权，导出另行确认。')}
        ${action('artifact/permit','读取清单与选中差异','btn','shield')}`}</section>`
    $('#page').innerHTML=`<div class="col review-page">${Env.trail(e,true)}
      <section class="panel col review-summary">${source}
        <div class="between wrap"><div class="group wrap"><h2>${v.files} 个文件</h2>${counts(v)}
        ${v.binary?chip(v.binary+' 个二进制文件'):''}${hint(s.reports.length+' 份报告或附件')}</div>
        <div class="group">${hint('基线')}<code>${esc(Env.short(e.baseline))}</code>${details}</div></div>
        ${tools}</section>${e.simulated?'':warning}
      <div class="between wrap"><div class="tabbar wrap">${tabs}</div><div class="group">
        ${hint(c.report!=null?'报告与附件 · 仅文本预览':view==='turn'?'相对上一份成果':'相对创建时的基线')}
        ${c.data && !c.data.binary?action('artifact/wrap','自动换行','diff-wrap',c.wrap?'check':'','aria-pressed="'+c.wrap+'"'):''}</div></div>${issue}${pane}${e.simulated?warning:''}</div>`
    if ($('.diff-name')) $('.diff-name').open=!!expanded
    if ($('.diff-files')) $('.diff-files').scrollTop=list
    if ($('.diff-scroll')) {
      $('.diff-scroll').scrollTop=body
      $('.diff-scroll').scrollLeft=left
    }
    $('#main').scrollTop=top
  }
  async function load(c,offset) {
    if (!active(c) || !c.authorized) return
    const request=++c.request
    const valid=()=>active(c) && request===c.request
    c.error=c.data=null
    c.loading=true
    c.limit=250
    const opts={id:c.a.id,view:c.view,transfer:c.e.remote}
    try {
      if (offset!=null) {
        if (!offset) c.pages=[]
        c.offset=offset
        c.page=null
        c.file=offset
        c.report=null
        draw(c,false)
        const result=await rpc('artifactShow',{...opts,offset})
        if (!valid()) return
        c.page=result
        const first=result.files.findIndex(f=>!f.binary && !f.truncated && (f.added || f.removed))
        c.file=offset+Math.max(first,0)
        if (!result.total && c.a.summary.reports.length) c.report=0
      }
      draw(c,false)
      if (c.report==null && !c.page?.files.length) return
      const data=await rpc('artifactDiff',{...opts,...(c.report==null?{file:c.file}:{report:c.report})})
      if (valid()) c.data=data
    } catch(error) { if (valid()) c.error=error.message }
    finally {
      if (valid()) { c.loading=false;draw(c,false) }
    }
  }
  async function open(e,id) {
    const a=e.artifacts.find(row=>row.id===id)
    if (!a) throw new Error('该成果没有绑定到当前环境')
    if (current?.a.id===id) {
      current.a=a
      current.e=e
      return draw(current)
    }
    const c=current={e,a,view:'cumulative',authorized:!e.remote,request:0,wrap:true}
    if (c.authorized) return load(c,0)
    draw(c)
  }
  function consent(c,exporting) {
    const {a,e,report,view}=c
    const f=report!=null?a.summary.reports[report]:a.summary.views[view]
    const title=exporting?'导出'+(report!=null?'附件':'补丁'):'验收成果'
    const details=exporting?fact('文件',report!=null?safeName(f.name):views[view]+' · Git Patch')+
      fact('大小',Env.size(f.bytes))+fact('SHA-256',f.sha256):fact('累计变更',a.summary.views.cumulative.files+
        ' 个文件 · '+a.summary.reports.length+' 份报告或附件')+fact('范围','这份成果的全部版本')
    const body=notice(exporting?'将'+(e.remote?'从原节点传输并':'')+'保存原始字节到本机独立导出目录。文件可能包含敏感内容，不会执行补丁。':
      '仅标记这份成果通过人工验收。工作台会保留归档，不会合并、推送或修改原项目。'+
      (e.autoCleanup?'已授权在到期并满足条件时回收环境。':''),'shield',exporting?'warm':'')+
      `<div class="summary-grid">${fact('来源',Env.heading(e)+' · '+(e.remote?e.node:'本机'))}
      ${fact('成果 ID',a.id)}${details}</div>`
    const cmd=exporting?'artifact/save':'artifact/approve'
    sheet('artifactConsent',title,body,action('dismiss','取消')+action(cmd,'确认'+title,'btn','check'),{id:a.id,view,report,cmd})
  }
  async function handle(cmd) {
    const [,op,arg]=cmd.split('/')
    const c=current
    if (!c || !active(c)) return
    if (op==='permit') {c.authorized=true;return load(c,0)}
    if (!c.authorized) return
    if (op==='view' && c.a.summary.views[arg]) {c.view=arg;return load(c,0)}
    if (op==='previous' && c.pages.length && c.page) return load(c,c.pages.pop())
    if (op==='next' && c.page) {
      c.pages.push(c.page.offset)
      return load(c,c.page.offset+c.page.files.length)
    }
    if (op==='retry') return load(c,c.page?null:c.offset)
    if (op==='file' || op==='report') {
      c.report=op==='report'?Number(arg):null
      if (op==='file') c.file=Number(arg)
      return load(c)
    }
    if (op==='wrap') {c.wrap=!c.wrap;return draw(c)}
    if (op==='more') {c.limit+=250;return draw(c)}
    if (op==='raw') {c.raw=!c.raw;return draw(c,false)}
    if (op==='copy') {
      await rpc('copy',{text:currentSheet.path})
      dismiss()
      return toast('已复制导出路径')
    }
    if (op==='accept' || op==='export') return consent(c,op==='export')
    const s=currentSheet
    if (!s || s.cmd!==cmd || s.id!==c.a.id || s.view!==c.view || s.report!==c.report || s.busy) return
    s.busy=true
    try {
      if (op==='approve') {
        await rpc('artifactAccept',{id:s.id})
        if (currentSheet===s) dismiss()
        toast('已验收，归档继续保留')
        return Env.reload()
      }
      if (op==='save') {
        const result=await rpc('artifactExport',{id:s.id,view:s.view,report:s.report ?? undefined,transfer:c.e.remote})
        if (currentSheet!==s) return
        const body=notice('已核对完整性。请在新的干净副本中检查补丁或附件，再决定是否采用。','done')+
          `<div class="summary-grid">${fact('文件路径',result.path)}${fact('大小',Env.size(result.bytes))}
          ${fact('SHA-256',result.sha256)}</div>`
        sheet('artifactSaved','已导出到本机',body,action('artifact/copy','复制路径','ghost','copy')+
          action('dismiss','完成','btn'),{path:result.path})
      }
    } finally {s.busy=false}
  }
  return {open,leave,handle}
})()
