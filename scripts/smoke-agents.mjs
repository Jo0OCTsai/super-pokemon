// Spins up a loopback-only, fixed-response model fixture. Never use HOME or credentials
// from the parent. On macOS deny all client network access except our one fixture port.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { zstdDecompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { defaults, which } from '../src/common.mjs'
import { advisorySpec, launchSpec, runProcess } from '../src/execution.mjs'
import { plannerSpec,parseSteps } from '../src/plans.mjs'
import { routingPrompt,parseRoute } from '../src/semantic.mjs'
import { bubblePrompt,parseBubbleLines,previewBubbles } from '../src/bubbles.mjs'

assert.equal(process.platform,'darwin','本机命令测试使用 macOS 的进程隔离')
const temp=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-model-')))
const bubbles=process.argv.includes('--bubbles')
const input=bubbles?bubblePrompt('warm').split('\n')[0]:'SuperPokemon回环测试 '+randomUUID()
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
const server=createServer(async (req,res)=>{
  const chunks=[]
  for await (const chunk of req) chunks.push(chunk)
  if(process.env.SUPER_POKEMON_TEST_TRACE) console.log(req.method,req.url.split('?')[0],req.headers['content-encoding'])
  const buffer=Buffer.concat(chunks)
  const body=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(buffer):buffer).toString()
  const agent=req.url.split('/')[1]
  if(body.includes(input)) seen.add(agent)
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
    stream('content_block_start',{index:0,content_block:{type:'text',text:''}})
    stream('content_block_delta',{index:0,delta:{type:'text_delta',text:answer}})
    stream('content_block_stop',{index:0})
    stream('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:6}})
    stream('message_stop')
  } else if(req.url.endsWith('/responses')) {
    const response={id:'resp_super-pokemon',object:'response',status:'in_progress',output:[],model:'gpt-5'}
    const item={id:'msg_super-pokemon',type:'message',role:'assistant',content:[{type:'output_text',text:answer,annotations:[]}],status:'completed'}
    stream('response.created',{response})
    stream('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}})
    stream('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:answer})
    stream('response.output_item.done',{item,output_index:0})
    stream('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:11,output_tokens:6,total_tokens:17}}})
  } else if(req.url.endsWith('/chat/completions')) {
    const chunk={id:'chatcmpl_super-pokemon',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'super-pokemon-test'}
    for(const choice of [{delta:{role:'assistant',content:answer},finish_reason:null},{delta:{},finish_reason:'stop'}])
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
const agents=process.argv.slice(2).filter(a=>!['--plan','--route','--bubbles'].includes(a))
try {
  for(const agent of agents.length?agents:['codex','claude','pi','dsh','zcode']) {
    const spec=bubbles?advisorySpec(defaults(),agent,temp,bubblePrompt('warm')):
      routing?advisorySpec(defaults(),agent,temp,routingPrompt(input,catalog)):
      planning?plannerSpec(defaults(),{planner:agent,goal:input,catalog},temp):
      launchSpec(defaults(),{kind:'local',root:temp,mode:'plan'},agent,input)
    if(!which(spec.bin)) { console.log('跳过未安装的 '+agent);continue }
    const home=join(temp,agent), config=join(home,'config')
    mkdirSync(config,{recursive:true})
    const env={...spec.env,PATH:process.env.PATH,HOME:home,TMPDIR:temp,SHELL:'/bin/sh',USER:'super-pokemon-fixture',LANG:'en_US.UTF-8',
      TERM:'dumb',NO_COLOR:'1',CI:'1',DO_NOT_TRACK:'1',XDG_CONFIG_HOME:config,XDG_CACHE_HOME:join(home,'cache'),
      NO_PROXY:'localhost,127.0.0.1',no_proxy:'localhost,127.0.0.1',
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',SUPER_POKEMON_TEST_KEY:'fixture-secret',
      DSH_HOME:config,DSH_TELEMETRY_MODE:'DISABLED',DEEPSEEK_BASE_URL:url+'/dsh',DEEPSEEK_API_KEY:'fixture-secret',
      CODEX_HOME:config,PI_CODING_AGENT_DIR:config,PI_OFFLINE:'1',
      CLAUDE_CONFIG_DIR:config,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',
      ANTHROPIC_API_KEY:'fixture-secret',ANTHROPIC_BASE_URL:url+'/claude',DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1'}
    if(agent==='codex') write(join(config,'config.toml'),[
      'model = "gpt-5"','model_provider = "super-pokemon_test"','check_for_update_on_startup = false',
      '[model_providers.super-pokemon_test]','name = "SuperPokemon Fixture"','base_url = "'+url+'/codex/v1"',
      'wire_api = "responses"','env_key = "SUPER_POKEMON_TEST_KEY"','supports_websockets = false','request_max_retries = 0','stream_max_retries = 0',
    ].join('\n'))
    if(agent==='pi') {
      write(join(config,'settings.json'),{defaultProvider:'super-pokemon',defaultModel:'super-pokemon-test'})
      write(join(config,'models.json'),{providers:{'super-pokemon':{baseUrl:url+'/pi/v1',api:'openai-completions',apiKey:'SUPER_POKEMON_TEST_KEY',models:[{id:'super-pokemon-test'}]}}})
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
    let diag=''
    try {
      const result=await runProcess(spec,{agent,timeoutMs:20000,signal:new AbortController().signal,
        spawnChild(bin,args,options) {
          const proc=spawn('/usr/bin/sandbox-exec',['-p',policy,bin,...args],{...options,env})
          proc.stderr.on('data',buf=>{ diag=(diag+buf).slice(process.env.SUPER_POKEMON_TEST_TRACE?-4500:-1200) })
          return proc
        }})
      assert.ok(seen.has(agent),'测试服务没有收到原始任务')
      assert.ok(result.includes(answer),'缺少测试回复')
      if (planning) assert.match(parseSteps(result,catalog)[0].prompt,new RegExp(token))
      if (routing) assert.equal(parseRoute(result,catalog).reason,token)
      if (bubbles) assert.deepEqual(parseBubbleLines(result),lines)
      console.log('✓ '+agent+' 真实 CLI · '+(bubbles?'智能气泡生成与回复校验成功':routing?'语义分类与结构化回复验证成功':planning?'规划参数和结构化任务验证成功':'收到任务并返回固定响应'))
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
