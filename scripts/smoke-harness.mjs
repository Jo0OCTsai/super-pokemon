// Two real CLIs, an isolated home, a private WKWebView and two fixed local
// responders. The sandbox denies keychain access and non-loopback traffic.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { samples } from './discovery-samples.mjs'
import { respond } from './fixture-responses.mjs'

const first='帮我排查移动端图片加载失败的问题'
const knowledge='移动端图片缓存检查时先分别记录请求地址和缓存键。'
const excerpt='建议分别验证缓存键和请求地址。'
const content='图片缓存核对记录 · M4-LOCAL-FILE'
const shield=`(version 1)(allow default)
(deny network-inbound network-outbound)
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))
(deny file-read* file-write* (regex #"^/Users/[^/]+/(Library/(Keychains|Application Support)|[.](claude|dsh|codex|pi|zcode|qoder|ssh|aws|config))(/|$)"))
(allow network-inbound network-outbound (local ip "localhost:*")(remote ip "localhost:*"))`

function verify(bundle) {
  const f=samples()
  try {
    const {base,env,paths}=f
    assert.ok(paths.codex && paths.dsh,'此项实窗验收需要本机 Codex 和 dsh，无需真实账号。')
    const resources=bundle?join(bundle,'Contents/Resources'):root
    const runtime=bundle?join(bundle,'Contents/MacOS/spm-runtime'):process.execPath
    const binary=bundle?join(bundle,'Contents/MacOS/SuperPokemon'):buildNative()
    const screens=resolve(process.env.SPM_UI_SCREEN_DIR || join(root,'.build','m4','screens'))
    mkdirSync(screens,{recursive:true})
    cpSync(join(resources,'web'),join(base,'web'),{recursive:true})
    writeFileSync(join(base,'host'),'#!/bin/sh\nexec "$SPM_BINARY" --bridge "$HOME/web" --show --test "$SPM_SCREENS"\n',{mode:0o700})
    const driver=readFileSync(join(root,'scripts/ui-harness.js'),'utf8')
    f.make('scripts',{'ui-suite.js':'const fixture='+JSON.stringify({first,knowledge,excerpt})+';\n'+driver})
    // Long list of uninstalled, explicitly named test adapters.
    const agents=Object.fromEntries(Array.from({length:38},(_,i)=>['local-test-'+i,{bin:join(base,'missing-'+i),args:[]}]))
    writeFileSync(join(env.SUPER_POKEMON_HOME,'config.json'),JSON.stringify({agents}))
    const p=spawnSync('/usr/bin/sandbox-exec',['-p',shield,runtime,process.argv[1],'--child',resources],{
      cwd:base,env:{...env,SPM_BINARY:binary,SPM_SCREENS:screens,NO_PROXY:'127.0.0.1,localhost'},
      timeout:150000,stdio:'inherit'})
    assert.equal(p.status,0,p.error?.message || 'M4 双工具实窗验收失败')
  } finally { f.close() }
}

function chat(req,res,body,answer,tool) {
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  if (req.url.endsWith('/messages')) {
    const stream=(type,data={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
    const message={id:'msg_spm',role:'assistant',type:'message',model:JSON.parse(body).model,content:[],stop_reason:null,
      stop_sequence:null,usage:{input_tokens:11,output_tokens:1,cache_creation_input_tokens:0,cache_read_input_tokens:0}}
    stream('message_start',{message})
    const content_block=tool?{type:'tool_use',id:'toolu_fixture',name:tool.name,input:{}}:{type:'text',text:''}
    const delta=tool?{type:'input_json_delta',partial_json:tool.arguments}:{type:'text_delta',text:answer}
    stream('content_block_start',{index:0,content_block})
    stream('content_block_delta',{index:0,delta})
    stream('content_block_stop',{index:0})
    stream('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:6}})
    stream('message_stop')
    return res.end()
  }
  const base={id:'chatcmpl_spm',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'spm-test'}
  const content=tool?{tool_calls:[{index:0,id:'call_fixture',type:'function',function:tool}]}:{content:answer}
  for (const choice of [{delta:{role:'assistant',...content},finish_reason:null},{delta:{},finish_reason:tool?'tool_calls':'stop'}])
    res.write('data: '+JSON.stringify({...base,choices:[{index:0,...choice}]})+'\n\n')
  res.end('data: [DONE]\n\n')
}
async function child(resources) {
  const base=process.cwd()
  assert.match(base,/^\/private\/tmp\/spm-[a-zA-Z0-9]{6}$/)
  for (const [key,dir] of Object.entries({HOME:'',SUPER_POKEMON_HOME:'store',CODEX_HOME:'.codex',DSH_HOME:'.dsh'}))
    assert.equal(process.env[key],join(base,dir))
  const mobile=join(base,'Documents/移动端')
  const file=join(mobile,'cache-check.md')
  const calls=[],reviews=[],knowledgeUses=[],session=[],titles=[]
  const server=createServer(async(req,res)=>{
    if (req.method==='GET') return res.writeHead(426).end()
    const chunks=[]
    for await (const chunk of req) chunks.push(chunk)
    const buffer=Buffer.concat(chunks)
    const body=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(buffer):buffer).toString()
    assert.ok(!body.includes('M4-OTHER-PROJECT'))
    if (req.url.endsWith('/chat/completions') || req.url.endsWith('/messages')) {
      const query=JSON.parse(body)
      if (!query.tools?.length) {
        assert.match(body,/session title/i)
        assert.ok(body.includes(first) || body.includes('仅在本次对话'),'核实标题生成请求包含的任务文字')
        titles.push('dsh')
        return chat(req,res,body,'图片缓存')
      }
      if (body.includes('仅在本次对话')) {
        calls.push('dsh 续聊')
        session.push(body)
        return chat(req,res,body,session.length===1?'第一轮只核对请求地址。':'第二轮补充检查缓存键。')
      }
      assert.ok(body.includes(first) && body.includes('M4-LOCAL-OVERVIEW'))
      if (!calls.length) {
        calls.push('dsh 写入')
        assert.ok(JSON.parse(body).tools.some(t=>(t.function || t).name==='write'))
        return chat(req,res,body,null,{name:'write',arguments:JSON.stringify({file_path:file,content:content+'\n'})})
      }
      calls.push('dsh 回读工具回执')
      assert.ok(/tool_result|call_fixture/.test(JSON.stringify(query.messages.at(-1))))
      assert.equal(readFileSync(file,'utf8'),content+'\n')
      return chat(req,res,body,'已记录排查清单，见 `cache-check.md:1-1`。\n'+excerpt+'\n未验证网络请求。仅供当前回答 M4-PRIVATE-ANSWER。\n'+
        'SUPER_POKEMON_NOTE '+JSON.stringify({kind:'knowledge',body:knowledge}))
    }
    if (req.url.endsWith('/responses')) {
      if (body.includes('检查额度异常')) {
        calls.push('Codex 额度异常')
        res.writeHead(400,{'Content-Type':'application/json'})
        return res.end(JSON.stringify({error:{type:'insufficient_quota',code:'insufficient_quota',message:'Insufficient_quota: exceeded your current quota'}}))
      }
      if (body.includes('独立复核')) {
        calls.push('Codex 独立复核')
        reviews.push(body)
        return respond(res,null,'已收到勾选的文件行和回答选段。尚未验证网络或缓存实现。',1)
      }
      calls.push('Codex 复用已审核知识')
      knowledgeUses.push(body)
      return respond(res,null,'使用了已经确认的图片缓存检查顺序。',2)
    }
    console.error('未适配的回环路径',req.method,req.url.split('?')[0])
    res.writeHead(404).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  Object.assign(process.env,{DSH_TELEMETRY_MODE:'DISABLED',DEEPSEEK_BASE_URL:url+'/dsh',DEEPSEEK_API_KEY:'fixture-secret'})
  writeFileSync(join(process.env.CODEX_HOME,'config.toml'),['cli_auth_credentials_store = "file"','model = "gpt-5"',
    'check_for_update_on_startup = false','openai_base_url = "'+url+'/v1"'].join('\n'))
  const login=spawnSync('codex',['login','--with-api-key'],{input:'sk-fixture-only-local\n',timeout:12000})
  assert.equal(login.status,0,'无法创建隔离回环账号')
  const load=name=>import(pathToFileURL(join(resources,'src',name+'.mjs')))
  const {Store}=await load('store'),{startDaemon}=await load('daemon'),{toolsFor}=await load('tools'),{saveSpace}=await load('spaces')
  const store=new Store()
  try {
    saveSpace(store,{id:'mobile',label:'移动端',root:mobile,mode:'work',keywords:'移动端 图片 缓存',summary:'买家客户端，图片缓存和通知。M4-LOCAL-OVERVIEW'})
    saveSpace(store,{id:'admin',label:'运营后台',root:join(base,'projects/运营后台'),keywords:'运营 报表',summary:'M4-OTHER-PROJECT'})
    const manager=toolsFor(store)
    manager.start({action:'check',instance:'codex:external',stamp:manager.status().stamp})
    await manager.op.done
    assert.equal(manager.status().result.state,'done')
    const app=startDaemon(store,{binary:join(base,'host'),show:true,testDir:process.env.SPM_SCREENS,pollMs:80})
    const status=await app.done
    if (status) console.error(calls,store.many('SELECT id,agent,status,reason,error FROM jobs'),
      store.many('SELECT type,summary FROM execution_events ORDER BY seq DESC LIMIT 4'))
    assert.equal(status,0)
    assert.equal(readFileSync(file,'utf8'),content+'\n')
    assert.equal(reviews.length,1)
    assert.ok(reviews[0].includes(content) && reviews[0].includes(excerpt))
    for (const hidden of [first,knowledge,'M4-PRIVATE-ANSWER','M4-LOCAL-OVERVIEW']) assert.ok(!reviews[0].includes(hidden),hidden)
    assert.equal(knowledgeUses.length,1)
    assert.ok(knowledgeUses[0].includes(knowledge) && !knowledgeUses[0].includes('M4-PRIVATE-ANSWER'))
    assert.equal(session.length,2)
    assert.ok(session[1].includes('第一轮只核对请求地址') && session[1].includes('第二轮再检查什么'))
    const native=store.one('SELECT native_id,target,mode FROM managed_sessions')
    assert.ok(native.native_id && JSON.parse(native.target).tool.instance==='dsh:external')
    assert.equal(native.mode,'plan')
    assert.equal(JSON.parse(native.target).decision.mode,'manual')
    assert.ok(session.every(body=>!body.includes('M4-LOCAL-OVERVIEW') && !body.includes(knowledge)))
    assert.ok(reviews.every(body=>!body.includes(native.native_id)))
    assert.equal(calls.length,7)
    const observed=manager.status().tools.find(t=>t.id==='dsh').lastCheck.features
    assert.ok(observed.includes('interactive') && observed.includes('resume'))
    for (const [id,agent] of [[1,'dsh'],[2,'codex'],[3,'codex'],[4,'dsh'],[5,'dsh'],[6,'codex']]) {
      const j=store.job(id)
      assert.equal(j.status,id===6?'failed':'succeeded')
      assert.equal(j.agent,agent)
    }
    console.log('✓ 真程序 '+['dsh','codex'].map((name,i)=>name+' '+JSON.parse(store.job(i+1).plan).tool.version).join('、')+'，隔离回环模型')
    console.log('✓ '+calls.join(' → ')+'。另观察到 dsh 标题生成请求 '+titles.length+' 次。')
    console.log('✓ 交接请求逐项核对、同项目知识跨工具、历史开关、绑定恢复、固定失效与优先回退，未自动重派')
  } finally { server.close();store.close() }
}

if (process.argv[2]==='--child') await child(process.argv[3])
else verify(process.argv[2] && resolve(process.argv[2]))
