// Spins up a loopback-only, fixed-response model fixture. Never use HOME or credentials
// from the parent. On macOS deny all client network access except our one fixture port.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
import { until } from '../test/fixture.mjs'

assert.equal(process.platform,'darwin','本机命令测试使用 macOS 的进程隔离')
const temp=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-model-')))
const bubbles=process.argv.includes('--bubbles')
const input=bubbles?bubblePrompt('warm').split('\n')[0]:'SuperPokemon回环测试 '+randomUUID()
const mcp=process.argv.includes('--mcp')
const writing=process.argv.includes('--write')
const toolProbe=process.argv.includes('--tools') || mcp || writing
const planning=process.argv.includes('--plan')
const routing=process.argv.includes('--route')
const catalog=[{id:'sample',label:'示例工作区',summary:'用于回环验证',keywords:'示例'}]
if (planning) catalog[0].agent='pi'
const token='SUPER_POKEMON_OK_'+randomUUID().slice(0,8)
const lines=Object.fromEntries(previewBubbles({tone:'warm'}).map(({key,text})=>[key,text.split('\n')[1]]))
const answer=bubbles?JSON.stringify(lines):routing?JSON.stringify({space:'sample',confidence:0.91,reason:token}):
  planning?JSON.stringify({steps:[{space:'sample',prompt:token,why:'示例',acceptance:'提供结果'}]}):token
const message={id:'msg_super-pokemon',role:'assistant',type:'message',model:'deepseek-v4-pro',content:[],stop_reason:null,
  stop_sequence:null,usage:{input_tokens:11,output_tokens:1,cache_creation_input_tokens:0,cache_read_input_tokens:0}}
const seen=new Set()
const calls=new Set(), returned=new Set()
let nestedSandboxDenied=false
const example='sample-read.md', sentinel='fixture-content-'+randomUUID()
const writeFile=agent=>agent+'-write.md'

function fixtureCall(agent,tools) {
  if (mcp) {
    const namespace='mcp__spm_read', name='read_sample'
    if (tools.some(t=>t.name===namespace && t.tools?.some(f=>f.name===name))) return {namespace,name,arguments:'{}'}
    return
  }
  const name=writing ? {claude:'Write',pi:'write',dsh:'write'}[agent] :
    {codex:'exec_command',claude:'Read',pi:'read',dsh:'read'}[agent]
  if (!name || !tools.some(t=>(t.function || t).name===name)) return
  const path=writing?writeFile(agent):example
  const args=agent==='codex'?{cmd:'cat '+path,login:false}:agent==='pi'?{path}:{file_path:join(temp,path)}
  if (writing) args.content=sentinel
  return {name,arguments:JSON.stringify(args)}
}

const server=createServer(async (req,res)=>{
  const chunks=[]
  for await (const chunk of req) chunks.push(chunk)
  if(process.env.SUPER_POKEMON_TEST_TRACE) console.log(req.method,req.url.split('?')[0],req.headers['content-encoding'])
  const buffer=Buffer.concat(chunks)
  const body=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(buffer):buffer).toString()
  const agent=req.url.split('/')[1]
  if(body.includes(input)) seen.add(agent)
  if(toolProbe && !writing && body.includes(sentinel)) returned.add(agent)
  if(toolProbe && !mcp && agent==='codex' && calls.has(agent)) {
    // macOS can refuse Codex's nested sandbox inside this network sandbox.
    // Keep both protections. A verified failure is a useful tool-result case.
    const result=JSON.parse(body).input?.find?.(item=>item.type==='function_call_output' && item.call_id==='call_fixture')
    nestedSandboxDenied ||= /exit(?:ed)? (?:with )?code:? 71/i.test(result?.output) && /sandbox/i.test(result?.output)
  }
  let tool
  if(toolProbe && body.includes(input) && !calls.has(agent) && !req.url.includes('count_tokens')) {
    tool=fixtureCall(agent,JSON.parse(body).tools || [])
    if(tool) calls.add(agent)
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
    const delta=tool?{type:'input_json_delta',partial_json:tool.arguments}:{type:'text_delta',text:answer}
    stream('content_block_start',{index:0,content_block})
    stream('content_block_delta',{index:0,delta})
    stream('content_block_stop',{index:0})
    stream('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:6}})
    stream('message_stop')
  } else if(req.url.endsWith('/responses')) {
    const response={id:'resp_super-pokemon',object:'response',status:'in_progress',output:[],model:'gpt-5'}
    const item=tool?{id:'fc_fixture',type:'function_call',call_id:'call_fixture',status:'completed',...tool}:
      {id:'msg_super-pokemon',type:'message',role:'assistant',content:[{type:'output_text',text:answer,annotations:[]}],status:'completed'}
    stream('response.created',{response})
    stream('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',...(tool?{arguments:''}:{content:[]})}})
    if(tool) stream('response.function_call_arguments.delta',{output_index:0,item_id:item.id,delta:tool.arguments})
    else stream('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:answer})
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
const policy='(version 1) (allow default) (deny network-outbound (remote ip "*:*")) (allow network-outbound (remote ip "localhost:'+port+'"))'
const write=(path,obj)=>writeFileSync(path,typeof obj==='string'?obj:JSON.stringify(obj),{mode:0o600})
const agents=process.argv.slice(2).filter(a=>!['--plan','--route','--bubbles','--tools','--mcp','--write'].includes(a))
const selected=mcp?['codex']:writing?['claude','pi','dsh']:toolProbe?['codex','claude','pi','dsh']:['codex','claude','pi','dsh','zcode']

// Exercise the actual version/help probes, fixed argv and detached agent
// under the same loopback-only sandbox as the direct path. No SSH config.
async function throughRunner(agent,env) {
  const f=setupNode()
  let listener
  try {
    const prefix=['/usr/bin/sandbox-exec','-p',policy]
    const info=execFileSync(prefix[0],[...prefix.slice(1),which(agent),'--version'],
      {cwd:f.base,env,encoding:'utf8',timeout:8000,stdio:['ignore','pipe','pipe']})
    const [version]=info.match(/\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?/)
    Object.assign(f.rule,{agent,version})
    Object.assign(f.space,{agent,agentVersion:version})
    f.write()
    const nodeEnv={...env}
    delete nodeEnv.SUPER_POKEMON_WORKER
    listener=await startListener(f,nodeEnv,prefix)
    seen.delete(agent)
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
  } finally { await listener?.close(); f.close() }
}

try {
  if (toolProbe && !writing) writeFileSync(join(temp,example),sentinel,{mode:0o600})
  if (mcp) copyFileSync(new URL('../test/mcp-fixture.mjs',import.meta.url),join(temp,'read-tool.mjs'))
  for(const agent of agents.length?agents:selected) {
    if (toolProbe) assert.ok(selected.includes(agent),'当前工具夹具未适配 '+agent)
    const spec=bubbles?advisorySpec(defaults(),agent,temp,bubblePrompt('warm')):
      routing?advisorySpec(defaults(),agent,temp,routingPrompt(input,catalog)):
      planning?plannerSpec(defaults(),{planner:agent,goal:input,catalog},temp):
      launchSpec(defaults(),{kind:'local',root:temp,mode:writing?'work':'plan'},agent,input)
    if(!which(spec.bin)) { console.log('跳过未安装的 '+agent);continue }
    const home=join(temp,agent), config=join(home,'config')
    mkdirSync(config,{recursive:true})
    const env={...spec.env,PATH:process.env.PATH,HOME:home,TMPDIR:temp,SHELL:'/bin/sh',USER:'super-pokemon-fixture',LANG:'en_US.UTF-8',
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
    if(agent==='codex') write(join(config,'config.toml'),[
      'model = "gpt-5"','model_provider = "super-pokemon_test"','check_for_update_on_startup = false',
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
      const result=await runProcess(spec,{agent,timeoutMs:20000,signal:new AbortController().signal,
        onEvent:e=>events.push(e),
        spawnChild(bin,args,options) {
          const proc=spawn('/usr/bin/sandbox-exec',['-p',policy,bin,...args],{...options,env})
          proc.stderr.on('data',buf=>{ diag=(diag+buf).slice(process.env.SUPER_POKEMON_TEST_TRACE?-4500:-1200) })
          return proc
        }})
      assert.ok(seen.has(agent),'测试服务没有收到原始任务')
      assert.ok(result.includes(answer),'缺少测试回复')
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
      if (!planning && !routing && !bubbles && spec.protocol!=='text') await throughRunner(agent,env)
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
