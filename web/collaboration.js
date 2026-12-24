'use strict'
// Shared local picker. Selection lives outside the visible page so Chinese
// searches, paging and temporarily hidden rows never change the grant.
const ProjectChooser=(()=>{
  let model
  const btn=(key,title,cls='link')=>action('collab/pick/'+key,title,cls)
  function open({ids=[],available=state.spaces,title='选择项目',message='',limit=Infinity,done,back}) {
    const catalog=available.filter(s=>!s.container && (!s.ssh || s.runner) || limit===Infinity)
    model={catalog,selected:new Set(ids.filter(s=>catalog.some(p=>p.id===s))),limit,done,back,offset:0,query:''}
    catalog.sort((a,b)=>Number(model.selected.has(b.id))-Number(model.selected.has(a.id)))
    sheet('projectPicker',title,(message?notice(esc(message),'shield'):'')+
      `<div class="between">${field('查找已登记项目','pPickSearch','','名称、编号或职责')}
      <div class="group">${limit===Infinity?btn('all','选择全部'):''}${btn('clear','清空')}</div></div>
      <div class="between" id="pPickFooter"></div><div id="pPickResults" class="p-picks"></div>`,
      (back?btn('back','返回','link push'):action('dismiss','取消','link push'))+btn('apply','使用所选项目','btn'))
    $('#pPickSearch').addEventListener('input',e=>{
      if (e.isComposing) return
      model.query=e.target.value.trim().toLowerCase();model.offset=0;draw()
    })
    $('#pPickSearch').addEventListener('compositionend',e=>{
      model.query=e.target.value.trim().toLowerCase();model.offset=0;draw()
    })
    $('#pPickResults').addEventListener('change',e=>{
      const el=e.target
      if (el.checked) model.selected.add(el.value)
      else model.selected.delete(el.value)
      count()
    })
    draw()
  }
  function count() {
    const n=model.selected.size
    $('#pPickCount').textContent='已选 '+n+(model.limit===Infinity?' 个项目':' / '+model.limit)
    $('[data-action="collab/pick/apply"]').disabled=!n || n>model.limit
  }
  function draw() {
    const {catalog,query,offset,selected}=model
    const list=catalog.filter(s=>[s.id,s.label,s.summary].join(' ').toLowerCase().includes(query))
    $('#pPickResults').innerHTML=list.slice(offset,offset+40).map(s=>
      `<label class="p-project-check"><input type="checkbox" value="${esc(s.id)}" ${selected.has(s.id)?'checked':''}>
      <span class="grow"><b>${esc(s.label)}</b> ${hint(s.id+' · '+(s.runner || kindLabel(s.kind)))}
      <small class="ell">${esc(s.summary || '尚未填写项目职责')}</small></span></label>`).join('') ||
        hint('没有符合条件的项目。请核对搜索内容和允许的工作区。')
    $('#pPickResults').scrollTop=0
    $('#pPickFooter').innerHTML=`<b id="pPickCount"></b>${group(offset?btn('prev','上一页'):'',hint('符合 '+list.length+' 项'),
      list.length>offset+40?btn('next','下一页'):'')}`
    count()
  }
  function handle(key) {
    if (key==='apply') return model.done([...model.selected])
    if (key==='back') return model.back()
    if (key==='next') model.offset+=40
    if (key==='prev') model.offset-=40
    if (key==='all') model.selected=new Set(model.catalog.map(p=>p.id))
    if (key==='clear') model.selected.clear()
    draw()
  }
  return {open,handle}
})()

const Collaboration=(()=>{
  const btn=(key,title,cls='ghost',ic='')=>action('collab/'+key,title,cls,ic)
  const titles={contract:'核对跨项目接口',delivery:'开发、测试与独立审查',organize:'从待办整理核对计划'}
  const describes={contract:'分别检查接口定义与调用方，只比较逐项授权的摘要。',
    delivery:'按项目安排开发，验收变更后交给受控测试和不同工具审查。',organize:'逐个项目核对事项，保留证据和未解决的问题。'}
  let form
  function start(ids=[],items=[]) {
    if (!state.spaces.length) return showSpace()
    form={ids,items}
    sheet('collab','组织下一步工作',`<div class="rows">${Object.keys(titles).map(k=>
      `<button class="row" data-action="collab/choose/${k}">${round(k==='delivery'?'branch':k==='contract'?'diff':'check','good')}
        <span class="grow"><b>${titles[k]}</b>${hint(describes[k])}</span>${icon('next',15)}</button>`).join('')}</div>`+
      hint('预览使用本机规则。保存版本时才核对节点和基线，批准计划后仍需单独启动。'),
      action('dismiss','取消','link push')+action('mission/new','自行编排','ghost','plus'))
  }
  function choose(type,ids=[],items=[],source) {
    form={type,ids,items,source}
    return pick()
  }
  function pick() {
    const {type,ids,source}=form
    const available=source?state.spaces.filter(p=>source.spaces.includes(p.id)):state.spaces
    ProjectChooser.open({ids,available,limit:12,title:titles[type]+' · 确认项目',
      message:describes[type]+' 这里只选择已登记的本机或 Runner 来源项目，不访问目录或连接节点。',
      done:selected=>configure(selected)})
  }
  function continueFrom(m) {
    const s=m.steps.find(c=>c.status==='succeeded' && c.current?.kind==='summary' && !c.current.stale)
    if (!s) throw Error('请先核对当前版本的汇总结论。')
    const source={id:m.id,revision:m.revision,step:s.step,attempt:s.attempt,spaces:m.spec.scope.spaces,answer:s.current.answer}
    return choose('delivery',[],[],source)
  }
  function toolChoices(list,o) {
    return list.map(a=>{
      if (state.demo) return [a,agentLabel(a)+' · 模拟']
      const choice=state.agents[a]
      const availability=o.node!=='local'?' · 节点授权':choice?.custom?' · 自定义':choice?.path?'':' · 待检查'
      return [a,agentLabel(a)+availability]
    })
  }
  async function configure(ids) {
    const {type,items,source}=form
    if (type==='contract' && ids.length<2) throw Error('核对接口至少需要两个项目。')
    const dialog=currentSheet
    const targets=await rpc('progressCollaboration',{spaces:ids})
    if (dialog!==currentSheet) return
    Object.assign(form,{targets,ids})
    const delivery=type==='delivery',multiple=ids.length>1
    const first=targets[0]
    const blocks=targets.map((o,i)=>{
      const own=items.filter(a=>a.spaces.includes(o.id))
      const tools=delivery?o.writers:o.readers
      const selectFirst=list=>state.demo?list[0]:list.find(a=>state.agents[a]?.path || state.agents[a]?.custom) || list[0]
      const author=selectFirst(tools)
      const reviewers=o.readers.filter(id=>id!==author)
      const tests=o.tests.map((t,n)=>[String(n),[t.agent,Env.mode(t.copy),t.template].filter(Boolean).join(' · ')])
      return `<section class="p-collab"><div class="between"><h3>${i+1} · ${esc(labelOf(o.id))}</h3>${chip(o.node==='local'?'本机':o.node)}</div>
        ${hint(o.id+' · '+(o.mode==='work'?'允许工作副本改动':'分析权限'))}
        ${own.map(a=>`<div class="between">${hint('本机参考 · '+a.title)}
          ${a.spaces.length===1 && !a.partial && !a.simulated && a.title?
          btn('insert/'+i+'/'+items.indexOf(a),'填入本项目要求','link','plus'):''}</div>`).join('')}
        ${area(delivery?'只给本项目的修改要求':type==='organize'?'只给本项目的核对事项':'本项目补充要求（可选）','pcBrief'+i,'',
          delivery?'填写本项目需要调整的行为和回归要求':'不自动复制摘要或其他项目资料',1600)}
        <div class="cols">${select(delivery?'开发工具':'只读分析工具','pcAgent'+i,toolChoices(tools,o),author)}
        ${delivery?select('独立审查工具','pcReview'+i,toolChoices(o.readers,o),selectFirst(reviewers)):
          select('独立环境','pcCopy'+i,[['copy','源码副本 · 当前目录快照'],['worktree','Git 工作树 · HEAD']],'copy')}</div>
        ${!tools.length?notice('当前项目没有可用的'+(delivery?'开发':'只读')+'工具，请核对项目权限和工具策略。','shield','warm'):''}
        ${delivery?tests.length?select('受控测试与各步骤副本','pcTest'+i,tests,'0'):
          notice('尚未为此项目绑定验证程序。请在 config.json 的 verifications 配置项目、节点、程序和副本后重新预览。','shield','warm'):''}</section>`
    }).join('')
    const choices=ids.map(id=>[id,labelOf(id)+' · '+id])
    const provider=ids.find(id=>/后端|订单服务|backend|server/i.test(labelOf(id)+' '+id))
    const compare=!delivery && multiple?
      `<section class="p-collab"><h3>摘要比较</h3>${select('接收项目','pcReceiver',choices,first.id)}
      <div id="pcTarget"></div>${hint('仅在上游返回后，逐项选择本次摘录并同意读取、传输和使用。比较工具也能访问接收项目的独立副本。')}</section>`:''
    sheet('collab',titles[type]+' · 资料与分工',
      notice(esc(describes[type])+(state.demo?
        ' 练习使用固定模拟数据，不连接真实工具。'+(delivery?'请只选运营后台和移动端，分别填写将 id 调整为 orderId 的要求。':
          '在每段授权摘要里保留参数名，比较步骤才有依据。'):
        ' 本页仅准备计划。启动后，指定工具能访问相应副本，可能调用模型服务并按用量计费。'),'shield')+
      (source?`<details><summary>在本机核对前次汇总 · 不自动转发</summary><div class="reading">${esc(source.answer || '请返回原步骤核对')}</div></details>`:'')+
      field('共同主题（可选，会给所有参与的分析、开发及审查工具）','pcTopic','','例如，订单查询接口','maxlength="180"')+
      (type==='contract'?select('接口提供方 · 其余项目为调用方','pcProvider',choices,provider):'')+blocks+compare+
      hint('源码副本含获准快照中的未提交内容。Git 工作树使用已提交版本并共享仓库元数据。独立副本不能替代系统沙箱。'),
      btn('reselect','重新选择','link push')+action('dismiss','取消')+btn('preview','预览可编辑计划','btn','branch'))
    if (compare) {
      const update=()=>{
        const o=targets.find(p=>p.id===val('pcReceiver'))
        $('#pcTarget').innerHTML=select('接收工具','pcCompare',toolChoices(o.readers,o),val('pcAgent'+targets.indexOf(o)))
      }
      $('#pcReceiver').addEventListener('change',update);update()
    }
  }
  async function preview() {
    const {type,targets,source}=form
    const projects=targets.map((o,i)=>{
      const agent=val('pcAgent'+i),brief=val('pcBrief'+i)
      if (type==='delivery') {
        const test=o.tests[Number(val('pcTest'+i))]
        if (!test) throw Error(labelOf(o.id)+' 需要先绑定验证程序。')
        return {workspace:o.id,agent,brief,reviewer:val('pcReview'+i),program:test.agent,copy:test.copy,template:test.template}
      }
      return {workspace:o.id,agent,brief,provider:val('pcProvider')===o.id,copy:val('pcCopy'+i),receiver:val('pcCompare')}
    })
    const receiver=projects.findIndex(p=>p.workspace===val('pcReceiver'))
    if (receiver>0) projects.unshift(projects.splice(receiver,1)[0])
    const origin=source?{id:source.id,revision:source.revision,attempt:source.attempt,step:source.step}:undefined
    const dialog=currentSheet
    const result=await rpc('progressPlan',{type,projects,topic:val('pcTopic'),source:origin})
    if (dialog===currentSheet) MissionEditor.preview(result)
  }
  function handle(cmd) {
    const [,key,arg,index]=cmd.split('/')
    if (key==='pick') return ProjectChooser.handle(arg)
    if (key==='insert') {
      const a=form.items[Number(index)],el=$('#pcBrief'+arg)
      if (!el || !a || a.simulated || a.partial || a.spaces.length!==1 || a.spaces[0]!==form.targets[Number(arg)]?.id)
        throw Error('请先核对本项目的来源。')
      const text=[el.value.trim(),'待核对事项（仅作参考） '+a.title].filter(Boolean).join('\n')
      if (text.length>1600) throw Error('请先缩短本项目要求。')
      el.value=text
      el.focus()
      return
    }
    if (key==='start') return start(Progress.projects(),Progress.selected())
    if (key==='choose') return choose(arg,form.ids,form.items)
    if (key==='reselect') return pick()
    if (key==='preview') return preview()
  }
  return {handle,start,choose,continueFrom}
})()
