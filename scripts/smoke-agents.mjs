// Spins up a loopback-only, fixed-response model fixture. Never use HOME or credentials
// from the parent. On macOS deny all client network access except our one fixture port.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { zstdDecompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { defaults, which } from '../src/common.mjs'
import { advisorySpec, launchSpec, runProcess } from '../src/execution.mjs'
import { plannerSpec,parseSteps } from '../src/plans.mjs'
import { routingPrompt,parseRoute } from '../src/semantic.mjs'
import { bubblePrompt,parseBubbleLines,previewBubbles } from '../src/bubbles.mjs'
import { setupNode, startListener } from '../test/runner-fixture.mjs'
import { git } from '../test/environment-fixture.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { perform } from '../src/app.mjs'
import { changeSession } from '../src/sessions.mjs'
import { runnerSessionSmoke, parallelSessionSmoke } from './session-runner-smoke.mjs'
import { agentSessions } from './agent-sessions.mjs'
import { until } from '../test/fixture.mjs'

assert.equal(process.platform,'darwin','本机命令测试使用 macOS 的进程隔离')
const temp=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-model-')))
const bubbles=process.argv.includes('--bubbles')
const workbench=process.argv.includes('--workbench')
const sourceCopy=process.argv.includes('--source-copy')
const mission=process.argv.includes('--mission')
const repairing=mission && process.argv.includes('--mission-rework')
const comparing=mission && process.argv.includes('--mission-compare')
const parallel=process.argv.includes('--parallel-worktrees')
const isolated=process.argv.includes('--worktree') || sourceCopy
const inspectFixture=isolated && !!process.env.SUPER_POKEMON_TEST_TRACE
const input=workbench?'请给登录模块新增一份异常处理说明。':bubbles?bubblePrompt('warm').split('\n')[0]:'SuperPokemon回环测试 '+randomUUID()
const sessions=process.argv.includes('--sessions')
const control=process.argv.slice(2).find(a=>['--steer','--follow_up','--interrupt','--missing'].includes(a))?.slice(2)
const modified=new Set()
const addition='运行中补充-'+randomUUID()
const question=sessions && process.argv.includes('--question')
const deny=process.argv.includes('--deny')
const runnerPermission=sessions && process.argv.includes('--runner-permission')
const permission=process.argv.includes('--permission') || deny || runnerPermission
let operationRoot=temp,missionDraft
let inspected=false
const continued=new Set()
const mcp=process.argv.includes('--mcp')
const writing=workbench || process.argv.includes('--write')
const toolProbe=question || permission || process.argv.includes('--tools') || mcp || writing
const planning=process.argv.includes('--plan')
const routing=process.argv.includes('--route')
const catalog=[{id:'sample',label:'示例工作区',summary:'用于回环验证',keywords:'示例'}]
if (planning) catalog[0].agent='pi'
const token='SUPER_POKEMON_OK_'+randomUUID().slice(0,8)
const lines=Object.fromEntries(previewBubbles({tone:'warm'}).map(({key,text})=>[key,text.split('\n')[1]]))
const answer=isolated && !sessions?'本次单次执行需要交互审批，文件未写入。':workbench?'已新增 `codex-write.md`，请检查登录回调超时的处理。':bubbles?JSON.stringify(lines):routing?JSON.stringify({space:'sample',confidence:0.91,reason:token}):
  planning?JSON.stringify({steps:[{space:'sample',prompt:token,why:'示例',acceptance:'提供结果'}]}):token
const message={id:'msg_super-pokemon',role:'assistant',type:'message',model:'deepseek-v4-pro',content:[],stop_reason:null,
  stop_sequence:null,usage:{input_tokens:11,output_tokens:1,cache_creation_input_tokens:0,cache_read_input_tokens:0}}
const seen=new Set()
const calls=new Set(), returned=new Set()
let nestedSandboxDenied=false,approvalBlocked=false
const example='sample-read.md', sentinel='fixture-content-'+randomUUID()
const writeFile=agent=>parallel || comparing?'login.md':agent+'-write.md'
const contentFor=agent=>parallel || comparing?agent+' '+sentinel:sentinel

function fixtureCall(agent,tools,fix=false) {
  if (comparing && agent==='claude') operationRoot=operationRoot()
  if (mission && !comparing && agent==='claude') {
    assert.ok(tools.some(t=>t.name==='Read'))
    return {name:'Read',arguments:JSON.stringify({file_path:join(operationRoot,'codex-write.md')})}
  }
  if ((sessions || isolated) && writing && agent==='codex') {
    if (inspectFixture) console.log('工作树测试工具',tools.map(t=>t.name || t.type))
    // This CLI's loopback provider offers exec_command. Its patch handler
    // recognizes the patch form and emits a real fileChange approval.
    const input=fix?
      '*** Begin Patch\n*** Update File: '+writeFile(agent)+'\n@@\n-invalid-marker\n+'+contentFor(agent)+'\n*** End Patch\n':
      '*** Begin Patch\n*** Add File: '+writeFile(agent)+'\n+'+(repairing?'invalid-marker':contentFor(agent))+'\n*** End Patch\n'
    if (tools.some(t=>t.name==='exec_command')) return {name:'exec_command',
      arguments:JSON.stringify({cmd:"apply_patch <<'PATCH'\n"+input+"PATCH",login:false})}
    return
  }
  if (question && agent==='codex') {
    if (tools.some(t=>t.name==='message_user' && t.tools?.some(c=>c.name==='request_user_input')))
      return {namespace:'message_user',name:'request_user_input',arguments:JSON.stringify({questions:[{
        id:'login',header:'登录方式',question:'先测试哪种登录方式？',options:[
          {label:'邮箱',description:'测试邮箱登录'},{label:'GitHub',description:'测试 OAuth 回调'}]}]})}
    return
  }
  if (question && agent==='claude' && tools.some(tool=>tool.name==='AskUserQuestion')) {
    return {name:'AskUserQuestion',arguments:JSON.stringify({questions:[{header:'登录方式',question:'先测试哪种登录方式？',
      options:[{label:'邮箱',description:'测试邮箱登录'},{label:'GitHub',description:'测试 OAuth 回调'}],multiSelect:false}]})}
  }
  if (permission && agent==='codex') return {name:'exec_command',
    arguments:JSON.stringify({cmd:'pwd',login:false,sandbox_permissions:'require_escalated',justification:'Fixture inspection'})}
  if (mcp) {
    const namespace='mcp__spm_read', name='read_sample'
    if (tools.some(t=>t.name===namespace && t.tools?.some(f=>f.name===name))) return {namespace,name,arguments:'{}'}
    return
  }
  const name=(writing || permission) ? {claude:'Write',pi:'write',dsh:'write'}[agent] :
    {codex:'exec_command',claude:'Read',pi:'read',dsh:'read'}[agent]
  if (!name || !tools.some(t=>(t.function || t).name===name)) return
  const path=(writing || permission)?writeFile(agent):example
  const args=agent==='codex'?{cmd:'cat '+path,login:false}:agent==='pi'?{path}:{file_path:join(operationRoot,path)}
  if (writing || permission) args.content=contentFor(agent)
  if (agent==='dsh' && deny) Object.assign(args,{sandbox_permissions:'danger-full-access',
    justification:'Fixture tests refusing an expanded scope'})
  return {name,arguments:JSON.stringify(args)}
}

const server=createServer(async (req,res)=>{
  const chunks=[]
  for await (const chunk of req) chunks.push(chunk)
  if(process.env.SUPER_POKEMON_TEST_TRACE) console.log(req.method,req.url.split('?')[0],req.headers['content-encoding'])
  const buffer=Buffer.concat(chunks)
  const body=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(buffer):buffer).toString()
  const agent=req.url.split('/')[1]
  if (body.includes(addition)) modified.add(agent)
  if (body.includes(input) && !seen.has(agent)) {
    seen.add(agent)
    if (control && control!=='missing') await new Promise(resolve=>setTimeout(resolve,800))
  }
  if(body.includes(input) && body.includes('回环后续问题') && body.includes(JSON.stringify(answer).slice(1,-1))) continued.add(agent)
  if(toolProbe && (!writing || mission) && body.includes(sentinel)) returned.add(agent)
  if(toolProbe && !mcp && agent==='codex' && calls.has(agent)) {
    // macOS can refuse Codex's nested sandbox inside this network sandbox.
    // Keep both protections. A verified failure is a useful tool-result case.
    const result=JSON.parse(body).input?.find?.(item=>item.type==='function_call_output' && item.call_id==='call_fixture')
    if (isolated && !sessions && result) approvalBlocked ||= result.output.includes('approval request failed')
    if (inspectFixture && result) console.log('工具回执',result.output.replaceAll(temp,'<tmp>').slice(0,400))
    if (question && result && process.env.SUPER_POKEMON_TEST_TRACE) console.log('fixture question reply',result.output.slice(0,160))
    if (permission && result && !writing) {
      inspected ||= result.output.includes(operationRoot) && /(?:code|status)[: ]+0\b/i.test(result.output)
      if (process.env.SUPER_POKEMON_TEST_TRACE) console.log('fixture pwd',result.output.replaceAll(temp,'<tmp>').slice(0,200))
    }
    nestedSandboxDenied ||= /exit(?:ed)? (?:with )?code:? 71/i.test(result?.output) && /sandbox/i.test(result?.output)
  }
  let tool
  const fix=repairing && agent==='codex' && body.includes('上次需要修正')
  const toolKey=fix?'repair':agent
  if(toolProbe && body.includes(input) && !calls.has(toolKey) && !req.url.includes('count_tokens')) {
    tool=fixtureCall(agent,JSON.parse(body).tools || [],fix)
    if(tool) calls.add(toolKey)
  }
  const stream=(type,data={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
  res.setHeader('Content-Type','text/event-stream')
  if(req.url.includes('/messages/count_tokens')) {
    res.setHeader('Content-Type','application/json')
    return res.end('{"input_tokens":11}')
  }
  if(req.url.includes('/messages')) {
    let model='fixture'
    try { model=JSON.parse(body).model } catch { /* only the echo matters */ }
    stream('message_start',{message:{...message,model}})
    const content_block=tool?{type:'tool_use',id:'toolu_fixture',name:tool.name,input:{}}:{type:'text',text:''}
    const text=mission && !comparing?JSON.stringify({summary:'回环审查，读到约定文件',verdict:'pass',findings:[],unresolvedQuestions:[]}):answer
    const delta=tool?{type:'input_json_delta',partial_json:tool.arguments}:{type:'text_delta',text}
    stream('content_block_start',{index:0,content_block})
    stream('content_block_delta',{index:0,delta})
    stream('content_block_stop',{index:0})
    stream('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:6}})
    stream('message_stop')
  } else if(req.url.endsWith('/responses')) {
    const response={id:'resp_super-pokemon',object:'response',status:'in_progress',output:[],model:'gpt-5'}
    const planningMission=missionDraft && body.includes('为超级精灵生成一份供人审核的协作计划')
    if (planningMission) {
      assert.ok(body.includes('verifications') && body.includes('新增说明并核实内容'))
      assert.ok(!body.includes(sentinel))
    }
    const text=planningMission?JSON.stringify(missionDraft):
      workbench && continued.has(agent)?'沿用第一轮的说明，建议分别测试回调超时和凭据无效。':answer
    const item=tool?{id:fix?'fc_repair':'fc_fixture',type:'function_call',call_id:fix?'call_repair':'call_fixture',status:'completed',...tool}:
      {id:'msg_super-pokemon',type:'message',role:'assistant',content:[{type:'output_text',text,annotations:[]}],status:'completed'}
    stream('response.created',{response})
    stream('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',...(tool?{arguments:''}:{content:[]})}})
    if(tool) stream('response.function_call_arguments.delta',{output_index:0,item_id:item.id,delta:tool.arguments})
    else stream('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:text})
    stream('response.output_item.done',{item,output_index:0})
    stream('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:11,output_tokens:6,total_tokens:17}}})
  } else if(req.url.endsWith('/chat/completions')) {
    const chunk={id:'chatcmpl_super-pokemon',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'super-pokemon-test'}
    const content=tool?{tool_calls:[{index:0,id:'call_fixture',type:'function',function:tool}]}:{content:answer}
    for(const choice of [{delta:{role:'assistant',...content},finish_reason:null},{delta:{},finish_reason:tool?'tool_calls':'stop'}])
      res.write('data: '+JSON.stringify({...chunk,choices:[{index:0,...choice}]})+'\n\n')
    res.write('data: [DONE]\n\n')
  } else {
    res.statusCode=404
    res.setHeader('Content-Type','application/json')
    return res.end('{"error":"unsupported fixture path"}')
  }
  res.end()
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const port=server.address().port
const url='http://127.0.0.1:'+port
const policy='(version 1) (allow default) (deny network-outbound (remote ip "*:*")) (allow network-outbound (remote ip "localhost:'+port+'"))'+
  '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))'+
  '(deny file-read* file-write* (regex #"^/Users/[^/]+/(Library/(Keychains|Application Support)|[.](claude|dsh|codex|pi|zcode|qoder|ssh|aws|config))(/|$)"))'
const write=(path,obj)=>writeFileSync(path,typeof obj==='string'?obj:JSON.stringify(obj),{mode:0o600})
const agents=process.argv.slice(2).filter(a=>!['--plan','--route','--bubbles','--tools','--mcp','--write','--sessions','--permission','--runner-permission','--question','--workbench','--worktree','--source-copy','--parallel-worktrees','--mission','--mission-docker','--mission-rework','--mission-compare','--deny','--'+control].includes(a))
if (sourceCopy) assert.ok(sessions && writing && !permission && !workbench,'源码副本测试需要两轮工作区内写入')
const selected=sourceCopy?['pi','dsh']:workbench?['codex']:question?['claude','codex']:control==='steer'?['codex','pi']:control==='follow_up'?['pi']:deny?['codex','claude','dsh']:permission?['codex','claude']:sessions?['codex','claude','pi','dsh']:mcp?['codex']:writing?['claude','pi','dsh']:toolProbe?['codex','claude','pi','dsh']:['codex','claude','pi','dsh','zcode']

// Exercise the actual version/help probes, fixed argv and detached agent
// under the same loopback-only sandbox as the direct path. No SSH config.
async function throughRunner(agent,env) {
  const f=setupNode()
  let listener
  try {
    const prefix=['/usr/bin/sandbox-exec','-p',policy]
    const probe=bin=>execFileSync(prefix[0],[...prefix.slice(1),which(bin),'--version'],
      {cwd:f.base,env,encoding:'utf8',timeout:8000,stdio:['ignore','pipe','pipe']})
      .match(/\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?/)[0]
    const version=probe(agent)
    Object.assign(f.rule,{agent,version,...(sessions?{sessions:true}:{})})
    Object.assign(f.space,{agent,agentVersion:version})
    if (runnerPermission || sourceCopy) {
      f.rule.mode=f.space.mode='work'
      operationRoot=f.space.root
    }
    let prepare,checkAfter
    if (isolated) {
      assert.ok((runnerPermission || sourceCopy) && writing)
      const mode=sourceCopy?'copy':'worktree'
      const peer=privateSSH(f.base)
      f.space.ssh=peer.target
      f.spawnChild=peer.spawnChild
      f.policy.environments={root:join(f.base,'copies'),max:1,days:7}
      Object.assign(f.rule,{copies:[mode],direct:false,transfer:true,cleanup:true})
      if (parallel) {
        const claude=probe('claude')
        f.space.environmentAgents={claude}
        f.policy.targets.push({...f.rule,agent:'claude',version:claude})
        f.policy.environments.max=2
      }
      const root=f.space.root
      const name=writeFile(agent)
      writeFileSync(join(root,'README.md'),'committed')
      git(root,'init','--quiet','-b','main')
      git(root,'add','.')
      git(root,'commit','-qm','test base')
      writeFileSync(join(root,'README.md'),'draft')
      writeFileSync(join(root,name),'not tracked')
      prepare=async (store,owner=agent)=>{
        const data={agent:owner,space:f.space.id,mode}
        const {stamp}=await perform(store,'environmentPreview',data)
        const e=await perform(store,'environmentCreate',{...data,stamp})
        const work=e.resources.work
        if (!parallel || owner==='claude') operationRoot=work
        assert.equal(readFileSync(join(work,'README.md'),'utf8'),'committed')
        assert.equal(existsSync(join(work,'.git')),!sourceCopy)
        assert.ok(!existsSync(join(work,name)))
        return e.id
      }
      checkAfter=async({store,id,environment,owner=agent,remaining=1})=>{
        const api=(action,data={})=>perform(store,action,data)
        const work=(await api('environmentDetail',{id:environment})).resources.work
        const rows=await until(()=>{
          const results=api('artifacts',{environment})
          return results.length===2 && results
        },18000)
        assert.ok(rows.every(a=>a.remote && a.environment===environment && a.session===id && a.agent===owner && a.summary.complete))
        assert.ok(calls.has(owner),'实际 CLI 未发起写入工具调用')
        assert.equal(rows[0].summary.previous,rows[1].id)
        assert.equal(rows[0].summary.views.turn.files,0)
        const data={id:rows[0].id,transfer:true}
        assert.equal(existsSync(join(store.home,'artifacts',environment)),false)
        assert.ok((await api('artifactDiff',data)).text.includes(contentFor(owner)))
        assert.ok(readFileSync((await api('artifactExport',data)).path,'utf8').includes(contentFor(owner)))
        assert.equal(readFileSync(join(root,'README.md'),'utf8'),'draft')
        assert.equal(readFileSync(join(root,name),'utf8'),'not tracked')
        assert.equal(readFileSync(join(work,name),'utf8').trim(),contentFor(owner))
        for (const a of rows) await api('artifactAccept',{id:a.id})
        changeSession(store,{id,action:'archive'})
        const preview=await api('environmentCleanup',{id:environment,dryRun:true})
        await api('environmentCleanup',{id:environment,confirm:preview.stamp})
        assert.equal(git(root,'worktree','list').split('\n').length,remaining)
        assert.ok(!existsSync(work))
        console.log('✓ 私有 OpenSSH + Runner v3 + '+owner+' · '+(sourceCopy?'独立源码副本':'独立工作树')+'两轮交互、原地归档、授权导出与核实回收')
      }
    }
    f.write()
    const nodeEnv={...env}
    delete nodeEnv.SUPER_POKEMON_WORKER
    listener=await startListener(f,nodeEnv,prefix)
    seen.delete(agent)
    if (sessions) {
      continued.delete(agent)
      if (parallel) {
        await parallelSessionSmoke(f,{prepare,checkAfter,input,answer,contentFor,name:writeFile(agent)})
        for (const owner of ['codex','claude']) assert.ok(seen.has(owner) && continued.has(owner))
        return
      }
      await runnerSessionSmoke(f,f.space,f.spawnChild,{permission:runnerPermission,prepare,checkAfter,input,answer,follow:'回环后续问题',final:answer})
      assert.ok(seen.has(agent) && continued.has(agent),'Runner 第二轮未复用原生历史')
      if (runnerPermission) {
        assert.ok(calls.has(agent))
        if (agent==='codex' && !writing) assert.ok(inspected,'Runner 未执行批准的 pwd')
        if (!isolated && (agent==='claude' || writing)) assert.equal(readFileSync(join(operationRoot,writeFile(agent)),'utf8').trim(),sentinel)
        console.log('✓ '+agent+' '+version+' · Runner 原生审批回传、实际操作与第二轮上下文')
      } else console.log('✓ '+agent+' '+version+' · Runner 双向协议与两轮原生历史，监督进程已正常退出')
      return
    }
    const {frame:{runId,fingerprint,ticket}}=await f.rpc(f.space,f.start(input,randomUUID(),undefined,25),
      {permit:()=>input,timeoutMs:20000})
    const page=await until(async()=>{
      const {frame}=await f.rpc(f.space,{op:'query',runId,fingerprint,ticket,after:0})
      return frame.proof && frame
    },30000)
    assert.ok(seen.has(agent),'Runner 未调用回环服务')
    assert.equal(page.proof.kind,'process_group')
    assert.equal(page.proof.outcome,'succeeded')
    assert.equal(page.answer,answer)
    assert.equal(page.first,1)
    assert.equal(page.events.at(-1)?.event.type,'agent_completed')
    assert.doesNotMatch(JSON.stringify(page.events),/fixture-secret|SUPER_POKEMON_OK|super-pokemon-model-/)
    console.log('✓ '+agent+' '+version+' · Runner 的版本、帮助、进程组、事件及回环回复验证成功')
  } finally { operationRoot=temp; await listener?.close(); f.close() }
}

try {
  if (mission) {
    assert.ok(isolated && sessions && writing && !parallel && which('codex') && which('claude'))
    assert.deepEqual(agents,['codex','claude'])
  }
  if (parallel) {
    assert.ok(isolated && runnerPermission && writing && !sourceCopy && !workbench && which('codex') && which('claude'),
      '并行工作树验证需要已安装的 Codex 与 Claude Code')
    assert.deepEqual(agents,['codex','claude'])
  }
  if (toolProbe && !writing) writeFileSync(join(temp,example),sentinel,{mode:0o600})
  if (mcp) copyFileSync(new URL('../test/mcp-fixture.mjs',import.meta.url),join(temp,'read-tool.mjs'))
  // The paired test uses one listener, one controller and two native profiles.
  for(const agent of parallel || mission?[agents[0]]:agents.length?agents:selected) {
    if (toolProbe) assert.ok(selected.includes(agent),'当前工具夹具未适配 '+agent)
    const spec=bubbles?advisorySpec(defaults(),agent,temp,bubblePrompt('warm')):
      routing?advisorySpec(defaults(),agent,temp,routingPrompt(input,catalog)):
      planning?plannerSpec(defaults(),{planner:agent,goal:input,catalog},temp):
      launchSpec(defaults(),{kind:'local',root:temp,mode:writing?'work':'plan'},agent,input)
    const claudeHistory=agent==='claude' && process.env.SPM_TEST_CLAUDE_HISTORY==='1'
    if (claudeHistory) assert.ok(which(spec.bin),'需要已安装的 Claude Code')
    if(!which(spec.bin)) { console.log('跳过未安装的 '+agent);continue }
    const home=join(temp,agent), config=join(home,'config')
    mkdirSync(config,{recursive:true})
    const env={...spec.env,PATH:process.env.PATH,HOME:home,CFFIXED_USER_HOME:home,TMPDIR:temp,SHELL:'/bin/sh',USER:'super-pokemon-fixture',LANG:'en_US.UTF-8',
      TERM:'dumb',NO_COLOR:'1',CI:'1',DO_NOT_TRACK:'1',XDG_CONFIG_HOME:config,XDG_CACHE_HOME:join(home,'cache'),
      NO_PROXY:'localhost,127.0.0.1',no_proxy:'localhost,127.0.0.1',
      // Keep background Git refreshes offline even before the OS network
      // sandbox rejects a connection. Do not relax the process-group check.
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',
      CODEX_TEST_KEY:'fixture-secret',PI_TEST_KEY:'fixture-secret',
      DSH_HOME:config,DSH_TELEMETRY_MODE:'DISABLED',DEEPSEEK_BASE_URL:url+'/dsh',DEEPSEEK_API_KEY:'fixture-secret',
      CODEX_HOME:config,PI_CODING_AGENT_DIR:config,PI_OFFLINE:'1',
      CLAUDE_CONFIG_DIR:config,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',
      ANTHROPIC_API_KEY:'fixture-secret',ANTHROPIC_BASE_URL:url+'/claude',DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1'}
    if (parallel || mission) {
      env.CLAUDE_CONFIG_DIR=join(temp,'claude-config')
      mkdirSync(env.CLAUDE_CONFIG_DIR,{mode:0o700})
    }
    if(agent==='codex') write(join(config,'config.toml'),[
      'model = "gpt-5"','model_provider = "super-pokemon_test"','check_for_update_on_startup = false',
      // Exercise this experimental mode in an isolated profile only. The
      // workbench never enables this flag or changes the user's configuration.
      ...(question?['[features]','default_mode_request_user_input = true']:[]),
      '[model_providers.super-pokemon_test]','name = "SuperPokemon Fixture"','base_url = "'+url+'/codex/v1"',
      'wire_api = "responses"','env_key = "CODEX_TEST_KEY"','supports_websockets = false','request_max_retries = 0','stream_max_retries = 0',
      ...(mcp?['[mcp_servers.spm_read]','command = '+JSON.stringify(process.execPath),
        'args = '+JSON.stringify([join(temp,'read-tool.mjs')])]:[]),
    ].join('\n'))
    if(agent==='pi') {
      write(join(config,'settings.json'),{defaultProvider:'super-pokemon',defaultModel:'super-pokemon-test'})
      write(join(config,'models.json'),{providers:{'super-pokemon':{baseUrl:url+'/pi/v1',api:'openai-completions',apiKey:'PI_TEST_KEY',models:[{id:'super-pokemon-test'}]}}})
    }
    if(agent==='zcode') {
      Object.assign(env,{USERPROFILE:home,ZCODE_DATA_BASE_DIR:config,ZCODE_STORAGE_DIR:join(home,'data'),
        ZCODE_PERSONAL_PROVIDER_CONFIG_FILE:join(config,'provider_config.json')})
      write(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE,{schemaVersion:1,config:{
        providerConfigRules:{providerRules:[{providerId:'super-pokemon',providerName:'SuperPokemon',config:{
          group:'standard-personal',access:{type:'api-key',apiKey:'fixture-secret'},
          api:{type:'openai-chat-completions',baseUrl:url+'/zcode/v1'},personalModelIds:['super-pokemon-test']}}]},
        modelConfigRules:{providerModelRules:[],manualProviderModelRules:[]},
        defaultModelSelection:{providerId:'super-pokemon',modelId:'super-pokemon-test'}}})
    }
    if(process.env.SUPER_POKEMON_TEST_TRACE) env.RUST_LOG='info,codex_api=debug,codex_core::client=debug'
    const events=[]
    let diag=''
    try {
      if (mission) {
        const {runMissionFixture}=await import('./mission-agents.mjs')
        const mixed=process.argv.includes('--mission-docker')
        assert.ok([mixed,comparing,repairing].filter(Boolean).length<=1)
        await runMissionFixture({temp,env,policy,input,sentinel,mixed,comparing,repairing,contentFor,propose:plan=>{missionDraft=plan},reviewRoot:root=>{operationRoot=root}})
        if (repairing) {
          assert.ok(calls.has('repair'))
          console.log('✓ 真实 node --test 断言失败，Codex 同一原生会话按计划返工并重新请求工具审批')
        }
        if (comparing) {
          assert.ok(calls.has('codex') && calls.has('claude'))
          console.log('✓ 真实 Codex 与 Claude 原生协议并行实现 → 两次独立 node --test → 对比、决策、验收、保留及回收，回环模型')
          continue
        }
        assert.ok(calls.has('codex') && calls.has('claude') && returned.has('claude'),'回环服务须看到 Claude 实际读取的文件标记')
        console.log('✓ Codex 生成三步建议 → 人工审核与 App Server 原生写入审批 → '+(mixed?'私有 OpenSSH + Runner + 离线 Docker SHA-256 测试':'真实 node --test')+' → Claude Code 原生只读检查 → 用户验收，两个模型均为本地回环夹具')
        continue
      }
      if (isolated && workbench) {
        const {sessionWorkbench}=await import('./session-workbench.mjs')
        await sessionWorkbench({temp,env,policy,answer,sentinel,isolated,once:!sessions,input})
        assert.ok(calls.has(agent) && (sessions?continued.has(agent):approvalBlocked),'工作树文件工具与实际权限回执')
        console.log(sessions?'✓ 实际 Codex App Server · Worktree 两轮会话、审批后写入、成果校验、导出与回收':
          '✓ 实际 Codex exec · 单次任务无法响应交互审批，核实未发生写入、空成果验收与回收')
        continue
      }
      if (sessions) {
        if (workbench) {
          const {sessionWorkbench}=await import('./session-workbench.mjs')
          await sessionWorkbench({temp,env,policy,answer,sentinel})
          assert.ok(calls.has(agent) && continued.has(agent),'工作台第二次模型请求未带原生上下文')
          console.log('✓ 工作台 → 本机 daemon → Codex App Server 真实文件审批、实际写入、活动与上下文复用')
          continue
        }
        if (runnerPermission || sourceCopy) {
          await throughRunner(agent,env)
          continue
        }
        let root=temp
        if (permission && agent==='dsh') {
          // Outside this fixture workspace, still inside the private test dir.
          root=join(temp,'project')
          mkdirSync(root)
          env.TMPDIR=join(home,'tmp')
          mkdirSync(env.TMPDIR)
        }
        await agentSessions({agent,env,policy,root,input,answer,seen,continued,permission,question,deny,planning,control,modified,addition,writing})
        if (writing && !deny) {
          assert.ok(calls.has(agent),'未调用文件工具')
          assert.equal(readFileSync(join(root,writeFile(agent)),'utf8').trim(),sentinel)
          console.log('✓ '+agent+' · 工作区内的实际文件内容与回环输入一致')
        }
        if (permission) {
          assert.ok(calls.has(agent),'回环服务未触发审批工具')
          if (agent==='codex' && !writing) assert.equal(inspected,!deny,'请核实 pwd 的实际执行结果')
          else if (deny) assert.equal(existsSync(join(temp,writeFile(agent))),false,'发生未授权写入')
          else if (agent==='claude')
            assert.equal(readFileSync(join(temp,writeFile(agent)),'utf8').trim(),sentinel,'Claude 未实际写入批准的临时文件')
        }
        if (!toolProbe && !control && !planning) await throughRunner(agent,env)
        continue
      }
      // This one isolated fixture needs a persisted transcript. Normal tasks
      // and the discovery reader never change Claude's persistence settings.
      if (claudeHistory) spec.args=spec.args.filter(arg=>arg!=='--no-session-persistence')
      const result=await runProcess(spec,{agent,timeoutMs:20000,signal:new AbortController().signal,
        onEvent:e=>events.push(e),
        spawnChild(bin,args,options) {
          const proc=spawn('/usr/bin/sandbox-exec',['-p',policy,bin,...args],{...options,env})
          proc.stderr.on('data',buf=>{ diag=(diag+buf).slice(process.env.SUPER_POKEMON_TEST_TRACE?-4500:-1200) })
          return proc
        }})
      assert.ok(seen.has(agent),'测试服务没有收到原始任务')
      assert.ok(result.includes(answer),'缺少测试回复')
      if (claudeHistory) {
        const {localHeaders}=await import('../src/discovery-local-headers.mjs')
        const rows=[]
        const report=localHeaders('claude',join(config,'projects'),false,row=>rows.push(row))
        assert.deepEqual(report,{skipped:0,truncated:false})
        assert.deepEqual(rows.map(row=>row.cwd),[temp])
        assert.deepEqual(Object.keys(rows[0]).sort(),['at','cwd','key'])
        assert.match(rows[0].key,/^[0-9a-f]{64}$/)
        console.log('✓ Claude Code 真实 CLI 临时会话可直接找回项目，无需 SDK')
      }
      if (agent==='zcode' && process.env.SPM_TEST_ZCODE_INDEX==='1') {
        const {indexRows}=await import('../src/discovery-index.mjs')
        const {rows}=indexRows('zcode',join(home,'.zcode','cli','db','db.sqlite'))
        assert.ok(rows.some(row=>row.cwd===temp && !row.remote),'未从 ZCode 的临时索引找回测试项目')
        console.log('✓ ZCode 真实 CLI 新建的临时索引可只读找回工作目录')
      }
      if (spec.protocol!=='text') {
        assert.equal(result,answer,'最终答案没有混入活动或协议数据')
        assert.equal(events.at(-1)?.type,'agent_completed')
        assert.ok(events.some(e=>e.type==='session_started'))
        assert.ok(events.some(e=>e.type==='turn_started'))
        assert.ok(events.some(e=>e.type==='message_completed'))
        assert.ok(events.some(e=>e.type==='usage_updated'))
        assert.doesNotMatch(JSON.stringify(events),/fixture-secret|SUPER_POKEMON_OK|super-pokemon-model-/)
      } else assert.equal(events.length,0)
      if (toolProbe) {
        assert.ok(calls.has(agent),'测试服务没有找到指定工具')
        const denied=agent==='codex' && nestedSandboxDenied
        if(writing) assert.equal(readFileSync(join(temp,writeFile(agent)),'utf8').trim(),sentinel)
        else assert.ok(denied || returned.has(agent),'测试服务未收到临时文件标记')
        const tools=events.filter(e=>e.type==='tool_started' || e.type==='tool_completed')
        assert.equal(tools.length,2)
        assert.equal(tools[0].toolCallId,tools[1].toolCallId)
        assert.equal(tools[1].status,denied?'failed':'completed')
        assert.equal(tools[1].metadata.action,mcp?'mcp':writing?'write':'read')
        assert.equal(tools[1].metadata.path,mcp?undefined:writing?writeFile(agent):example)
        const changes=events.filter(e=>e.type==='file_changed')
        assert.deepEqual(changes.map(e=>[e.toolCallId,e.metadata.path]),writing?[[tools[1].toolCallId,writeFile(agent)]]:[])
        assert.ok(!JSON.stringify(events).includes(sentinel))
        assert.doesNotMatch(JSON.stringify(events),/read_sample|spm_read|toolu_fixture|call_fixture/)
        if(denied) {
          console.log('✓ codex 真实 CLI · 外层隔离下嵌套沙箱返回 71，已正确关联命令失败。未验证命令成功读取。')
        } else console.log('✓ '+agent+' 真实 CLI · '+(mcp?'MCP 只读调用':writing?'写入临时文件与变更关联':'只读工具调用')+'及脱敏验证成功')
        continue
      }
      if (planning) assert.match(parseSteps(result,catalog)[0].prompt,new RegExp(token))
      if (routing) assert.equal(parseRoute(result,catalog).reason,token)
      if (bubbles) assert.deepEqual(parseBubbleLines(result),lines)
      console.log('✓ '+agent+' 真实 CLI · '+(bubbles?'智能气泡生成与回复校验成功':routing?'语义分类与结构化回复验证成功':planning?'规划参数和结构化任务验证成功':spec.protocol==='text'?'批处理回复成功':'结构化活动、用量与最终回答校验成功'))
      if (!claudeHistory && !planning && !routing && !bubbles && spec.protocol!=='text') await throughRunner(agent,env)
    } catch(error) {
      console.error('✗ '+agent+' · '+error.message+' · 任务到达 '+seen.has(agent)+'\n'+diag.replaceAll(temp,'<temp>'))
      process.exitCode=1
    }
  }
} finally {
  server.closeAllConnections()
  server.close()
  rmSync(temp,{recursive:true,force:true})
}
