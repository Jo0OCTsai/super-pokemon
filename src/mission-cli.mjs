import { realpathSync } from 'node:fs'
import { check } from './common.mjs'
import { readSafe, utf8 } from './environment-fs.mjs'
import { missionApi } from './mission-view.mjs'
import { validateDocument, parseDocument, missionSpec } from './workflows.mjs'

export const missionCommands=['missions','mission','workflow','handoffs','handoff']
export const missionFlags=['criteria','artifact','nodes','copies','execute','grant','choice','instruction','revision','generation']
export const missionSwitches=['auto-rework','auto-retry','markdown','archive']
const csv=v=>v?.split(',')
function file(path) {
  check(path,'请输入本地工作流 JSON 文件路径')
  const raw=readSafe(realpathSync.native(path),256*1024)
  return parseDocument(utf8(raw))
}
function integer(str) {
  check(typeof str==='string' && /^\d+$/.test(str) && Number.isSafeInteger(Number(str)),'请输入有效版本或状态序号')
  return Number(str)
}
export async function missionCommand(db,action,rest,args) {
  const [op,id,step]=rest
  const api=(a,data={})=>missionApi(db,a,data)
  function only(length,...keys) {
    check(rest.length<=length && Object.keys(args).every(k=>k==='home' || keys.includes(k)),'参数与操作不匹配，请查看 spm --help')
  }
  if (action==='missions') {
    only(0,'limit','before','archive')
    return api('missions',{limit:args.limit?integer(args.limit):60,before:args.before?integer(args.before):undefined,archive:args.archive})
  }
  if (action==='handoffs') {
    only(1)
    return api('handoffs',{mission:op})
  }
  if (action==='workflow') {
    if (op==='templates') { only(1); return api('missionTemplates') }
    if (op==='template') {
      only(3,'artifact')
      const spec=missionSpec(file(step))
      return {...spec,workflow:api('missionTemplate',{template:id,spec,artifact:args.artifact})}
    }
    if (op==='validate') {
      only(2)
      return {valid:true,document:validateDocument(file(id)),scope:'schema'}
    }
    if (op==='show') {
      only(2,'revision')
      return api('mission',{id,revision:args.revision?integer(args.revision):undefined}).plan
    }
    if (op==='save') {
      only(3,'generation')
      const input=step && validateDocument(file(step))
      const {workflow,...spec}=input || {}
      return api('missionSave',{id,generation:integer(args.generation),workflow,spec:input?spec:undefined})
    }
    throw new Error('请使用 workflow validate、show 或 save')
  }
  if (action==='handoff') {
    const h=api('handoff',{id})
    if (op==='show') { only(2); return h }
    only(op==='select'?3:2,'confirm',...(op==='approve'?['grant']:[]))
    check(args.confirm===h.confirm,'请先用 handoff show 核对范围并提供 --confirm 指纹')
    return api('handoffAction',{id,action:op,content:step,seal:h.seal,generation:h.generation,grants:csv(args.grant)})
  }
  if (op==='new') {
    only(2,'key','space','agent','criteria','nodes','copies')
    if (args.space) {
      const spec=missionSpec({goal:id,acceptance:[args.criteria],scope:{spaces:csv(args.space),agents:csv(args.agent),
        nodes:csv(args.nodes) ?? ['local'],copies:csv(args.copies) ?? ['worktree']}})
      return api('missionCreate',{spec,key:args.key})
    }
    only(2,'key')
    const doc=file(id)
    const {workflow,...spec}=doc && Object.hasOwn(doc,'workflow')?validateDocument(doc):missionSpec(doc)
    return api('missionCreate',{spec,key:args.key,workflow})
  }
  if (op==='log') {
    only(2,'view','limit','before')
    return api('missionLog',{id,view:args.view,before:args.before===undefined?undefined:integer(args.before),
      limit:args.limit===undefined?undefined:integer(args.limit)})
  }
  if (op==='show') { only(2,'revision'); return api('mission',{id,revision:args.revision?integer(args.revision):undefined}) }
  if (op==='attempt') { only(2); return api('missionAttempt',{id}) }
  if (op==='report') {
    only(2,'markdown')
    const data=api('missionReport',{id})
    return args.markdown?data.markdown:data
  }
  const m=api('mission',{id})
  if (op==='plan') {
    only(2,'agent')
    return api('missionPlan',{id,generation:m.generation,planner:args.agent || 'codex'})
  }
  const data={id,action:op,revision:m.revision,generation:m.generation,seal:m.plan?.seal}
  if (op==='approve') {
    only(2,'confirm','execute','auto-rework','auto-retry')
    check(args.confirm===m.confirm,'请先用 mission show 核对执行计划和范围，再提供 --confirm 指纹')
    Object.assign(data,{execute:csv(args.execute),autoRetry:args['auto-retry'],autoRework:args['auto-rework']})
  } else if (['execute','decide','retry','rework','reconcile'].includes(op)) {
    only(3,'confirm',...(op==='decide'?['choice']:op==='rework'?['instruction']:[]))
    const c=m.steps.find(s=>s.step===step)
    check(c && args.confirm===c.confirm,'请先查看该步骤并提供 --confirm 步骤指纹')
    Object.assign(data,{step,stepGeneration:c.generation,choice:args.choice,instruction:args.instruction})
  } else if (op==='discard') {
    only(3,'confirm')
    const failed=m.discards.find(q=>q.id===step)
    check(failed && String(failed.finished)===args.confirm,'请先用 mission show 核对暂存清理登记并提供 --confirm 完成时间戳')
    Object.assign(data,{effect:failed.id,finished:failed.finished})
  } else if (op==='accept') {
    only(2,'confirm')
    data.report=args.confirm
  } else {
    only(2)
    check(['start','pause','resume','cancel','revoke','archive','unshare'].includes(op),'请查看 spm --help 的超级任务命令')
  }
  return api('missionAction',data)
}
