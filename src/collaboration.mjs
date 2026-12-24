// A local plan draft. These functions must not prepare a target, consult a
// model, recall documents, contact a node, or create any persisted resource.
import { check } from './common.mjs'
import { trusted } from './environment-ledger.mjs'
import { installKey, permissionReason, policyFor } from './harness-policy.mjs'
import { missionRow, versionRow, stepRow, attemptRow } from './mission-ledger.mjs'
import { missionSpec, safeText, workflow } from './workflows.mjs'
import { templateWorkflow } from './workflow-templates.mjs'
import { checkScope, verificationRules } from './workflow-targets.mjs'

const unique=values=>[...new Set(values)]
const kinds=['contract','organize','delivery']
function projectOptions(db,id,rules) {
  const p=db.requireSpace(id)
  check(!p.container && (!p.ssh || p.runner),'请为 '+id+' 选择本机或已登记的 Runner 来源工作区')
  const allowed=agent=>!p.runner || agent===p.agent || Object.hasOwn(p.environmentAgents ?? {},agent)
  const policy=policyFor(db,p)
  const preferred=policy?.preferred
  const agents=db.agents.filter(a=>allowed(a) && !rules.some(r=>r.agent===a) &&
    !permissionReason(policy,installKey(db,a)))
  const weight=a=>preferred===installKey(db,a)?0:a===p.agent?1:2
  agents.sort((a,b)=>weight(a)-weight(b))
  const readers=agents.filter(a=>!Object.hasOwn(db.config.agents,a) || db.config.agents[a].workflowReadOnly===true)
  const tests=rules.filter(r=>r.workspace===id && r.node===(p.runner || 'local') && allowed(r.agent))
    .map(({agent,copy,template})=>({agent,copy,template}))
  return {id,readers,writers:p.mode==='work'?agents:[],tests,node:p.runner || 'local',mode:p.mode}
}
export function collaborationOptions(db,{spaces}) {
  trusted()
  check(Array.isArray(spaces) && spaces.length>0 && spaces.length<=12 && unique(spaces).length===spaces.length &&
    spaces.every(s=>typeof s==='string'),'请选择 1 至 12 个不同的项目')
  const rules=verificationRules(db)
  return spaces.map(id=>projectOptions(db,id,rules))
}
function previous(db,source,spaces) {
  if (!source) return ''
  const m=missionRow(db,source.id)
  check(m.revision===source.revision && m.revision && m.spec.scope.spaces.every(id=>typeof id==='string') &&
    spaces.every(id=>m.spec.scope.spaces.includes(id)),'来源计划版本或项目范围已变化')
  const step=stepRow(db,m,source.step)
  const summary=versionRow(db,m).workflow.steps[step.position]
  check(summary.kind==='summary' && step.status==='succeeded' && step.attempt===source.attempt &&
    !attemptRow(db,source.attempt).stale,'请重新核对当前汇总步骤')
  return '本机来源 · 超级任务 '+m.id+' 第 '+m.revision+' 版的汇总。未自动复制汇总或其他项目的输入。'
}
const controls=['仅核对当前项目的副本，区分可定位的文件与仍需确认的线索。']
function analysisPlan(db,spec,projects,type,topic) {
  const contract=type==='contract'
  const steps=projects.length>1?templateWorkflow(db,'research',spec).steps:
    [{id:'project1',kind:'analysis',workspace:projects[0].workspace,inputs:[],dependsOn:[]}]
  for (const [index,p] of projects.entries()) {
    const role=p.provider?'接口提供方':'调用方'
    const roleQuestion=p.provider?
      '核对路由、方法、版本和请求与响应的字段、类型、必填性、默认值、错误码及兼容约定。':
      '定位接口调用、参数序列化、响应解析、可选字段与错误处理。逐项列出调用假设和无法确认的字段。'
    const prompt=contract?'只检查本项目的'+role+'实现。'+roleQuestion+
      '提供可在该副本复查的相对文件名、行号或符号及版本线索。区分事实与推断。只给短结论，不摘抄源码、凭据、账号和私有路径。'+topic:
      '只读核对本项目的现状和证据，给出未完成事项与下一步。'
    Object.assign(steps[index],{title:contract?'核对'+role+' · '+(index+1):'核对事项 · '+(index+1),
      prompt:prompt+(p.brief?'\n本项目要求 '+p.brief:''),copy:p.copy,agent:p.agent,acceptance:controls})
  }
  if (projects.length>1) {
    const last=steps.at(-1)
    Object.assign(last,{agent:projects[0].receiver,copy:projects[0].copy,title:contract?'比较接口和调用约定':'归纳已选择的结论',
      prompt:(contract?'按来源步骤比较定义与调用的方法、参数、类型、可选性、返回值、错误和向后兼容性。逐项列出需改、无需改、证据不足及验证方法。':
        '按来源整理已核对的事项、待确认问题和建议顺序。')+'仅使用本轮批准的摘要，不读取文件，不猜测缺失内容。'+topic})
  }
  return workflow({title:spec.title,summary:projects.length>1?
    '先分别分析各自的副本。比较步骤在首个项目，只有用户逐项选取并授权的摘要才能进入比较。':'先只读核对当前项目，尚未授权修改。',steps},spec)
}

function deliveryPlan(spec,projects,topic) {
  const steps=[]
  for (const [index,p] of projects.entries()) {
    const k=index+1,dev='develop'+k,test='checks'+k,review='review'+k
    const patch={from:dev,type:'patch'}
    const local='本项目要求 '+p.brief+topic
    const target={workspace:p.workspace,copy:p.copy,...(p.test.template?{template:p.test.template}:{})}
    steps.push({...target,id:dev,title:'开发与回归用例 · '+k,kind:'implementation',agent:p.agent,
      prompt:'仅在本副本实现调整并补充回归用例。'+local,acceptance:['提供可验收的累计变更和回归用例'],inputs:[],dependsOn:[]},
    {...target,id:test,title:'执行受控测试 · '+k,kind:'test',agent:p.test.agent,
      prompt:'仅运行已绑定的验证程序。',acceptance:['可靠退出码为 0，指定报告齐全'],inputs:[patch],dependsOn:[dev],expect:0},
    {...target,id:review,title:'独立审查 · '+k,kind:'review',agent:p.reviewer,
      prompt:'只读复核所交接的变更、边界和兼容性，核对实测范围并列出盲点。'+local,acceptance:['无阻塞项或未解决问题'],
      inputs:[patch,{from:test,type:'evidence'}],dependsOn:[dev,test]})
  }
  return workflow({title:spec.title,summary:'每个项目独立开发。验收变更后交给受控验证，再由另一工具审查同版变更和实测依据。各项目之间没有代码或证据交接。',steps},spec)
}
export function collaborationPreview(db,{type,projects,topic='',source}) {
  trusted()
  check(kinds.includes(type) && Array.isArray(projects),'请先确认协作类型和项目范围')
  const spaces=projects.map(p=>p?.workspace)
  const options=collaborationOptions(db,{spaces})
  const delivery=type==='delivery'
  if (type==='contract') check(spaces.length>=2 && projects.filter(p=>p.provider===true).length===1,'请指定一个接口提供方和至少一个调用项目')
  const common=safeText(topic,'共同主题',180,true)
  const context=previous(db,source,spaces)
  const rows=projects.map((p,i)=>{
    const o=options[i]
    const brief=safeText(p.brief ?? '','本项目要求',1600,type==='contract')
    const agent=check((delivery?o.writers:o.readers).includes(p.agent) && p.agent,
      o.id+' 未授权所选工具或修改权限，请核对项目范围和工具策略')
    if (!delivery) {
      const copy=check(['copy','worktree'].includes(p.copy) && p.copy,'请选择源码副本或本地工作树')
      const receiver=i===0 && spaces.length>1?check(o.readers.includes(p.receiver) && p.receiver,'请指定有权限的只读比较工具'):undefined
      return {workspace:o.id,agent,brief,copy,provider:p.provider===true,receiver}
    }
    check(o.readers.includes(p.reviewer) && p.reviewer!==agent,'请为 '+o.id+' 选择与开发不同的只读审查工具')
    const test=check(o.tests.find(r=>r.agent===p.program && r.copy===p.copy && (r.template || '')===(p.template || '')),
      '请先在 config.json 的 verifications 为 '+o.id+' 绑定受控验证程序、节点和副本。不会代为运行测试。')
    return {workspace:o.id,agent,brief,reviewer:p.reviewer,test,copy:test.copy}
  })
  const subject=Array.from(common.replace(/\s+/gu,' ')).slice(0,42).join('')
  const title={contract:'跨项目接口核对',organize:'工作事项核对',delivery:'开发、测试与独立审查'}[type]+(subject?' · '+subject:'')
  const goal=delivery?'按项目实现选定的调整，用同版成果进行受控测试和独立审查。':
    type==='contract'?'分别核对接口定义与调用方的兼容性，比较已授权的摘要。':'分别核实所选事项与后续安排。'
  const acceptance=delivery?['各项目变更逐项验收、受控测试通过、独立审查无阻塞意见，最后由用户核对交付报告。']:
    ['列出有证据的结论和仍待核实的问题，区分事实与建议。']
  const suffix=common?'\n共同主题 '+common:''
  const spec=missionSpec({title,goal:goal+suffix,context,acceptance,mode:'plan',limits:{steps:Math.max(16,rows.length*3),reworks:0},
    scope:{spaces,agents:unique(rows.flatMap(r=>[r.agent,r.receiver,r.reviewer,r.test?.agent]).filter(Boolean)),
      nodes:unique(options.map(o=>o.node)),copies:unique(rows.map(r=>r.copy)),templates:unique(rows.map(r=>r.test?.template).filter(Boolean))}})
  checkScope(db,spec)
  const plan=delivery?deliveryPlan(spec,rows,suffix):analysisPlan(db,spec,rows,type,suffix)
  return {spec,workflow:plan}
}
