#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { Store } from '../src/store.mjs'
import { check, which, defaultHome, line, redact, configAt, defaults } from '../src/common.mjs'
import { availability } from '../src/execution.mjs'
import { inspectLocal, saveSpace, suggest } from '../src/spaces.mjs'
import { location } from '../src/targets.mjs'
import { runnerCheck } from '../src/runner-sync.mjs'
import { initialRoute, routeRecord } from '../src/router.mjs'
import { commitDraftRequest } from '../src/task-flow.mjs'
import { semanticRouter } from '../src/semantic.mjs'
import { proposeNote, reviewNote, recentNotes, recall, syncVault, vault, workspaceIndex, auditMemory } from '../src/memory.mjs'
import { receive, feishuMessage } from '../src/events.mjs'
import { submit, approve, cancel, feedback, retry, jobView } from '../src/jobs.mjs'
import { environmentCommands, environmentCommand, selectionFlags, selectEnvironment, validateEnvironmentFlags } from '../src/environment-cli.mjs'
import { missionCommands, missionCommand, missionFlags, missionSwitches } from '../src/mission-cli.mjs'
import { sessionClientVersion } from '../src/session-spec.mjs'
import { perform } from '../src/app.mjs'
import { daemonOnline } from '../src/monitor.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { temporaryDemo } from '../src/demo.mjs'
import { service } from '../src/service.mjs'
import { requestPlan, cancelPlan } from '../src/plans.mjs'
import { addSkin, setSemanticRouting, switchVault, skins } from '../src/settings.mjs'
import { searchPath } from '../src/runtime.mjs'

const usage = [
  'Super Pokémon（超级精灵） / Node.js 24+',
  '',
  '  spm demo                       临时演示，不连接模型或飞书',
  '  spm start [--show|--headless]  前台值守，可关闭浮窗',
  '  spm open                       打开工作台，必要时启动值守',
  '  spm stop                       请求退出当前桌宠和值守进程',
  '  spm init [--vault DIR]         初始化个人库，可指定 Obsidian 根目录',
  '  spm doctor | status            环境检查 / 值守和队列状态',
  '  spm monitor                    查看并发占用、排队原因和近期执行记录',
  '  spm service install|status|restart|uninstall|print [--headless]',
  '  spm inspect DIR                预览常用说明文件及项目标记',
  '  spm space list',
  '  spm space add ID PATH [--ssh HOST] [--docker NAME] [--agent codex]',
  '      [--container-id 完整ID] [--resource 共享资源标识]  SSH 与 Docker 可组合',
  '      [--runner 节点名 --runner-id 实例UUID --agent-version 版本]  仅经 SSH，容器需固定 ID',
  '      [--env-agent pi@0.87.0 ...]  Runner 宿主额外固定的独立环境 Agent，--no-env-agents 清空',
  '      [--label 名称] [--summary 用途] [--keywords 关键词] [--ref FILE ...]',
  '      [--policy hybrid|vault] [--mode plan|work] [--output auto|text] [--personal]',
  '  spm space edit ID [同上] [--no-personal] [--no-resource]',
  '  spm runner probe ID            主动核对工作区的 Runner、权限、能力和并发上限，不派发任务',
  '  spm routing [status|disable]   查看或关闭智能语义路由（默认关闭）',
  '  spm routing enable --space a,b [--agent codex]  允许用本机 Agent 比较所选工作区摘要',
  '  spm suggest "任务" [--rules-only]  推荐工作区并解释依据，不创建任务',
  '  spm missions [--archive] | mission show ID [--revision N] | mission attempt 尝试ID',
  '  spm mission log ID [--view events|versions|attempts|grants|operations|handoffs] [--before N] [--limit N]',
  '  spm mission new FILE [--key KEY]  导入 JSON 作为草稿，不连接执行节点',
  '  spm mission new "目标" --space a,b --agent codex,claude --criteria "验收要求" [--nodes local,node]',
  '  spm mission plan ID --agent codex    仅请求本机规划建议',
  '  spm workflow templates | workflow template 名称 目标文件 [--artifact 成果ID]',
  '  spm workflow validate FILE | workflow show ID [--revision N]',
  '  spm workflow save ID [FILE] --generation N     核实实际目标，保存新版本',
  '  spm mission approve ID --confirm 指纹 [--execute 步骤ID,步骤ID] [--auto-retry] [--auto-rework]',
  '  spm mission start|pause|resume|revoke|cancel|archive|unshare ID',
  '  spm mission execute|retry|rework|reconcile ID STEP --confirm 步骤指纹 [返工可选 --instruction 要求]',
  '  spm mission decide ID STEP --choice 选项 --confirm 步骤指纹',
  '  spm mission report ID [--markdown] | mission accept ID --confirm 报告摘要',
  '  spm mission discard ID 操作ID --confirm 清理失败时间戳    仅重试清理原交接暂存',
  '  spm handoffs [任务ID] | handoff show ID | handoff select ID 摘要 --confirm 指纹',
  '  spm handoff read ID --confirm 指纹    单独授权并读取指定的文本报告到本机，等待核对',
  '  spm handoff approve ID --grant read,transfer,input --confirm 指纹 | handoff revoke ID --confirm 指纹',
  '  spm plan "目标" --space a,b --agent codex  用本机 Agent 生成待确认的分工',
  '  spm plans | plan-show N | plan-cancel N',
  '  spm ask "今天的工作总结" [--space ID]   查看本机进展，不派发任务',
  '  spm ask "任务" [--space ID] [--agent ID] [--run] [--rules-only] [--as-task]',
  '  进展问题在 ask 和 suggest 中优先本机识别。明确要按普通任务路由时使用 --as-task。',
  '  spm recommend ID "任务"  只按本机规则比较本机项目的工具，不调用模型',
  '  spm preview ID "任务" [--agent ID | --instance 安装]  核对目标、权限和资料，不调用模型',
  '  spm preview-job N [--instance 安装]  核对现有草稿，包括交接清单及批准指纹',
  '  ask、approve、session new 也可用 --instance codex:managed、codex:external 或 dsh:external 等明确安装。',
  '  spm environments [--space ID] | env capabilities --space ID [--agent ID] | env orphans',
  '  spm env preview|create --space ID --copy worktree|copy|docker [--agent ID] [--base HEAD|分支|SHA]',
  '      [--template ID] [--report-path 相对路径 ...] [--days 天数] [--auto-cleanup]',
  '      创建需加 --confirm 预览指纹 [--env-key 幂等标识]。ask、approve、session new 也可用同组参数。',
  '  spm env show|inspect|collect|retain|release|recover ID | env stop ID --confirm ID',
  '  spm env cleanup ID [--scope copy|container|profile] [--discard] --dry-run | --confirm 回收指纹',
  '  spm templates [--space ID --agent ID] | template show ID [--space ID --agent ID] | artifacts [--environment ID]',
  '  spm artifact summary|accept ID | artifact show ID [--offset 0] | artifact diff ID [--file 0 | --report 0]',
  '  spm artifact export ID [--directory DIR] [--report 0]    默认导出到私有 exports 目录',
  '      show、diff、export 可选 --view cumulative|turn|committed|index。远端需 --transfer。',
  '  ask、preview、approve、session new 可用 --environment ID 复用已核实的副本。',
  '  spm sessions [--space ID] [--agent ID] [--status 状态]',
  '  spm session new --space ID [--agent ID] [--title 名称] [--key 唯一标识] [首条消息]',
  '  spm session show ID [--before 轮次] [--limit 1..50]',
  '  spm session send ID 消息 [--send-mode auto|next|steer|follow_up] [--key 唯一标识]',
  '  spm session interrupt|resume|close|archive ID | session rename ID 新名称',
  '  spm session clear ID --local-only    仅清理已归档的本地会话记录',
  '  spm approvals [--history] | approval show|allow|deny ID',
  '  spm approval answer ID 答复 [答复...]  按提问顺序传参',
  '  会话创建和消息发送可用 --stdin 从管道读取正文。发送会启动下一轮或追加，可能产生模型费用。',
  '  spm jobs | job N | approve N [--space ID] [--agent ID] [--stamp 预览指纹]',
  '  spm cancel N | retry N [补充] | feedback N useful|revise',
  '  spm verify N --stopped [--reason 核实依据]  本机核实目标已停止，解除占用，不回滚文件',
  '  spm note SCOPE memory|knowledge "内容" [--save]',
  '  spm notes | review N save|reject|archive | recall SCOPE [关键词]',
  '  spm atlas [关键词]              个人索引、近期任务和按工作区取原文的指引',
  '  spm audit [SCOPE]              在本机检查缺失、修改、重复与长期未用的资料',
  '  spm events                     查看最近通知',
  '  spm events N [--run-id ID] [--after SEQ | --before SEQ] [--limit 1..100]',
  '  spm events N --follow [--after SEQ]  逐行查看执行活动，结束或待核实时停止',
  '  spm sync | read N|all | pause | resume | quiet | wake',
  '  spm skin add DIR | skin list | skin use NAME',
  '  spm ingest SOURCE              从 stdin 接收 JSON 通知（限本机调用）',
  '',
  '未预填完整容器 ID 时，首次派发前按名称绑定。共享挂载或 SSH 别名请使用相同 --resource。',
  'SCOPE 为 personal 或某个工作区 ID。--run 需要显式指定 --space。',
  '启用语义路由后，suggest 和 ask 仅在规则不确定时调用本机 Agent，可能产生费用。--rules-only 仅用本地规则。',
  '数据目录由 SUPER_POKEMON_HOME 或 --home 指定，默认 ~/.super-pokemon。',
].join('\n')

const opts = {
  string: [...missionFlags,'home','space','agent','instance','vault','ssh','docker','resource','container-id','reason','stamp','mode','policy','label','summary','keywords',
    'environment','env-key','copy','base','template','days','confirm','scope','file','report','view','directory','offset',
    'title','key','send-mode','status','output','run-id','after','before','limit','runner','runner-id','agent-version'],
  boolean: [...missionSwitches,'version','show','headless','personal','no-personal','run','save','help','rules-only','as-task','no-resource','no-env-agents','stopped','follow','stdin','local-only','history','auto-cleanup','discard','dry-run','transfer'],
}
function parse(argv) {
  const options = { ref: { type: 'string', multiple: true }, 'report-path':{type:'string',multiple:true}, 'env-agent':{type:'string',multiple:true} }
  for(const [type,names] of Object.entries(opts)) for(const name of names) options[name]={type}
  const parsed=parseArgs({ args:argv, options, allowPositionals:true, strict:true, tokens:true })
  const seen=new Set()
  for (const {kind,name} of parsed.tokens) {
    if (kind!=='option' || name==='ref' || name==='report-path' || name==='env-agent') continue
    check(!seen.has(name),'请勿重复指定 --'+name)
    seen.add(name)
  }
  return parsed
}
const print = result => {
  if (result !== undefined) console.log(typeof result==='string'?result:JSON.stringify(result,null,2))
}
function status(store) {
  const services=store.services()
  return {
    running: daemonOnline(services.daemon),
    paused:store.get('paused',false), home:store.home,
    queue:store.many('SELECT status,count(*) AS count FROM jobs GROUP BY status'),
    unread:store.one('SELECT count(*) AS n FROM events WHERE seen=0').n,
    pendingNotes:store.one("SELECT count(*) AS n FROM notes WHERE status='pending'").n,
    services,
  }
}
function spaceCommand(store,[operation,id,path],args) {
  if (operation==='list' || !operation) return store.spaces().map(s=>s.runner?{...s,runnerCheck:runnerCheck(store,s.id)}:s)
  check(['add','edit'].includes(operation),'space add|list|edit')
  check(!args['no-env-agents'] || !args['env-agent'],'独立环境 Agent 选项冲突')
  check(!args['no-resource'] || args.resource == null,'共享资源选项冲突')
  for (const field of ['ssh','docker','container-id','resource','runner','runner-id','agent-version'])
    check(args[field] == null || args[field].trim(), '--'+field+' 不能为空')
  check(!args.personal || !args['no-personal'],'个人上下文选项冲突')
  const edit=operation==='edit'
  const old=edit?store.requireSpace(id):null
  const local=!(args.ssh || args.docker || old?.ssh || old?.container)
  check(path||old,'请提供工作区路径')
  const result=saveSpace(store,{
    id,root:path?(local?resolve(path):path):old.root,ssh:args.ssh,container:args.docker,
    runner:args.runner,runnerId:args['runner-id'],agentVersion:args['agent-version'],
    environmentAgents:args['no-env-agents']?[]:args['env-agent'],
    containerId:args['container-id'],resource:args['no-resource']?'':args.resource,
    mode:args.mode,output:args.output,agent:args.agent,label:args.label,policy:args.policy,refs:args.ref,
    summary:args.summary,keywords:args.keywords,personal:args['no-personal']?false:args.personal,
  },edit)
  syncVault(store)
  return result
}
function routingCommand(store, operation, args) {
  const current = store.config.semanticRouting
  if (!operation || operation === 'status') return current
  if (operation === 'disable') return setSemanticRouting(store,{ ...current, enabled:false })
  check(operation === 'enable' && args.space, '用法：spm routing enable --space a,b [--agent codex] | disable | status')
  return setSemanticRouting(store,{
    enabled:true, agent:args.agent ?? current.agent, spaces:args.space.split(',').map(id=>id.trim()),
  })
}
function preview(store, space, prompt, agent,environment,stampHint,binding) {
  const result=perform(store,'context',{space,prompt,agent:agent || (!environment?store.requireSpace(space).agent:undefined),
    environment,direct:true,stamp:stampHint,instance:binding?.instance,analysisOnly:binding?.task?.analysisOnly})
  return previewFields(store,result)
}
function previewFields(store,result) {
  const s=result.space
  const {workspace,overview,references,items,stamp}=result
  return {workspace,overview,references,items,stamp,agent:result.agent,destination:location(s),
    ...(s.environment?{environment:s.environment,environmentMode:s.environmentMode,authorization:s.intent}:{}),
    ...(s.runner?{runnerCheck:runnerCheck(store,s.id),capabilities:result.agentInfo.capabilities}:{}),
    personal:s.personal && !s.transfer,mode:s.mode,policy:s.policy,custom:result.agentInfo?.custom,protocol:result.agentInfo?.protocol,
    ...(result.instance?{instance:result.instance,installation:{path:result.agentInfo?.path,version:result.agentInfo?.version,
      provider:result.agentInfo?.provider,account:result.agentInfo?.account,model:result.agentInfo?.model,
      method:result.agentInfo?.method,execution:result.agentInfo?.execution}}:{}),
    ...(result.advice?{reason:result.advice.summary,blocked:result.blocked,
      required:result.advice.needs.required,confirmations:result.advice.confirmations}:{}),
    warning:[s.kind!=='local' && '任务和引用资料将发送至目标环境。断线或取消后可能需核实现场。',
      s.container && !s.containerId && '首次派发前按名称绑定完整容器 ID。',
      result.instance && '所选工具可能向模型服务发送内容、消耗额度或产生费用，服务和价格请在原工具核对。',
      result.instance==='dsh:external' && '工具可能另发含任务文字的标题生成请求。',
      result.agentInfo?.argv && 'ZCode 在目标机进程参数中接收任务。'].filter(Boolean).join('')}
}
function savedPreviewInput(store,id,args) {
  const job=store.job(id)
  const route=routeRecord(store,job)
  const instance=args.instance || route?.instance
  return {id,space:args.space || job.space,environment:args.environment || job.environment,stamp:args.stamp,
    ...(args.agent?{agent:args.agent}:{}),...(instance?{selection:'manual',instance,agent:args.agent || instance.split(':')[0]}:{})}
}
function compareTools(store,space,prompt) {
  check(prompt.trim(),'请说明本次任务')
  const result=perform(store,'context',{space,prompt,selection:'auto',direct:true,allowWrite:false})
  const a=check(result.advice,'该项目沿用原目标设置，请先在本机普通项目中启用工具策略。')
  const candidate=c=>({instance:c.key,version:c.version,account:c.account,service:c.provider,model:c.model,
    execution:c.execution,why:c.reason || c.why,source:c.sourceJob})
  return {space,mode:result.space.mode,needs:a.needs,recommended:a.recommended,reason:a.summary,confirmations:a.confirmations,
    eligible:a.eligible.map(candidate),unavailable:a.unavailable.map(candidate),warning:'建议不含执行授权，费用和本次权限请在预览中核对。'}
}
function approveCommand(store, id, args) {
  return store.tx(()=>{
    store.config=configAt(store.home)
    const job=store.job(id)
    const binding=routeRecord(store,job)
    if (binding?.task?.decision || binding?.task?.transfer || /^[a-f0-9]{64}$/.test(args.stamp)) {
      check(args.stamp,'请先使用 preview-job 核对这份草稿，再通过 --stamp 确认。')
      return perform(store,'dispatch',savedPreviewInput(store,id,args))
    }
    let current
    if (args.stamp != null) {
      const space=args.space||job.space
      const agent=args.agent||((!job.space||job.space===space)&&job.agent)||undefined
      current=preview(store,space,job.prompt,agent,args.environment || job.environment,args.stamp,{...binding,instance:args.instance || binding?.instance})
      check(current.stamp===args.stamp,'预览已变化，请重新核对目标、权限和资料')
    }
    const accept=()=>approve(store,id,{space:args.space,agent:args.agent,environment:args.environment,
      ...(args.instance?{instance:args.instance}:{})},null,current?.items)
    return jobView(current?commitDraftRequest(store,{stamp:args.stamp},accept):accept())
  })
}
async function routeCommand(store, action, prompt, args) {
  // Before selecting a copy (which may create one), reading context or
  // asking a semantic router. This branch never submits a job.
  const intent=!args['as-task'] && perform(store,'progressIntent',{prompt,space:args.space})
  if (intent) {
    check(!args.run && !args.copy && !args.environment,'识别为本机进展问题，未执行。若确需作为任务执行，请明确指定 --as-task')
    const view={kind:'progress',intent}
    if (action==='suggest' || intent.clarify) return view
    if (['contract','delivery'].includes(intent.type)) return {...view,next:'请在工作台核对项目、资料和工具范围，再预览协作计划。'}
    const read=intent.type==='report'?'progressReport':'progressQuery'
    return {...view,result:perform(store,read,intent.options)}
  }
  if (action==='ask') {
    check(prompt.trim() && prompt.trim().length<=6000 && redact(prompt)===prompt,'请检查任务长度和敏感信息')
    await selectEnvironment(store,args)
  }
  const input = {space:args.space,agent:args.agent,instance:args.instance,prompt,environment:args.environment,cwd:process.cwd()}
  check(!args.run || (action === 'ask' && args.space), '直接入队需要明确指定 --space')
  if (args.agent) check(store.agents.includes(args.agent),'Agent 未注册')
  let advice
  const router = semanticRouter(store)
  if (!input.space && store.config.semanticRouting.enabled && !args['rules-only']) {
    const stop = () => router.cancel()
    process.once('SIGINT',stop)
    process.once('SIGTERM',stop)
    try { advice = await router.suggest(input) }
    finally {
      process.removeListener('SIGINT',stop)
      process.removeListener('SIGTERM',stop)
    }
    check(advice.route.code !== 'cancelled','语义推荐已取消')
  }
  if (action === 'suggest') return advice?.route ?? (input.space ? initialRoute(store,input) : suggest(store,prompt,input.cwd))
  return store.tx(()=>{
    const route = advice?.token ? router.resolve(advice.token,input) : null
    const job = submit(store,input,route)
    return args.run ? approveCommand(store,job.id,args) : job
  })
}
async function activityCommand(store,id,args) {
  const query = {id,runId:args['run-id']}
  for (const key of ['after','before','limit']) {
    if (args[key] == null) continue
    check(/^\d+$/.test(args[key]),'请指定整数 --'+key)
    query[key] = Number(args[key])
  }
  if (!args.follow) return perform(store,'executionEvents',query)
  check(query.before == null,'实时跟随只支持 --after')
  query.after ??= 0
  try {
    await pipeline(followActivities(store,query),process.stdout,{end:false})
  } catch (error) {
    // A reader such as `head` may intentionally stop after the first row.
    if (error.code !== 'EPIPE') throw error
  }
}
async function* followActivities(store,query) {
  let gaps=0
  for (;;) {
    const page = perform(store,'executionEvents',query)
    if (page.status === 'queued' && !query.runId) {
      await delay(400)
      continue
    }
    query.runId = page.runId
    if (page.runner?.gaps>gaps) {
      gaps=page.runner.gaps
      console.error('Runner 保留窗口以外累计缺少 '+gaps+' 条远端活动')
    }
    if (page.firstSeq > query.after+1) console.error('更早的活动已清理，从 #'+page.firstSeq+' 继续')
    for (const event of page.events) yield JSON.stringify({...event,simulated:page.simulated})+'\n'
    query.after = page.nextSeq
    if (page.hasMore) continue
    if (page.runStatus !== 'running' && !(page.status==='queued' && page.runStatus==='queued')) return
    await delay(400)
  }
}
async function sessionCommand(store,action,rest,args) {
  const [op,id,...extra]=rest
  const options=(...allowed)=>{
    for (const name of Object.keys(args)) check(name==='home' || allowed.includes(name),'此命令不接受 --'+name)
  }
  const input=async words=>{
    if (!args.stdin) return words.join(' ')
    check(!words.length && !process.stdin.isTTY,'--stdin 请仅从管道提供一条消息')
    const chunks=[]
    let size=0
    for await (const chunk of process.stdin) {
      size+=chunk.length
      check(size<=48000,'会话输入过长，请控制在 12000 字以内')
      chunks.push(chunk)
    }
    try { return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)) }
    catch { throw new Error('请从管道输入有效的 UTF-8 文本') }
  }
  if (action==='sessions' && !rest.length) {
    options('agent','space','status')
    return perform(store,'sessions',args)
  }
  if (action==='approvals' && !rest.length) {
    options('history')
    return perform(store,'approvals',args)
  }
  if (action==='approval' && id) {
    options()
    if (op==='show' && !extra.length) return perform(store,'approval',{id})
    if (op==='answer' && extra.length) return perform(store,'respond',{id,decision:'answer',answers:extra})
    check(['allow','deny'].includes(op) && !extra.length,'请核对请求编号和答复方式')
    return perform(store,'respond',{id,decision:op})
  }
  check(action==='session','请使用 sessions、session、approvals 或 approval')
  if (op==='new') {
    options('agent','instance','space','title','stdin','key',...selectionFlags)
    check(args.space,'创建会话需要指定 --space')
    const text=await input(rest.slice(1))
    await selectEnvironment(store,args)
    return perform(store,'newSession',{space:args.space,agent:args.agent,instance:args.instance,title:args.title,environment:args.environment,clientKey:args.key,text})
  }
  check(id,'请指定会话 ID')
  if (op==='send') {
    options('key','send-mode','stdin')
    return perform(store,'sendMessage',{id,text:await input(extra),clientKey:args.key,mode:args['send-mode']})
  }
  if (op==='show' && !extra.length) {
    options('limit','before')
    return perform(store,'session',{id,before:args.before==null?undefined:Number(args.before),
      limit:args.limit==null?undefined:Number(args.limit)})
  }
  if (op==='clear') {
    options('local-only')
    check(args['local-only'] && !extra.length,'仅清理本地记录需明确指定 --local-only')
  } else {
    options()
    check(op==='rename' || (['resume','interrupt','archive','close'].includes(op) && !extra.length),'无效的会话操作')
  }
  return perform(store,'changeSession',{id,action:op,title:extra.join(' ')})
}
async function command(store,action,rest,args) {
  const [a,b,...tail]=rest
  const id=Number(a)
  if (missionCommands.includes(action)) return missionCommand(store,action,rest,args)
  if (environmentCommands.includes(action)) return environmentCommand(store,action,rest,args)
  switch(action) {
    case 'session': case 'sessions': case 'approvals': case 'approval':return sessionCommand(store,action,rest,args)
    case 'init':
      if(args.vault) switchVault(store,resolve(args.vault))
      syncVault(store)
      return {home:store.home,vault:vault(store),config:join(store.home,'config.json')}
    case 'doctor':
      return {node:process.version,system:process.platform,agents:availability(store),
        dependencies:Object.fromEntries(['dsh','ssh','docker','lark-cli','swiftc'].map(name=>[name,which(name)??null])),
        feishuEnabled:store.config.feishu.enabled,semanticRouting:store.config.semanticRouting,
        spaces:store.spaces().map(s=>s.id),...status(store)}
    case 'status':return status(store)
    case 'monitor':return perform(store,'monitor')
    case 'stop': {
      const owner=store.services().daemon?.owner
      if(!owner) return '值守未在运行'
      store.set('stopRequested',owner)
      return '已请求停止值守。直连任务可能中断，已交给 Runner 的任务可在节点继续运行。'
    }
    case 'service':return service(store,a||'status',args.headless)
    case 'space':return spaceCommand(store,rest,args)
    case 'runner': {
      check(a==='probe' && b && !tail.length,'请使用 spm runner probe 工作区ID')
      check(Object.keys(args).every(key=>key==='home'),'runner probe 只核对已登记的配置，不支持额外执行选项')
      const result=await perform(store,'runnerProbe',{space:b})
      if (result.status!=='ready') process.exitCode=1
      return result
    }
    case 'routing':return routingCommand(store,a,args)
    case 'suggest':case 'ask':return routeCommand(store,action,rest.join(' '),args)
    case 'plan':return requestPlan(store,{planner:args.agent||'codex',goal:rest.join(' '),spaces:args.space?.split(',')})
    case 'plans':return store.many('SELECT id,goal,planner,status,error,updated FROM plans WHERE id NOT IN (SELECT plan FROM mission_plans) ORDER BY id DESC LIMIT 50')
    case 'plan-show':return perform(store,'plan',{id})
    case 'plan-cancel':return cancelPlan(store,id)
    case 'recommend':return store.read(()=>compareTools(store,a,rest.slice(1).join(' ')))
    case 'preview-job':return store.read(()=>previewFields(store,perform(store,'context',savedPreviewInput(store,id,args))))
    case 'preview':return store.read(()=>preview(store,a,rest.slice(1).join(' '),args.agent,args.environment,null,args))
    case 'approve': {
      const job=store.job(id)
      check(job.status==='proposed','任务已处理，不能重复分发')
      await selectEnvironment(store,args,args.space || job.space)
      return approveCommand(store,id,args)
    }
    case 'cancel': {
      const job=jobView(cancel(store,id))
      return ['running','unverified'].includes(job.status)?{...job,warning:'已请求取消。请查看任务状态，目标未确认停止时仍会保留资源占用。'}:job
    }
    case 'verify': {
      return store.tx(()=>{
        const job=perform(store,'verify',{id,stopped:args.stopped,reason:args.reason})
        const {dispatch}=perform(store,'job',{id})
        return {id,status:job.status,dispatch,message:'已解除占用，未回滚文件。已排队的相关任务可继续分发。'}
      })
    }
    case 'retry':return retry(store,id,rest.slice(1).join(' '))
    case 'feedback':return jobView(feedback(store,id,b))
    case 'jobs':return store.many('SELECT id,prompt,origin,space,agent,environment,status,feedback,updated FROM jobs ORDER BY id DESC LIMIT 100')
    // Keep the original local CLI field. The workbench never needs raw adapter arguments.
    case 'job':return store.read(()=>({...perform(store,'job',{id}),plan:store.job(id).plan}))
    case 'events':return a == null ? store.many('SELECT * FROM events ORDER BY id DESC LIMIT 100') : activityCommand(store,id,args)
    case 'note':{
      const note=proposeNote(store,{scope:a,kind:b,body:tail.join(' ')})
      return args.save&&note.status==='pending'?reviewNote(store,note.id,'save'):note
    }
    case 'notes':return recentNotes(store)
    case 'review':return reviewNote(store,id,b)
    case 'recall':return recall(store,a,rest.slice(1).join(' '),{workspaceOnly:true})
    case 'atlas':return workspaceIndex(store,rest.join(' '))
    case 'audit':return auditMemory(store,a)
    case 'read':return perform(store,'seen',{id:a==='all'?a:id})
    case 'pause':case 'resume':return perform(store,'paused',{on:action==='pause'})
    case 'quiet':case 'wake':return perform(store,'quiet',{on:action==='quiet'})
    case 'sync':return perform(store,'sync')
    case 'skin':
      if(a==='add') return addSkin(store,resolve(check(b,'需要外观目录')))
      if(a==='use') return perform(store,'skin',{name:b})
      return skins(store)
    case 'ingest': {
      check(a && !['system','dsh','agent','manual','planner','session','mission','environment'].includes(a),'请输入独立事件来源')
      const input=readFileSync(0,'utf8')
      check(input.length<=1000000,'事件过大')
      const event=JSON.parse(input)
      if(a==='feishu') {
        const parsed=feishuMessage(event,store.config.feishu)
        return parsed?receive(store,a,parsed):null
      }
      return receive(store,a,{key:event.key||randomUUID(),title:event.title,body:event.body,goal:event.goal,
        task:event.task?{prompt:event.task.prompt,space:event.task.space,agent:event.task.agent}:undefined})
    }
    default:throw new Error('未知命令，请执行 spm --help')
  }
}
async function main() {
  process.env.PATH = searchPath()
  const {values:args,positionals:[action,...rest]}=parse(process.argv.slice(2))
  if (args.version || action==='version') return print(sessionClientVersion)
  if(!action||args.help||action==='help') return print(usage)
  check(process.env.SUPER_POKEMON_WORKER!=='1','执行进程无权使用控制机 CLI，请在本机工作台或终端操作')
  if (args['as-task']) check(['ask','suggest'].includes(action),'--as-task 仅用于 ask 和 suggest')
  const mission=missionCommands.includes(action)
  if (!mission) {
    validateEnvironmentFlags(action,rest,args)
    for (const flag of [...missionFlags,...missionSwitches]) check(args[flag]==null,'此命令不接受 --'+flag)
  }
  if (args.instance!=null) {
    check(['preview','preview-job','ask','approve'].includes(action) || action==='session' && rest[0]==='new','此命令不支持 --instance')
    check(!args.environment && !args.copy && (action!=='ask' || args.space),'安装实例只能用于已指定的本机原项目')
    check(/^(?:codex:(?:external|managed)|(?:dsh|pi|claude):external)$/.test(args.instance),'请使用确切安装实例 ID。')
    const agent=args.instance.split(':')[0]
    check(!args.agent || args.agent===agent,'Agent 与安装实例不匹配。')
    args.agent=agent
  }
  const editing=action==='space' && ['add','edit'].includes(rest[0])
  if (editing) check(rest.length<=3,'每次只能指定一个工作目录，含空格的路径请加引号')
  for (const flag of ['ssh','docker','runner','runner-id','agent-version','env-agent','no-env-agents','resource','no-resource','container-id','mode','output','policy','ref','personal','no-personal','label','summary','keywords']) {
    if (args[flag] != null) check(editing,'--'+flag+' 只能用于登记或编辑工作区')
  }
  for (const flag of ['agent','space','home']) if (args[flag]!=null) check(args[flag].trim(),'--'+flag+' 不能为空')
  const interactive=mission || ['session','sessions','approvals','approval'].includes(action)
  for (const option of ['key','send-mode','title','status','stdin','local-only','history']) {
    if (args[option]!=null) check(interactive,'--'+option+' 只用于会话管理')
  }
  const choosing=interactive || environmentCommands.includes(action) || ['ask','suggest','approve','plan'].includes(action) || (action==='routing' && rest[0]==='enable')
  if (args.space!=null) check(choosing,'此命令不支持 --space')
  if (args.agent!=null) check(choosing || editing || action==='preview' || action==='preview-job','此命令不支持 --agent')
  if (args.vault!=null) check(action==='init','--vault 只能用于 init')
  if (['approve','preview-job','cancel','verify'].includes(action)) check(rest.length===1 && /^[1-9]\d*$/.test(rest[0]),'请指定单个任务编号')
  if (action==='events' && rest.length) check(rest.length===1 && /^[1-9]\d*$/.test(rest[0]),'请指定单个任务编号')
  for (const flag of ['after','before','limit','run-id','follow']) {
    if (args[flag]!=null) check(interactive || action==='events' && rest.length===1,'--'+flag+' 只用于 events 任务编号')
  }
  if(args.stamp!=null) check(action==='approve'||(action==='ask'&&args.run),'预览指纹只能用于 approve 或 ask --run')
  if(args.stopped||args.reason!=null) check(action==='verify','核实选项只能用于 verify')
  if(action==='inspect') return print(inspectLocal(resolve(rest[0]||'.')))
  const demo=action==='demo'
  const sample=demo ? temporaryDemo() : null
  const home=sample?.store.home ?? (args.home?resolve(args.home):defaultHome())
  // The daemon validates config before each dispatch. Let it start blocked
  // so an invalid config cannot strand an existing Runner or its cancellation.
  const recovery=(mission && ['show','pause','revoke','cancel','report'].includes(rest[0])) || (['environments','artifacts'].includes(action) || (action==='env' && ['show','inspect','stop','recover'].includes(rest[0])) ||
    (action==='artifact' && ['summary','show','diff'].includes(rest[0]))) || ['start','open','monitor','job','events','cancel','verify','stop','sessions','approvals'].includes(action) ||
    (action==='session' && ['show','interrupt','archive','close'].includes(rest[0])) ||
    (action==='approval' && rest[0]==='show')
  const store=sample?.store ?? new Store(home,recovery?defaults():undefined)
  try {
    if(recovery) {
      try { store.config=configAt(store.home) }
      catch { store.config.parallel=null }
    }
    if(demo||action==='start'||action==='open') {
      if(!args.headless && process.platform!=='darwin') check(!demo,'桌宠演示需要 macOS')
      const daemon=startDaemon(store,{show:demo||action==='open'||args.show,headless:!!args.headless||process.platform!=='darwin'})
      if (!daemon) return print('已有值守进程')
      print(demo?'超级精灵演示已启动，退出后自动删除临时数据。':'超级精灵正在值守，数据目录 '+home)
      process.exitCode=await daemon.done
    } else print(await command(store,action,rest,args))
  } finally {
    if(sample) sample.close()
    else store.close()
  }
}
main().catch(error=>{console.error('超级精灵 · '+line(redact(error.message),500));process.exitCode=1})
