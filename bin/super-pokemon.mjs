#!/usr/bin/env node
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Store } from '../src/store.mjs'
import { check, which, defaultHome, line, redact, configAt, defaults } from '../src/common.mjs'
import { availability } from '../src/execution.mjs'
import { inspectLocal, saveSpace, suggest } from '../src/spaces.mjs'
import { initialRoute } from '../src/router.mjs'
import { semanticRouter } from '../src/semantic.mjs'
import { proposeNote, reviewNote, recentNotes, recall, syncVault, contextFor, vault, workspaceIndex, auditMemory } from '../src/memory.mjs'
import { receive, feishuMessage } from '../src/events.mjs'
import { submit, approve, cancel, feedback, retry } from '../src/jobs.mjs'
import { perform } from '../src/app.mjs'
import { daemonOnline } from '../src/monitor.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { seedDemo } from '../src/demo.mjs'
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
  '  spm space add ID PATH [--ssh HOST|--docker NAME] [--agent codex]',
  '      [--label 名称] [--summary 用途] [--keywords 关键词] [--ref FILE ...]',
  '      [--policy hybrid|vault] [--mode plan|work] [--personal]',
  '  spm space edit ID [同上] [--no-personal]',
  '  spm routing [status|disable]   查看或关闭智能语义路由（默认关闭）',
  '  spm routing enable --space a,b [--agent codex]  允许用本机 Agent 比较所选工作区摘要',
  '  spm suggest "任务" [--rules-only]  推荐工作区并解释依据，不创建任务',
  '  spm plan "目标" --space a,b --agent codex  用本机 Agent 生成待确认的分工',
  '  spm plans | plan-show N | plan-cancel N',
  '  spm ask "任务" [--space ID] [--agent ID] [--run] [--rules-only]',
  '  spm preview ID "任务"           检查将引用的资料，不调用模型',
  '  spm jobs | job N | approve N [--space ID] [--agent ID]',
  '  spm cancel N | retry N [补充] | feedback N useful|revise',
  '  spm note SCOPE memory|knowledge "内容" [--save]',
  '  spm notes | review N save|reject|archive | recall SCOPE [关键词]',
  '  spm atlas [关键词]              个人索引、近期任务和按工作区取原文的指引',
  '  spm audit [SCOPE]              在本机检查缺失、修改、重复与长期未用的资料',
  '  spm sync | events | read N|all | pause | resume | quiet | wake',
  '  spm skin add DIR | skin list | skin use NAME',
  '  spm ingest SOURCE              从 stdin 接收 JSON 通知（限本机调用）',
  '',
  'SCOPE 为 personal 或某个工作区 ID。--run 需要显式指定 --space。',
  '启用语义路由后，suggest 和 ask 仅在规则不确定时调用本机 Agent，可能产生费用。--rules-only 仅用本地规则。',
  '数据目录由 SUPER_POKEMON_HOME 或 --home 指定，默认 ~/.super-pokemon。',
].join('\n')

const opts = {
  string: ['home','space','agent','vault','ssh','docker','mode','policy','label','summary','keywords'],
  boolean: ['show','headless','personal','no-personal','run','save','help','rules-only'],
}
function parse(argv) {
  const options = { ref: { type: 'string', multiple: true } }
  for(const [type,names] of Object.entries(opts)) for(const name of names) options[name]={type}
  return parseArgs({ args:argv, options, allowPositionals:true, strict:true })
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
  if (operation==='list' || !operation) return store.spaces()
  check(['add','edit'].includes(operation),'space add|list|edit')
  check(!args.ssh || !args.docker,'只能选择一种位置')
  check(!args.personal || !args['no-personal'],'个人上下文选项冲突')
  const edit=operation==='edit'
  const old=edit?store.requireSpace(id):null
  const kind=args.ssh?'ssh':args.docker?'docker':old?.kind||'local'
  check(path||old,'请提供工作区路径')
  const result=saveSpace(store,{
    id,kind,root:path?(kind==='local'?resolve(path):path):old.root,target:args.ssh||args.docker,
    mode:args.mode,agent:args.agent,label:args.label,policy:args.policy,refs:args.ref,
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
async function routeCommand(store, action, prompt, args) {
  const input = {space:args.space,agent:args.agent,prompt,cwd:process.cwd()}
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
    return args.run ? approve(store,job.id) : job
  })
}
async function command(store,action,rest,args) {
  const [a,b,...tail]=rest
  const id=Number(a)
  switch(action) {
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
      return '已请求停止值守，进行中的任务会中断。'
    }
    case 'service':return service(store,a||'status',args.headless)
    case 'space':return spaceCommand(store,rest,args)
    case 'routing':return routingCommand(store,a,args)
    case 'suggest':case 'ask':return routeCommand(store,action,rest.join(' '),args)
    case 'plan':return requestPlan(store,{planner:args.agent||'codex',goal:rest.join(' '),spaces:args.space?.split(',')})
    case 'plans':return store.many('SELECT id,goal,planner,status,error,updated FROM plans ORDER BY id DESC LIMIT 50')
    case 'plan-show':return perform(store,'plan',{id})
    case 'plan-cancel':return cancelPlan(store,id)
    case 'preview':return contextFor(store,store.requireSpace(a),rest.slice(1).join(' ')).payload
    case 'approve':return approve(store,id,{space:args.space,agent:args.agent})
    case 'cancel':return cancel(store,id)
    case 'retry':return retry(store,id,rest.slice(1).join(' '))
    case 'feedback':return feedback(store,id,b)
    case 'jobs':return store.many('SELECT id,prompt,origin,space,agent,status,feedback,updated FROM jobs ORDER BY id DESC LIMIT 100')
    // Keep the original local CLI field. The workbench never needs raw adapter arguments.
    case 'job':return store.read(()=>({...perform(store,'job',{id}),plan:store.job(id).plan}))
    case 'events':return store.many('SELECT * FROM events ORDER BY id DESC LIMIT 100')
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
      check(a && !['system','dsh','agent','manual','planner'].includes(a),'请输入独立事件来源')
      const input=readFileSync(0,'utf8')
      check(input.length<=1000000,'事件过大')
      const event=JSON.parse(input)
      if(a==='feishu') {
        const parsed=feishuMessage(event,store.config.feishu)
        return parsed?receive(store,a,parsed):null
      }
      return receive(store,a,{key:event.key||randomUUID(),title:event.title,body:event.body,
        task:event.task?{prompt:event.task.prompt,space:event.task.space,agent:event.task.agent}:undefined})
    }
    default:throw new Error('未知命令，请执行 spm --help')
  }
}
async function main() {
  process.env.PATH = searchPath()
  const {values:args,positionals:[action,...rest]}=parse(process.argv.slice(2))
  if(!action||args.help||action==='help') return print(usage)
  if(action==='inspect') return print(inspectLocal(resolve(rest[0]||'.')))
  const demo=action==='demo'
  const home=demo?mkdtempSync(join(tmpdir(),'super-pokemon-demo-')):args.home?resolve(args.home):defaultHome()
  // A broken configuration is itself a reason to inspect the queue. Only the
  // read-only monitor may open without valid dispatch configuration.
  const store=new Store(home,action==='monitor'?defaults():undefined)
  try {
    if(action==='monitor') {
      try { store.config=configAt(store.home) }
      catch { store.config.parallel=null }
    }
    if(demo) seedDemo(store)
    if(demo||action==='start'||action==='open') {
      if(!args.headless && process.platform!=='darwin') check(!demo,'桌宠演示需要 macOS')
      const daemon=startDaemon(store,{show:demo||action==='open'||args.show,headless:!!args.headless||process.platform!=='darwin'})
      if (!daemon) return print('已有值守进程')
      print(demo?'超级精灵演示已启动，退出后自动删除临时数据。':'超级精灵正在值守，数据目录 '+home)
      process.exitCode=await daemon.done
    } else print(await command(store,action,rest,args))
  } finally {
    store.close()
    if(demo) rmSync(home,{recursive:true,force:true})
  }
}
main().catch(error=>{console.error('超级精灵 · '+line(redact(error.message),500));process.exitCode=1})
