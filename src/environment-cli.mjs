import { resolve } from 'node:path'
import { check } from './common.mjs'
import { uuid } from './targets.mjs'
import { perform } from './app.mjs'
import { executionSpace } from './environment-ledger.mjs'

export const environmentCommands=['env','environments','templates','template','artifact','artifacts']
export const creationFlags=['copy','base','template','report-path','days','auto-cleanup']
export const selectionFlags=['environment','confirm','env-key',...creationFlags]
const options=['scope','discard','dry-run','file','report','transfer','directory','view','offset']
export function validateEnvironmentFlags(action,rest,args) {
  if (environmentCommands.includes(action)) return
  const create=action==='ask' || action==='approve' || (action==='session' && rest[0]==='new')
  for (const flag of [...options,...selectionFlags]) {
    if (args[flag]==null) continue
    check(selectionFlags.includes(flag) && (create || (action==='preview' && flag==='environment')),
      '此命令不接受 --'+flag)
  }
  if (args.environment!=null) check(uuid(args.environment),'请使用完整的 --environment UUID')
  if (creationFlags.some(k=>args[k]!=null) || args.confirm!=null || args['env-key']!=null)
    check(args.copy && args.space && !args.environment && args.confirm,
      '请先用 env preview 核对，再指定 --space、--copy 和 --confirm 环境指纹。已有副本只用 --environment')
}
function integer(raw,key) {
  if (raw==null) return
  check(/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)),'请指定非负整数 --'+key)
  return Number(raw)
}
function config(args) {
  check(args.space && args.copy,'请选择 --space 和 --copy worktree|copy|docker')
  return {space:args.space,agent:args.agent,mode:args.copy,base:args.base,template:args.template,
    days:integer(args.days,'days'),reports:args['report-path'],autoCleanup:args['auto-cleanup']}
}
export async function selectEnvironment(store,args,space=args.space) {
  if (args.copy) {
    const e=await perform(store,'environmentCreate',{...config(args),key:args['env-key'],stamp:args.confirm})
    args.environment=e.id
  }
  if (!args.environment) return
  check(space,'独立环境需要明确指定 --space')
  const e=executionSpace(store,space,args.environment,args.agent)
  args.agent=e.agent
}
export async function environmentCommand(store,action,rest,args) {
  const [op,id]=rest
  const allow=(...valid)=>{
    for (const name of Object.keys(args)) check(name==='home' || valid.includes(name),'此命令不接受 --'+name)
  }
  const api=(name,data={})=>perform(store,name,data)
  if (action==='environments' && !rest.length) {
    allow('space')
    return api('environments').filter(row=>!args.space || args.space===row.space)
  }
  if ((action==='templates' && !rest.length) || (action==='template' && op==='show' && rest.length===2)) {
    allow('space','agent')
    check(args.space || !args.agent,'按 Agent 查询模板需要指定工作区')
    const list=args.space?(await api('environmentCapabilities',{space:args.space,agent:args.agent})).templates:api('environmentTemplates')
    const options=args.agent?list.filter(t=>t.agents[args.agent]):list
    return id?check(options.find(t=>t.id===id),'未找到该模板'):options
  }
  if (action==='artifacts' && !rest.length) {
    allow('environment')
    if (args.environment!=null) check(uuid(args.environment),'请输入完整的环境 UUID')
    return api('artifacts',{environment:args.environment})
  }
  if (action==='artifact' && rest.length===2) {
    check(uuid(id),'请输入完整的成果 UUID')
    if (op==='summary' || op==='accept') {
      allow()
      return api(op==='summary'?'artifactSummary':'artifactAccept',{id})
    }
    check(['show','diff','export'].includes(op),'请选择 summary、show、diff、export 或 accept')
    allow('view','transfer',...(op==='show'?['offset']:op==='diff'?['file','report']:['directory','report']))
    check(args.file==null || args.report==null,'文件差异和报告请分开查看')
    return api(({show:'artifactShow',diff:'artifactDiff',export:'artifactExport'})[op],{id,view:args.view,
      transfer:args.transfer,file:integer(args.file,'file'),report:integer(args.report,'report'),
      offset:integer(args.offset,'offset'),directory:args.directory && resolve(args.directory)})
  }
  check(action==='env','请核对命令与参数，参见 spm --help')
  if (op==='capabilities' && rest.length===1) {
    allow('space','agent')
    check(args.space,'请指定 --space')
    return api('environmentCapabilities',{space:args.space,agent:args.agent})
  }
  if (op==='orphans' && rest.length===1) {
    allow()
    return api('environmentOrphans')
  }
  if (['preview','create'].includes(op) && rest.length===1) {
    allow('space','agent',...creationFlags,...(op==='create'?['confirm','env-key']:[]))
    const data=config(args)
    if (op==='preview') return api('environmentPreview',data)
    check(args.confirm,'请先用 env preview 核对，再用 --confirm 指定本次预览指纹')
    return api('environmentCreate',{...data,stamp:args.confirm,key:args['env-key']})
  }
  check(rest.length===2 && uuid(id),'请指定一个完整的执行环境 UUID')
  if (op==='cleanup') {
    allow('scope','discard','dry-run','confirm')
    check(!!args['dry-run']!==!!args.confirm,'请先使用 --dry-run 预览，再用 --confirm 指定回收指纹')
    return api('environmentCleanup',{id,dryRun:!!args['dry-run'],confirm:args.confirm,
      scope:args.scope ?? 'copy',discard:!!args.discard})
  }
  if (op==='stop') {
    allow('confirm')
    check(args.confirm===id,'请用 --confirm 再次指定完整环境 UUID 以停止空闲容器')
    return api('environmentStop',{id})
  }
  allow()
  const operation=({show:'environmentDetail',inspect:'environmentInspect',collect:'environmentCollect',
    retain:'environmentRetain',release:'environmentRetain',recover:'environmentRecover'})[op]
  check(typeof operation==='string','未知环境操作，参见 spm --help')
  return api(operation,{id,retain:op!=='release'})
}
