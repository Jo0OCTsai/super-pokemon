// A workflow describes dependencies and data, never executable commands.
// This is shared by the file importer, hand editor and planning adapter.
import { bound, check, clean, line, redact } from './common.mjs'
import { copyModes, reportRules } from './environment-policy.mjs'
import { sensitiveContent, stamp } from './environment-fs.mjs'
import { runnerName, uuid } from './targets.mjs'

export const stepKinds=['analysis','implementation','test','review','approval','integration','summary','artifact']
export const producesCode=step=>['implementation','integration','artifact'].includes(step.kind)
export const readOnly=step=>['review','summary','analysis'].includes(step.kind)
export const machineStep=step=>!['approval','artifact'].includes(step.kind)
export const modes=['step','plan','auto']
export const handoffTypes=['summary','patch','evidence','review','report']
const own=(v,k)=>Object.hasOwn(v,k)
export function fields(v,keys,label) {
  check(v && typeof v==='object' && !Array.isArray(v) && Object.getPrototypeOf(v)===Object.prototype &&
    Object.keys(v).every(k=>keys.includes(k) && v[k]!=null),label+' 格式错误或包含未允许的字段')
  return v
}
export function safeText(v,label,max,optional=false) {
  check(typeof v==='string' && v.isWellFormed() && v.length<=max && (optional || v.trim()) &&
    v.trim()===clean(v,max) && !v.includes('\r'),label+' 需填写 '+max+' 字以内的有效文本')
  check(redact(v)===v && !sensitiveContent(Buffer.from(v)),label+' 疑似包含凭据，请移除后再试')
  return v.trim()
}
const name=(v,label)=>{ safeText(v,label,40); check(!own(Object.prototype,v),label+' ID 不可用'); return bound(label,v) }
const choice=(v,values,label)=>check(values.includes(v) && v,label+' 不在允许范围内')
function integer(v,min,max,label) {
  check(Number.isSafeInteger(v) && v>=min && v<=max,label+' 须为 '+min+' 至 '+max+' 的整数')
  return v
}
function list(v,label,min,max,item,key=x=>x) {
  check(Array.isArray(v) && v.length>=min && v.length<=max,label+' 需要 '+min+' 至 '+max+' 项')
  const result=v.map(x=>item(x,label))
  check(new Set(result.map(key)).size===result.length,label+' 不能重复')
  return result
}
const criteria=v=>list(v,'验收条件',1,12,(x,l)=>safeText(x,l,360))
const ids=(v,label,min=1,max=24)=>list(v,label,min,max,name)

// JSON.parse keeps the last duplicate, which can make a reviewed file
// different from its meaning. Validate syntax, depth and decoded keys.
export function parseDocument(text,max=256*1024) {
  check(typeof text==='string' && Buffer.byteLength(text)<=max,'工作流 JSON 超过大小限制')
  let value
  try { value=JSON.parse(text) } catch { throw new Error('需要单个有效的 JSON 对象') }
  const stack=[]
  for (const hit of text.matchAll(/"(?:[^"\\]|\\.)*"|[[{}\]]/g)) {
    const token=hit[0]
    if (token==='[' || token==='{') {
      check(stack.length<16,'JSON 层级过深')
      stack.push(token==='{'?new Set():null)
    } else if (token===']' || token==='}') stack.pop()
    else if (stack.at(-1) && /^\s*:/.test(text.slice(hit.index+token.length,hit.index+token.length+max))) {
      const k=JSON.parse(token), keys=stack.at(-1)
      check(!keys.has(k),'JSON 对象字段重复')
      keys.add(k)
    }
  }
  return value
}

export function missionSpec(value) {
  const {goal,title,context='',acceptance,scope,mode='plan',limits={}}=fields(value,
    ['title','goal','context','acceptance','scope','mode','limits'],'超级任务')
  const target=safeText(goal,'目标',4000)
  fields(scope,['spaces','agents','nodes','copies','templates'],'授权范围')
  const {spaces,agents,nodes=['local'],copies=['worktree'],templates=[]}=scope
  const permissions={spaces:ids(spaces,'工作区',1,12),agents:ids(agents,'Agent'),
    nodes:list(nodes,'节点',1,12,x=>check(runnerName(x) && x,'节点名无效')),
    copies:list(copies,'副本策略',1,3,x=>choice(x,copyModes,'副本策略')),templates:ids(templates,'环境模板',0,32)}
  check(!copies.includes('docker') || templates.length,'托管 Docker 需要明确授权环境模板')
  fields(limits,['steps','parallel','attempts','reworks','seconds','timeout','tokens','costCents'],'预算')
  const seconds=integer(limits.seconds ?? 7200,1,30*86400,'总时长（秒）')
  const budget={steps:integer(limits.steps ?? 16,1,64,'步骤上限'),parallel:integer(limits.parallel ?? 2,1,8,'并发上限'),
    attempts:integer(limits.attempts ?? 3,1,10,'单步尝试上限'),reworks:integer(limits.reworks ?? 1,0,4,'返工上限'),
    seconds,timeout:integer(limits.timeout ?? Math.min(1200,seconds),1,Math.min(86400,seconds),'单步超时（秒）')}
  for (const k of ['tokens','costCents']) if (own(limits,k)) budget[k]=integer(limits[k],1,1e9,k)
  return {title:safeText(title ?? line(target,80),'任务名称',120),goal:target,context:safeText(context,'背景',3000,true),
    acceptance:criteria(acceptance),scope:permissions,mode:choice(mode,modes,'自主程度'),limits:budget}
}

function normalizeStep(data,spec,model) {
  const common=['id','title','kind','dependsOn','prompt','acceptance','when']
  const machine=['workspace','agent','copy','template','inputs','timeout','base','interactive','reports','demoNode']
  const allowed={test:['expect','rework','observe'],review:['rework','observe'],approval:['choices','compare'],artifact:['artifact']}
  const kind=choice(data?.kind,stepKinds,'步骤类型')
  check(!model || kind!=='artifact','规划 Agent 无权指定已有成果')
  const id=name(data.id,'步骤')
  fields(data,[...common,...(machineStep(data)?machine:[]),...(allowed[kind] ?? [])],id)
  const step={id,title:safeText(data.title,id+' 名称',120),kind,dependsOn:ids(data.dependsOn,id+' 依赖',0,63),
    prompt:safeText(data.prompt,id+' 说明',4000),acceptance:criteria(data.acceptance)}
  if (data.when) {
    const {step:source,choice}=fields(data.when,['step','choice'],id+' 分支')
    step.when={step:name(source,'分支条件'),choice:safeText(choice,'分支选择',64)}
  } else check(!own(data,'when'),id+' 分支无效')
  if (kind==='approval' && own(data,'compare')) {
    check(!model,'只有用户能设置对比方案')
    step.compare=ids(data.compare,id+' 对比方案',2,8)
    check(Array.isArray(data.choices) && stamp(data.choices)===stamp([...step.compare,'均不采用']),id+' 对比选项需要逐一列出方案 ID 和均不采用')
  }
  if (kind==='approval') return {...step,choices:list(data.choices ?? ['确认'],'决策选项',1,12,(v,l)=>safeText(v,l,64))}
  if (kind==='artifact') {
    check(uuid(data.artifact),id+' 需要明确指定已验收的成果 ID')
    return {...step,artifact:data.artifact}
  }
  const {scope,limits}=spec
  const copy=choice(data.copy ?? scope.copies[0],scope.copies,id+' 副本策略')
  const agent=choice(data.agent,scope.agents,id+' Agent')
  const workspace=choice(data.workspace,scope.spaces,id+' 工作区')
  if (own(data,'demoNode')) {
    check(!model && data.demoNode==='demo-lab' && scope.nodes.includes(data.demoNode),'演示机器不在允许范围内')
    step.demoNode=data.demoNode
  }
  if (copy==='docker') step.template=choice(data.template,scope.templates,id+' 容器模板')
  else check(!own(data,'template'),id+' 仅 Docker 可选模板')
  if (own(data,'base')) {
    check(!model && typeof data.base==='string' && /^(?:HEAD|[0-9a-f]{40}(?:[0-9a-f]{24})?)$/.test(data.base),
      id+' 只有用户可以选择 HEAD 或完整的基线提交')
    step.base=data.base
  }
  if (own(data,'interactive')) {
    check(typeof data.interactive==='boolean' && (!data.interactive || kind!=='test' && !model),id+' 原生会话需用户明确选择')
    if (data.interactive) step.interactive=true
  }
  if (own(data,'reports')) {
    check(!model,id+' 附件范围只能由用户指定')
    step.reports=reportRules(data.reports)
  }
  if (kind==='test') {
    step.expect=integer(data.expect ?? 0,0,1,id+' 预期退出码')
    check(!model || !step.expect,id+' 非零复现条件只能由用户明确指定')
  }
  if (own(data,'observe')) {
    check(!model && data.observe===true && !data.rework && !step.expect,id+' 仅用户可设置专用于对比的观察步骤，不能合并复现或返工')
    step.observe=true
  }
  if (own(data,'rework')) {
    check(!step.expect,id+' 复现步骤不能触发自动返工')
    step.rework=name(data.rework,'返工目标')
  }
  const inputs=list(data.inputs ?? [],id+' 输入',0,12,input=>{
    const attachment=input?.type==='report'
    const {from,type,report}=fields(input,attachment?['from','type','report']:['from','type'],id+' 输入')
    check(!model || !attachment,id+' 只有用户可以指定交接附件')
    return {from:name(from,'输入来源'),type:choice(type,handoffTypes,'交接类型'),
      ...(attachment?{report:reportRules([report])[0]}:{})}
  },i=>i.from+'|'+i.type)
  const patches=inputs.filter(i=>i.type==='patch')
  check(patches.length<=1 || kind==='integration',id+' 多个补丁必须先由独立集成步骤处理')
  check(kind!=='test' || inputs.every(i=>i.type==='patch'),id+' 受控验证仅允许代码输入')
  check(kind!=='review' || patches.length===1,id+' 审查必须绑定一份代码成果')
  check(!step.rework || patches[0]?.from===step.rework,id+' 返工目标必须是正在验证的代码来源')
  return {...step,workspace,agent,copy,inputs,timeout:integer(data.timeout ?? limits.timeout,1,limits.timeout,id+' 超时')}
}

export function workflow(value,spec,{model=false}={}) {
  const {title,summary,steps}=fields(value,['title','summary','steps'],'工作流')
  const normalized=list(steps,'步骤 ID',1,spec.limits.steps,v=>normalizeStep(v,spec,model),v=>v.id)
  const byId=new Map(normalized.map(s=>[s.id,s]))
  const visiting=new Set(), done=new Set()
  function checkStep(s) {
    if (done.has(s.id)) return
    check(!visiting.has(s.id),'存在循环依赖，涉及 '+s.id)
    visiting.add(s.id)
    for (const id of s.dependsOn) {
      check(id!==s.id,s.id+' 不能依赖自身')
      checkStep(check(byId.get(id),s.id+' 依赖的步骤不存在 '+id))
    }
    if (s.when) check(s.dependsOn.includes(s.when.step) && byId.get(s.when.step).choices?.includes(s.when.choice),
      s.id+' 条件必须引用直接依赖的人工决策及有效选项')
    for (const {from,type,report} of s.inputs ?? []) {
      check(s.dependsOn.includes(from),s.id+' 输入必须来自直接依赖 '+from)
      const up=byId.get(from)
      const ok={summary:up.kind!=='artifact',patch:producesCode(up),evidence:up.kind==='test',report:up.kind==='test' && up.reports?.includes(report),review:up.kind==='review'}
      check(ok[type],s.id+' 输入类型与 '+from+' 的输出不兼容')
      if (s.kind==='review' && ['evidence','report'].includes(type)) {
        const code=s.inputs.find(i=>i.type==='patch').from
        check(up.inputs.some(i=>i.type==='patch' && i.from===code),
          s.id+' 审查的代码来自 '+code+'，只能附上同一成果的实测证据或报告。多个版本请用汇总步骤对照')
      }
      if (s.rework===from) check(up.kind!=='artifact',s.id+' 外部成果无法自动返工')
    }
    visiting.delete(s.id)
    done.add(s.id)
  }
  normalized.forEach(checkStep)
  for (const s of normalized) {
    if (s.observe) {
      const next=normalized.filter(n=>n.dependsOn.includes(s.id))
      check(next.length===1 && next[0].kind==='approval' && !next[0].when && !s.when &&
        !normalized.some(n=>n.dependsOn.includes(next[0].id)),s.id+' 仅收集结果的步骤必须交由最终人工决策，不能为后续执行放行')
      check(s.kind!=='test' || next[0].compare?.includes(s.inputs[0]?.from),s.id+' 测试观察仅可用于方案对比')
    }
    if (s.compare) {
      const targets=s.compare.map(id=>byId.get(id))
      check(targets.every(t=>t?.kind==='implementation' && !t.dependsOn.length),s.id+' 只能比较独立的开发步骤')
      const tests=s.dependsOn.map(id=>byId.get(id)).filter(t=>t.kind==='test' && t.observe)
      check(tests.length===targets.length && targets.every(t=>tests.some(test=>test.inputs[0]?.from===t.id)),
        s.id+' 每种方案必须绑定对应的结果收集步骤')
    }
  }
  const result={title:safeText(title,'计划名称',120),summary:safeText(summary,'计划摘要',1200),steps:normalized}
  check(Buffer.byteLength(JSON.stringify(result))<=240*1024,'计划文本总量超出上限')
  return result
}

export function validateDocument(data) {
  const value=typeof data==='string'?parseDocument(data):data
  check(value && typeof value==='object' && !Array.isArray(value) && Object.hasOwn(value,'workflow'),'需要包含 workflow 的目标 JSON 对象')
  const {workflow:plan,...input}=value
  const spec=missionSpec(input)
  return {...spec,workflow:workflow(plan,spec)}
}
export function downstream(steps,changed) {
  const affected=new Set(changed)
  let count
  do {
    count=affected.size
    for (const s of steps) if (s.dependsOn.some(id=>affected.has(id))) affected.add(s.id)
  } while (affected.size>count)
  return affected
}
export function differences(previous,next) {
  const old=new Map(previous?.workflow.steps.map(s=>[s.id,s]) ?? [])
  const added=[],changed=[],removed=[],moved=[]
  const before=previous?.spec
  const requirements=s=>s && [s.goal,s.context,s.acceptance]
  const reset=stamp(requirements(before) ?? null)!==stamp(requirements(next.spec))
  for (const [i,s] of next.workflow.steps.entries()) {
    if (!old.has(s.id)) added.push(s.id)
    else if (reset || stamp(old.get(s.id))!==stamp(s) || previous.targets[s.id]?.stamp!==next.targets[s.id]?.stamp)
      changed.push(s.id)
    else if (previous.workflow.steps[i]?.id!==s.id) moved.push(s.id)
    old.delete(s.id)
  }
  removed.push(...old.keys())
  const affected=[...downstream(next.workflow.steps,[...added,...changed])]
  return {added,changed,removed,moved,affected,requirementsChanged:reset,
    titleChanged:before?.title!==next.spec.title || previous?.workflow.title!==next.workflow.title,
    summaryChanged:previous?.workflow.summary!==next.workflow.summary,scopeChanged:stamp(before?.scope ?? null)!==stamp(next.spec.scope),
    budgetChanged:stamp(before?.limits ?? null)!==stamp(next.spec.limits),modeChanged:before?.mode!==next.spec.mode}
}
