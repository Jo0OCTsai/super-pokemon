import { check } from './common.mjs'
import { checkScope, existingArtifact, verificationRules } from './workflow-targets.mjs'
import { missionSpec, workflow } from './workflows.mjs'

export const templateNames={
  feature:'功能开发与验证',bug:'问题复现与修复',compare:'多 Agent 方案对比',
  review:'并行审查已有成果',research:'跨项目分析',
}
const summary=from=>({from,type:'summary'})
const patch=from=>({from,type:'patch'})
export function templateWorkflow(db,name,specification,artifact) {
  const spec=missionSpec(specification)
  check(Object.hasOwn(templateNames,name),'请选择已提供的工作流模板')
  checkScope(db,spec)
  const {agents,copies,templates,spaces}=spec.scope
  const programs=verificationRules(db)
  const main=spaces[0]
  const supports=(id,space)=>{
    const p=db.requireSpace(space)
    return !p.runner || p.agent===id || Object.hasOwn(p.environmentAgents ?? {},id)
  }
  const people=agents.filter(id=>!programs.some(r=>r.agent===id))
  if (db.demo && agents.includes('pi') && ['review','research'].includes(name)) people.push('pi')
  const available=(workspace,readonly)=>people.filter(id=>supports(id,workspace) && (!readonly ||
    !Object.hasOwn(db.config.agents,id) || db.config.agents[id].workflowReadOnly))
  const prefer=(names,choices)=>names.find(id=>choices.includes(id)) ?? choices[0]
  const steps=[]
  function add(id,title,kind,prompt,acceptance,dependsOn=[],extra={}) {
    const row={id,title,kind,prompt,acceptance,dependsOn,...extra}
    steps.push(row)
    return row
  }
  function agent(id,title,kind,who,prompt,acceptance,dependsOn=[],inputs=[],workspace=main,extra={}) {
    check(who,'请在 '+workspace+' 授权适合此步骤的 Agent。自定义只读程序需设置 workflowReadOnly')
    const copy=copies.find(c=>c!=='docker') || 'docker'
    return add(id,title,kind,prompt,acceptance,dependsOn,{agent:who,workspace,inputs,copy,...(copy==='docker'?{template:templates[0]}:{}),...extra})
  }
  function test(id,title,dependsOn,from,extra={}) {
    const matches=programs.filter(r=>spaces.includes(r.workspace) && agents.includes(r.agent) && supports(r.agent,r.workspace) &&
      db.requireSpace(r.workspace).mode==='work' && (db.requireSpace(r.workspace).runner || 'local')===r.node &&
      copies.includes(r.copy) && (!r.template || templates.includes(r.template)))
    const rule=matches.find(r=>r.workspace===main) || matches[0]
    check(rule,'请先在 config.json 的 verifications 中绑定验证程序，并授权对应的程序、工作区、副本和节点')
    return add(id,title,'test','仅执行已在配置中批准的验证程序。',[extra.observe?'收集真实退出码与输出，失败结果也须交给用户':extra.expect?'复现指定失败，可靠退出码为 1':'程序正常退出，退出码为 0'],
      dependsOn,{agent:rule.agent,workspace:rule.workspace,copy:rule.copy,inputs:from?[patch(from)]:[],
        ...(rule.template?{template:rule.template}:{}),...extra})
  }
  const goal=spec.goal
  const dev=prefer(['codex','claude','dsh'],available(main,false))
  const reader=prefer(['claude','dsh','codex'],available(main,true).filter(a=>a!==dev))
  const reviewPrompt='只读核实交付的代码与需求，检查边界条件、可维护性和回归风险。目标 '+goal
  let explanation=''
  if (name==='feature' || name==='bug') {
    const bug=name==='bug'
    explanation=bug?'先核实既有回归用例能否复现，再修正、复测和审查。请提前为复现配置能可靠返回退出码 1 的验证程序。':
      '先确认方案摘要，开发成果验收后交给受控测试，再由另一位 Agent 审查同一份代码。'
    agent('design',bug?'定位问题与复现条件':'分析需求与设计接口','analysis',reader,
      '只读分析以下目标，返回精简的实现约束、验收边界和测试建议。'+goal,['明确关键边界，给出可交接的简短结论'])
    if (bug) test('reproduce','复现问题',['design'],null,{expect:1})
    agent('develop',bug?'修复并补充回归用例':'实现功能与测试','implementation',dev,goal,spec.acceptance,
      bug?['design','reproduce']:['design'],[summary('design')])
    test('checks',bug?'回归测试':'运行受控测试',['develop'],'develop',{rework:'develop'})
    agent('review','独立审查代码','review',reader,reviewPrompt,['无阻塞发现及未解决问题'],
      ['develop','checks'],[patch('develop')],main,{rework:'develop'})
  } else if (name==='compare') {
    explanation='在同一提交的独立副本中分别实现、验收和测试方案。收集实测结果后由你选择，不会合并或自动采用。'
    const writers=available(main,false).slice(0,3)
    check(writers.length>=2,'请在首个工作区授权至少两位开发 Agent')
    const candidates=writers.map((who,i)=>agent('option'+(i+1),'方案 '+(i+1)+' · 独立实现','implementation',who,goal,spec.acceptance).id)
    const runs=candidates.map((id,i)=>test('check'+(i+1),'验证方案 '+(i+1),[id],id,{observe:true}).id)
    add('choose','对比并选择交付方案','approval','核对需求覆盖、变更规模、测试、可维护性、风险和耗时。可选择均不采用。',
      ['人工选择方案，保留未选方案的记录'],runs,{compare:candidates,choices:[...candidates,'均不采用']})
  } else if (name==='review') {
    explanation='并行只读审查同一份已验收的累计成果。汇总重复发现和分歧，请人工核实阻塞项。'
    const {e}=existingArtifact(db,artifact,spec)
    const reviewers=available(e.space,true).filter(a=>a!==e.agent).slice(0,3)
    check(reviewers.length>=2,'请在成果所在工作区授权至少两位与原作者不同的只读审查 Agent')
    add('source','指定已验收成果','artifact','只使用所选固定版本的累计补丁。',['完整且已验收'],[],{artifact})
    const opinions=reviewers.map((who,i)=>agent('review'+(i+1),'独立审查 '+(i+1),'review',who,reviewPrompt,
      ['列出可核实的意见，明确阻塞项和未解决问题'],['source'],[patch('source')],e.space,{observe:true}).id)
    add('assess','核实共同发现与分歧','approval','同文件、同位置的问题将并列展示。请核实证据与处理方式。',
      ['明确记录处理结论，保留原始意见'],opinions,{choices:['已核实，仍需修改','已核实，无需修改','保留分歧']})
  } else {
    check(spaces.length>=2,'请至少选择两个已授权的工作区')
    explanation='每个工作区只读分析自己的内容。汇总步骤仅接收你逐项选择、确认和授权的摘要。'
    const reports=spaces.map((workspace,i)=>agent('project'+(i+1),'分析 '+workspace,'analysis',available(workspace,true)[0],
      '只读分析本项目，形成可脱敏的短摘要，避免引用源码、私有路径和内部标识。目标 '+goal,
      ['仅描述本项目的边界和可公开结论'],[],[],workspace).id)
    agent('summary','汇总已授权的项目摘要','summary',available(main,true)[0],
      '仅根据用户明确提供的摘要归纳共同点、分歧和仍需核实的事项。'+goal,
      spec.acceptance,reports,reports.map(summary))
  }
  return workflow({title:templateNames[name],summary:explanation,steps},spec)
}
