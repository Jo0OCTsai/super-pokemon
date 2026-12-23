'use strict'
// Read-only views share a cursor with the CLI. Fetch each page when opened,
// keeping large timelines out of the workbench's live snapshot.
const MissionHistory=(()=>{
  const tabs={versions:'计划版本',attempts:'执行尝试',handoffs:'成果交接',grants:'授权记录',operations:'外部操作',events:'事件'}
  const actions={prepare:'准备环境',deliver:'核对输入',enqueue:'排队',discard:'清理暂存',done:'已完成',unknown:'待核实',
    pending:'待处理',waiting:'等待',demo:'演示控制',discard_failed:'清理失败',created:'创建目标',revision:'保存版本',grant:'授权',revoke:'撤销',receipt:'核对接收',
    read_report:'读取报告',selected:'更新摘要',rework:'返工',retry:'重试',unshare:'关闭共享',discard_retry:'重试暂存清理'}
  const btn=(key,text,cls='ghost',attrs='')=>action('mission/'+key,esc(text),cls,'',attrs)
  const close=()=>action('dismiss','关闭')
  function differences(m,note) {
    const d=m.diff,rev=m.plan?.revision
    if (!d || rev<2) return ''
    const settings=[[d.titleChanged,'名称'],[d.summaryChanged,'摘要'],[d.requirementsChanged,'目标、背景或验收'],
      [d.scopeChanged,'授权范围'],[d.budgetChanged,'预算'],[d.modeChanged,'自主程度']].filter(([on])=>on).map(([,n])=>n)
    const changed=[['任务信息',settings],['新增步骤',d.added],['移除步骤',d.removed],['内容或目标',d.changed],
      ['顺序变更',d.moved]].filter(([,items])=>items.length)
    return `<section class="mc-scope mc-revision"><h3>与 v${rev-1} 相比</h3>
      ${changed.length?changed.map(([name,items])=>note(name,items.join('、'))).join(''):hint('计划内容与授权范围一致')}
      ${note('重新核实',d.affected.join('、') || '无')}
      ${note('沿用完成记录',m.steps.filter(c=>c.inherited).map(c=>c.step).join('、') || '无')}</section>`
  }
  function entry(view,x,{names,grants,labels}) {
    const identify=k=>actions[k] || names[k] || k
    let title='',info='',link=''
    switch (view) {
      case 'versions':
        title='计划 v'+x.revision
        info='指纹 '+x.seal
        link=btn('version/'+x.revision,'核对版本','small-btn')
        break
      case 'attempts':
        title=x.step+' · 第 '+x.ordinal+' 次 · '+identify(x.status)+(x.stale?' · 已过期':'')
        info=x.reason || (x.job?'任务 #'+x.job:'') || MissionEditor.kinds[x.kind]
        link=btn('attempt/'+esc(x.id),'查看记录','small-btn')
        break
      case 'handoffs':
        title=labels[x.kind]+' · '+identify(x.status)
        info=x.reason || x.id
        link=btn('auditInput/'+esc(x.id),'核对回执','small-btn')
        break
      case 'grants':
        title=(grants[x.kind] || x.kind)+' · '+(x.revoked?'已撤销或过期':'已确认')
        info='对象 '+x.subject+(x.revoked?' · '+formatTime(x.revoked):'')
        break
      case 'operations':
        title=identify(x.kind)+' · '+identify(x.status)+' · 重试 '+x.retries+' 次'
        info=x.reason || x.id
        break
      default:
        title=[x.step,identify(x.kind)].filter(Boolean).join(' · ')
        info=x.detail===x.kind?'':x.detail
        if (x.kind==='grant' || x.kind==='revoke') {
          const [kind,...rest]=info.split(' · ')
          info=[grants[kind] || kind,...rest].join(' · ')
        }
    }
    return `<div class="mc-log-entry"><div class="between">${hint('v'+x.revision+' · '+formatTime(x.created || x.granted))}${link}</div>
      <b>${esc(title)}</b><div>${esc(info)}</div>
      ${['operations','grants'].includes(view)?raw(x):''}</div>`
  }
  const raw=x=>`<details><summary>查看完整记录</summary><pre class="mc-markdown">${esc(JSON.stringify(x,null,2))}</pre></details>`
  async function open(m,key,args,ui) {
    const current=currentSheet
    const initial={view:'versions',pages:[]}
    const previous=current?.audit ?? initial
    if (['version','attempt','auditInput'].includes(key)) {
      const params=key==='version'?{id:m.id,revision:Number(args)}:{id:args}
      const data=await rpc(({version:'mission',attempt:'missionAttempt',auditInput:'handoff'})[key],params)
      if (currentSheet!==current) return
      const note=ui.note
      let body,title
      if (key==='version') {
        const p=data.plan,s=p.spec
        title='只读计划 v'+p.revision
        body=`<h3>${esc(s.title)}</h3>`+note('目标',s.goal)+note('验收要求',s.acceptance.join(' · '))+
          note('工作区',s.scope.spaces.join('、'))+note('机器',s.scope.nodes.join('、'))+
          note('参与者',s.scope.agents.join('、'))+note('自主程度',MissionEditor.modeNames[s.mode])+differences(data,note)+
          note('版本指纹',p.seal)+raw(p)
      } else {
        title=key==='attempt'?'执行尝试':'交接与接收回执'
        body=key==='attempt'?note('步骤',data.step+' · 第 '+data.ordinal+' 次')+note('结果',data.reason || ui.names[data.status]):
          note('交接',data.scope.source.step+' → '+data.scope.target.step)+note('摘要',data.scope.sha256)+
          note('接收核对',data.receipt?.tree || '尚无接收回执')
        body+=`<pre class="mc-markdown">${esc(JSON.stringify(data,null,2))}</pre>`
      }
      return sheet('missionArchive',title,body,btn('audit/back','返回记录','ghost push')+close(),{audit:previous})
    }
    let {view,pages}=previous
    if (key==='history') ({view,pages}=initial)
    else if (args==='next') pages=[...pages,previous.next]
    else if (args==='prev') pages=pages.slice(0,-1)
    else if (args!=='back') {view=args;pages=[]}
    const result=await rpc('missionLog',{id:m.id,view,before:pages.at(-1),limit:16})
    if (currentSheet!==current) return
    const buttons=Object.entries(tabs).map(([k,label])=>btn('audit/'+k,label,k===view?'small-btn current':'small-btn',
      k===view?'aria-pressed="true"':'aria-pressed="false"')).join('')
    const footer=(pages.length?btn('audit/prev','上一页'):'')+hint('第 '+(pages.length+1)+' 页')+
      (result.next?btn('audit/next','下一页'):'')+'<span class="grow"></span>'+close()
    return sheet('missionHistory','版本与审计记录',
      `<div class="mc-log-tabs">${buttons}</div>`+(view==='versions' && !pages.length?differences(m,ui.note):'')+
      `<div class="mc-log">${result.items.map(x=>entry(view,x,ui)).join('') || hint('暂时没有记录')}</div>`,footer,
      {audit:{view,pages,next:result.next}})
  }
  return {open,differences}
})()
