// No subprocess, network, Docker or Git calls in this provider. Simulated
// proofs exist only in a temporary demo store and never set reliable=true.
import { setTimeout as delay } from 'node:timers/promises'
import { check, now } from './common.mjs'
import { archiveRoot, privateChild, sha, stamp, entry } from './environment-fs.mjs'
import { environmentRow, artifactRow, operation, updateEnvironment } from './environment-ledger.mjs'
import { artifactBytes, saveReports, saveVariant } from './artifact-store.mjs'
import { logMission, missionRow, terminal } from './mission-ledger.mjs'
import { diff } from './environment-demo.mjs'
import { orderAnswer, orderFiles, orderProjects } from './progress-demo.mjs'

const only=db=>check(db.demo===true && db.get('demo')===true,'只允许在隔离的演示库中使用')
const key=id=>'demoMission:'+id
export const demoOptions=(db,id)=>db.get(key(id),{fast:false,offline:false,firstPass:false})
export function controlDemo(db,{id,control,value}) {
  only(db)
  return db.tx(()=>{
    const m=missionRow(db,id)
    check(m.simulated && !terminal(m.status) && typeof value==='boolean' && ['fast','offline','firstPass'].includes(control),
      '请选择当前演示支持的控制项')
    if (control==='firstPass') check(!db.one("SELECT 1 FROM step_attempts WHERE mission=? AND kind='implementation'",id),
      '第一版开发已开始，不能改写既有演示结果')
    const options={...demoOptions(db,id),[control]:value}
    db.set(key(id),options)
    logMission(db,m,'demo',control==='offline'?value?'演示节点离线，保留原执行':'演示节点已恢复，继续跟随原执行':
      control==='fast'?value?'已加快演示':'已恢复常速':value?'首版包含完整校验':'首版遗漏完成状态判断')
    return options
  })
}

export function demoWorkflow(spec) {
  const {agents,nodes,copies,templates,spaces}=spec.scope
  check(spaces.includes('stream') && agents.includes('pi') && agents.includes('codex') && agents.includes('claude') &&
    copies.includes('worktree') && copies.includes('docker') && templates.includes('node24'),
    '批量归档演示需选择溪流 API、Codex、Claude、Pi、Git Worktree 和 node24 演示容器。也可以手动编排。')
  const task=(id,title,kind,agent,prompt,acceptance,dependsOn=[],inputs=[],extra={})=>
    ({id,title,kind,agent,workspace:'stream',copy:'worktree',prompt,acceptance:[acceptance],dependsOn,inputs,...extra})
  const dev=[{from:'develop',type:'patch'}]
  const steps=[task('design','梳理归档规则','analysis','claude',spec.goal,'给出归档条件与交互说明')]
  if (agents.includes('dsh')) steps.push(task('edges','核对边界条件','analysis','dsh','检查未完成和未选中的待办。','列出应当保留的任务'))
  const inputs=steps.map(s=>({from:s.id,type:'summary'}))
  steps.push(task('develop','实现批量归档','implementation','codex','实现只归档已选且已完成待办的功能，并补充回归用例。',
    '未完成或未选中的任务保持原状',inputs.map(i=>i.from),inputs))
  steps.push(task('checks','验证三种选择状态','test','pi','演示受控验证程序。','三项回归用例全部通过',['develop'],dev,
    {copy:'docker',template:'node24',reports:['reports/tests.json'],rework:'develop',...(nodes.includes('demo-lab')?{demoNode:'demo-lab'}:{})}))
  steps.push(task('review','独立审查修订结果','review','claude','核实归档边界、不可变更新和测试覆盖。','没有阻塞问题',
    ['develop','checks'],[...dev,{from:'checks',type:'evidence'}],{rework:'develop'}))
  return {title:'批量归档待办事项',summary:'隔离演示 · 分析并行展开，确认摘要后再开发。测试失败时可返工一次，验收新版本后复测并审查。',steps}
}
const orderProject=(db,e)=>db.get('orderExercise')==='ready' && orderProjects.some(p=>p.id===e.space) && e.space
function files(version,project) {
  if (project) return orderFiles(project,version)
  const paths={'src/archive.mjs':['export function archiveSelected(todos, selected) {','  return todos','}']}
  if (version>0) {
    paths['src/archive.mjs']=['export function archiveSelected(todos, selected) {','  return todos.map(todo =>',
      '    selected.has(todo.id)'+(version===2?' && todo.done':''),'      ? { ...todo, archived: true }','      : todo','  )','}']
    paths['test/archive.test.mjs']=[
      "import { test } from 'node:test'","import assert from 'node:assert/strict'",
      "import { archiveSelected } from '../src/archive.mjs'",'',
      'const todos = [{ id: 1, done: true }, { id: 2, done: false }, { id: 3, done: true }]',
      'const result = archiveSelected(todos, new Set([1, 2]))',
      "test('归档已选且完成的待办', () => assert.equal(result[0].archived, true))",
      "test('保留未完成的待办', () => assert.equal(result[1], todos[1]))",
      "test('保留未选中的待办', () => assert.equal(result[2], todos[2]))",
    ]
  }
  return paths
}
const tree=(e,v,project)=>v?stamp(files(v,project)).slice(0,40):e.resources.baseline
export function deliverDemo(db,e,batch,guard) {
  only(db)
  guard()
  const project=orderProject(db,e)
  const a=db.one('SELECT * FROM step_attempts WHERE id=?',batch.id)
  const patches=batch.items.filter(i=>i.artifact)
  check(a.environment===e.id && e.plan.simulated && patches.length<=1,'演示交接只支持一份模拟补丁')
  if (e.plan.node==='demo-lab' && demoOptions(db,a.mission).offline)
    throw Object.assign(new Error('演示节点离线，等待恢复连接'),{code:'capacity'})
  let version=0
  for (const item of batch.items) {
    if (item.kind) {
      const content=db.one('SELECT content FROM handoffs WHERE id=? AND downstream=?',item.id,a.id)?.content
      check(content && sha(content)===item.sha256 && Buffer.byteLength(content)===item.bytes,'演示文字交接核对失败')
      continue
    }
    const result=artifactRow(db,item.artifact)
    version=result.summary.demoVersion
    const data=artifactBytes({home:db.home,id:result.environment,artifactId:result.id,summary:result.summary})
    check(result.accepted && result.summary.complete && sha(data)===item.sha256 && data.length===item.bytes &&
      item.tree===tree(e,version,project),'只支持来自同一案例的已验收演示成果')
  }
  const receipt={batch:stamp(batch),environment:e.id,physical:e.physical,baseline:e.resources.baseline,tree:tree(e,version,project),
    snapshot:version?stamp(files(version,project)):e.plan.source.snapshot,state:stamp(files(version,project)),demoVersion:version,
    shared:batch.target.shared,verification:batch.target.verification,simulated:true}
  db.tx(()=>{
    guard()
    const latest=environmentRow(db,e.id)
    check(!latest.resources.receipt || stamp(latest.resources.receipt)===stamp(receipt),'演示交接范围不一致')
    operation(db,e.id,'receive',receipt.batch,'done','演示接收',batch)
    updateEnvironment(db,e.id,{resources:{...e.resources,receipt}})
  })
  return receipt
}
function testResult(version,expect) {
  const failed=version===1 || !version && expect===1
  return {exitCode:failed?1:0,output:'演示 · '+(failed?'2 项通过，1 项失败\nAssertionError · 未完成的待办 #2 被错误归档。需要同时核对选中状态和完成状态。':
    '3 项通过 · 已选且完成的待办已归档，未完成和未选中的待办保持不变。'),simulated:true}
}
export async function runMissionDemo(db,job,signal,onEvent,observe) {
  only(db)
  const a=db.one('SELECT * FROM step_attempts WHERE job=?',job.id)
  const e=environmentRow(db,a.environment)
  check(e.plan.simulated && e.resources.receipt?.simulated,'演示步骤缺少模拟交接记录')
  const version=e.resources.receipt.demoVersion
  const project=orderProject(db,e)
  const options=()=>demoOptions(db,a.mission)
  const tool={toolCallId:'demo-'+job.id,metadata:{action:'read',path:project?'order.json':'src/archive.mjs'}}
  for (const event of [{type:'session_started'},{type:'turn_started'},{type:'tool_started',...tool},
    {type:'tool_completed',...tool,status:'completed'},{type:'message_completed'},{type:'turn_completed'},{type:'agent_completed'}]) {
    await delay(options().fast?12:a.kind==='test'?520:250,undefined,{signal})
    while (e.plan.node==='demo-lab' && options().offline) await delay(120,undefined,{signal})
    onEvent({...event,timestamp:now()})
  }
  if (a.kind==='test') {
    const step=JSON.parse(db.one('SELECT snapshot FROM workflow_revisions WHERE mission=? AND revision=?',a.mission,a.revision).snapshot)
      .workflow.steps.find(s=>s.id===a.step)
    const outcome=project?{exitCode:version===2?0:1,simulated:true,output:version===2?
      '演示 · order.json 使用 orderId，未调用真实接口或测试程序。':'演示 · 未收到本例要求的修改。'}:testResult(version,step.expect)
    observe(outcome)
    if (outcome.exitCode) throw Object.assign(new Error(outcome.output),{evidence:e.plan.mode==='docker'?'target_exit':'local_exit'})
    return outcome.output
  }
  if (project) return orderAnswer(db,a,e)
  if (a.kind==='review') return JSON.stringify(version===1?{summary:'遗漏完成状态判断',verdict:'changes',unresolvedQuestions:[],
    findings:[{severity:'blocking',file:'src/archive.mjs',location:'3',evidence:'只检查了选中状态',suggestion:'同时检查 todo.done'}]}:
    {summary:'批量归档同时检查选中和完成状态，未修改其它待办。三种选择状态均有覆盖。',verdict:'pass',unresolvedQuestions:[],findings:[]})
  if (a.kind==='analysis') return a.step==='edges'?'未选中的待办和未完成的待办都应保留原对象，避免列表闪动。':'只归档选中且已完成的待办。原列表应保留，方便撤销操作。'
  if (a.kind==='summary') return '已汇总各项目授权的演示摘要。'
  return a.previous || options().firstPass?'已补齐完成状态判断，等待重新验收与验证。':'已增加批量归档和三个回归用例，等待验证。'
}
export function collectMissionDemo(db,e,input,ref) {
  only(db)
  const a=db.one('SELECT * FROM step_attempts WHERE job=?',ref.job)
  const src=e.resources.receipt.demoVersion
  const project=orderProject(db,e)
  const version=['implementation','integration'].includes(a.kind)?project || a.previous || demoOptions(db,a.mission).firstPass?2:1:src
  const directory=privateChild(archiveRoot(db.home,e.id),input.artifactId,true)
  const current=files(version,project)
  const reports=[]
  if (a.kind==='test') {
    const result=JSON.parse(a.observation || 'null')
    if (result) {
      const counts={suite:project?'order-field':'archive-selected',simulated:true,passed:(project?1:3)-result.exitCode,failed:result.exitCode,output:result.output}
      reports.push(entry('reports/tests.json','100644',Buffer.from(JSON.stringify(counts,null,2))))
    }
  }
  const views={cumulative:saveVariant(directory,'cumulative',diff(files(0,project),current))}
  return {state:stamp(current),tree:tree(e,version,project),head:e.plan.source.revision,bytes:e.plan.source.bytes+views.cumulative.bytes,
    excluded:0,warnings:['演示 · 差异、测试和审查均为本机生成的示例。'],reports:saveReports(directory,e.plan.reports,reports),
    views,complete:true,previous:null,demoVersion:version}
}
