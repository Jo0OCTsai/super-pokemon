import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { defaults } from '../src/common.mjs'
import { createStream, streamLimits, cleanAnswer } from '../src/protocol.mjs'
import { adapter, advisorySpec, launchSpec } from '../src/harness.mjs'
import { runProcess } from '../src/execution.mjs'
import { fixture } from './fixture.mjs'

const answer='已检查 🍃 中文 "引号" & <标记>\n第二行'
const encoded = rows => Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n')
const sample=agent=>readFileSync(new URL('fixtures/'+agent+'.jsonl',import.meta.url))
const stream=agent=>{
  const events=[]
  const parser=createStream(agent,{root:'/workspace',onEvent:e=>events.push(e)})
  return {events,parser,types:kind=>events.filter(e=>e.type===kind)}
}

for(const agent of ['codex','claude','pi','dsh']) {
  test(agent+' · JSONL 按字节、任意分块和整段读取，工具并行关联且只返回最终消息',()=>{
    const bytes=sample(agent)
    for(const step of [1,7,193,bytes.length]) {
      const {parser,events,types}=stream(agent)
      for(let i=0;i<bytes.length;i+=step) parser.write(bytes.subarray(i,i+step))
      assert.equal(parser.end(),answer)
      assert.equal(events[0].type,'session_started')
      assert.equal(events.at(-1).type,'agent_completed')
      assert.equal(types('agent_completed').length,1)
      assert.ok(types('turn_started').length)
      assert.equal(types('turn_started').length,types('turn_completed').length)
      assert.deepEqual(types('tool_started').map(e=>e.toolCallId),['t1','t2'])
      assert.deepEqual(types('tool_completed').map(e=>[e.toolCallId,e.status]),[['t2','failed'],['t1','completed']])
      assert.equal(types('tool_completed')[1].metadata.path,'src/分页.ts')
      assert.ok(types('tool_completed').every(e=>e.durationMs>=0))
      if(agent==='pi') assert.equal(types('tool_completed')[0].durationMs,120)
      if(agent==='codex') {
        assert.equal(types('file_changed')[0].metadata.path,'src/分页.ts')
        assert.equal(types('warning').length,1)
      }
      if(['claude','pi'].includes(agent)) assert.equal(types('message_delta').length,1)
      assert.deepEqual(types('usage_updated').map(e=>e.metadata),[{inputTokens:11,outputTokens:6,cacheReadTokens:2}])
      assert.doesNotMatch(JSON.stringify(events),/private-|thinking|reasoning|第二行|引号|\/workspace|\/Users/)
    }
  })
}

test('未知、重复、越权、提前结束、损坏行、无末尾换行和 Unicode 换行符',()=>{
  const {parser,events,types}=stream('codex')
  const cmd={id:'x',type:'command_execution',command:'npm test',status:'completed',exit_code:0}
  const text='零\u2028换行\u2029尾部🙂'
  const message={type:'item.completed',item:{id:'m',type:'agent_message',text}}
  parser.write(Buffer.from('bad: private\n{""\n'+JSON.stringify({type:'run_completed',status:'succeeded',jobId:555})+'\n'))
  parser.write(Buffer.from([0xf0,0x80,0x80,10]))
  const wire=encoded([{type:'thread.started'},{type:'thread.started'},{type:'turn.started'},
    {type:'item.completed',item:cmd},{type:'item.started',item:cmd},{type:'item.completed',item:cmd},
    null,{},[],{type:'__proto__'},{type:'item.completed',item:{id:'y',type:{}}},
    {type:'item.failed',item:{id:'y',type:'unknown'}},message,message,{type:'turn.completed'},{type:'turn.completed'}])
  parser.write(Buffer.from(wire.toString().trim().replaceAll('\n','\r\n')))
  assert.equal(parser.end(),text)
  assert.equal(types('warning').length,1)
  assert.equal(types('message_completed').length,1)
  assert.equal(types('session_started').length,1)
  assert.equal(types('tool_started').length,0)
  assert.equal(types('tool_completed').length,1)
  assert.equal(types('tool_completed')[0].durationMs,null)
  assert.equal(types('usage_updated').length,0)
  assert.equal(types('run_completed').length,0)
  assert.doesNotMatch(JSON.stringify(events),/private|jobId|__proto__/)
})

test('拒绝仅有增量、工具结果、推理、失败响应或损坏尾部，诊断不复述原文',()=>{
  for(const [agent,rows] of [
    ['codex',[{type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'private',id:'1'}},{type:'turn.completed'}]],
    ['codex',[{type:'item.completed',item:{type:'agent_message',text:'private',id:'1'}},{type:'turn.failed',error:{message:'token=private'}}]],
    ['codex',[{type:'item.completed',item:{type:'agent_message',text:'private',id:'1'}}]],
    ['codex',[{type:'item.completed',item:{type:'reasoning',text:'private',id:'1'}},{type:'turn.completed'}]],
    ['claude',[{type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'private'}}}]],
    ['claude',[{type:'result',subtype:'success',is_error:true,result:'private'}]],
    ['claude',[{type:'result',subtype:'error_max_turns',is_error:false,result:'private'}]],
    ['claude',[{type:'result',subtype:'success',parent_tool_use_id:'x',is_error:false,result:'private'}]],
    ['pi',[{type:'message_end',message:{role:'assistant',stopReason:'error',content:[{type:'text',text:'private'}]}},{type:'agent_end'}]],
    ['pi',[{type:'agent_end',messages:[{role:'toolResult',content:[{type:'text',text:'private'}]}]}]],
    ['dsh',[{type:'text',text:'private'},{type:'error',message:'private'}]],
    ['dsh',[{type:'status',phase:'turn_end',reason:{kind:'error',message:'private'}},{type:'final',text:'private'}]],
  ]) {
    const {parser,events}=stream(agent)
    parser.write(encoded(rows))
    assert.throws(()=>parser.end(),e=>!e.message.includes('private'))
    assert.doesNotMatch(JSON.stringify(events),/private/)
  }
  const {parser}=stream('claude')
  parser.write(sample('claude'))
  parser.write(Buffer.from('{"type":"result"'))
  assert.throws(()=>parser.end(),/完整/)
})

test('高频增量合并，单行过长跳过，超长流不受原 2 MB 累积限制，资源上限生效',()=>{
  const {parser,events,types}=stream('claude')
  const delta=encoded([{type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'private'}}}])
  for(let i=0;i<40;i++) parser.write(Buffer.from(delta.toString().repeat(1000)))
  assert.equal(types('message_delta').length,1)
  const bad=Buffer.alloc(16384,97)
  for(let i=0;i<80;i++) parser.write(bad)
  parser.write(Buffer.from('{"type":"result","subtype":"success","is_error":false,"result":"private"}\n'))
  parser.write(encoded([{type:'result',subtype:'success',is_error:false,result:'安全结束'}]))
  assert.equal(parser.end(),'安全结束')
  assert.equal(types('warning').length,1)
  assert.ok(events.length<6)
  const flood=stream('pi')
  assert.throws(()=>flood.parser.write(Buffer.alloc(streamLimits.lines+1,10)),/行数/)
  const bytes=stream('dsh'), chunk=Buffer.alloc(1024*1024,97)
  for(let i=0;i<streamLimits.bytes/chunk.length;i++) bytes.parser.write(chunk)
  assert.throws(()=>bytes.parser.write(chunk),/256 MiB/)
})

test('敏感路径和参数不进入活动，完成的写操作与失败区分，最终答案先脱敏',()=>{
  const {parser,events,types}=stream('claude')
  const tools=['/workspace/src/正常.ts','/workspace/../private','/Users/private/.env','../private','/workspace/.ssh/id_rsa',
    '/workspace/token.txt','/workspace/<img onerror=private>','/workspace/sk-1234567890abcde','/workspace/src/失败.ts']
  parser.write(encoded(tools.flatMap((file_path,i)=>[
    {type:'assistant',message:{content:[{type:'tool_use',id:'private'+i,name:'Edit',input:{file_path,old_string:'private',new_string:'private'}}]}},
    {type:'user',message:{content:[{type:'tool_result',tool_use_id:'private'+i,is_error:i===tools.length-1,content:'private'}]}},
  ])))
  parser.write(encoded([{type:'result',subtype:'success',is_error:false,result:
    '<think>private</think>答案\nCookie: sid=private; user=private\nAuthorization: Bearer private\nAPI_KEY="private value"\n'+
    'GH_TOKEN=private\nX=123\nPASSWORD=private\nhttps://u:private@host\nMY_ENV=private\nsk-1234567890abcde'}]))
  const result=parser.end()
  assert.match(result,/答案/)
  assert.doesNotMatch(result+JSON.stringify(events),/private|1234567890abcde|onerror|id_rsa|\.env|\/Users|\/workspace/)
  assert.deepEqual(types('file_changed').map(e=>e.metadata.path),['src/正常.ts'])
  assert.equal(cleanAnswer('已完成\n<analysis>private'),'已完成')
})

test('协议选择依据工作区和同名覆盖，文本降级与本机分析不改变权限或调用第二次',async t=>{
  const {store,local}=fixture(t)
  const s=local()
  for (const id of store.agents) {
    const a=adapter(store.config,id,s)
    assert.equal(a.capabilities.structuredEvents,['codex','pi','claude','dsh'].includes(id))
    assert.ok(a.capabilities.cancellation && !a.capabilities.interactive && !a.capabilities.approvals && !a.capabilities.sessionResume)
    const args=launchSpec(store.config,{...s,output:'text'},id,'test')
    assert.equal(args.protocol,'text')
    assert.equal(advisorySpec(store.config,id,s.root,'check').protocol,'text')
    assert.ok(!args.args.some(arg=>['--json','stream-json','json'].includes(arg)))
    assert.ok(!args.args.some(arg=>['workspace-write','acceptEdits','accept_edits','guarded','Write'].includes(arg)))
  }
  const config=defaults()
  config.agents.codex={bin:process.execPath,args:['-e','process.stdin.pipe(process.stdout)']}
  const text='一条普通 JSON 结果 {"type":"turn.failed"}'
  const opts={agent:'codex',timeoutMs:3000,signal:new AbortController().signal,onEvent:()=>assert.fail()}
  assert.equal(await runProcess(launchSpec(config,s,'codex',text),opts),text)
  assert.equal(launchSpec(config,s,'codex',text).protocol,'text')
  assert.deepEqual(adapter(store.config,'dsh',s).env,{DSH_PERMISSION_MODE:'read-only'})
  assert.deepEqual(adapter(store.config,'pi',s).args.slice(-2),['--mode','json'])
  assert.ok(adapter(store.config,'claude',s).args.includes('--include-partial-messages'))
})

test('Pi 低层结束后可能继续，重试和中止不采纳早期答案，最终以 settled 为准',()=>{
  const first={type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'早期答案'}]}}
  const start=[{type:'turn_start'},first,{type:'turn_end'},{type:'agent_end',willRetry:false}]
  const {parser,types}=stream('pi')
  parser.write(encoded(start))
  assert.equal(types('agent_completed').length,0)
  const last={...first,message:{...first.message,content:[{type:'text',text:'重试后的回答'}]}}
  parser.write(encoded([{type:'auto_retry_start'},{type:'turn_start'},last,{type:'turn_end'},
    {type:'agent_end',willRetry:false},{type:'agent_settled',aborted:false}]))
  assert.equal(parser.end(),'重试后的回答')
  assert.equal(types('agent_completed').length,1)
  for (const tail of [
    [],[{type:'agent_settled',aborted:true}],[{type:'agent_end',willRetry:true},{type:'agent_settled'}],
    [{type:'auto_retry_end',success:false,finalError:'private'},{type:'agent_settled'}],
    [{type:'turn_start'},{type:'message_end',message:{...first.message,stopReason:'aborted'}},{type:'agent_settled'}],
  ]) {
    const {parser}=stream('pi')
    parser.write(encoded([...start,...tail]))
    assert.throws(()=>parser.end(),e=>!e.message.includes('private'))
  }
})

test('不同版本 DSH 的结束原因、重复终态、迟到的增量与相互冲突的最终回答',()=>{
  const final={type:'final',text:'已经完成',reason:{kind:'completed'}}
  const dsh=stream('dsh')
  dsh.parser.write(encoded([final,final,{type:'text',text:'迟到'}]))
  assert.equal(dsh.parser.end(),'已经完成')
  assert.equal(dsh.events.length,1)
  for(const row of [{type:'final',text:'早期'}, {...final,truncated:true}, {...final,reason:{kind:'aborted'}}]) {
    const bad=stream('dsh')
    bad.parser.write(encoded([row]))
    assert.throws(()=>bad.parser.end())
  }
  const result={type:'result',subtype:'success',is_error:false,result:'已经完成',usage:{input_tokens:11}}
  const claude=stream('claude')
  claude.parser.write(encoded([result,result,{type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'迟到'}}}]))
  assert.equal(claude.parser.end(),'已经完成')
  assert.equal(claude.types('usage_updated').length,1)
  assert.equal(claude.types('message_delta').length,0)
  for(const [agent,rows] of [['claude',[result,{...result,result:'private'}]],['dsh',[final,{...final,text:'private'}]]]) {
    const bad=stream(agent)
    bad.parser.write(encoded(rows))
    assert.throws(()=>bad.parser.end(),/冲突/)
  }
})

test('超长、截断或损坏的尾部不能令早期消息冒充最终答案',()=>{
  for (const invalid of [Buffer.from('{"type":"broken"\n'),Buffer.alloc(streamLimits.frame+1,97)]) {
    const codex=stream('codex')
    codex.parser.write(encoded([{type:'turn.started'},{type:'item.completed',item:{id:'1',type:'agent_message',text:'之前的消息'}}]))
    codex.parser.write(invalid)
    codex.parser.write(Buffer.from('\n{"type":"turn.completed"}\n'))
    assert.throws(()=>codex.parser.end(),/完整/)
    const pi=stream('pi')
    pi.parser.write(sample('pi'))
    pi.parser.write(invalid)
    pi.parser.write(Buffer.from('\n{"type":"unrelated"}\n'))
    assert.throws(()=>pi.parser.end(),/完整/)
  }
})

test('凭据和推理过滤不破坏普通任务用语，安全相对路径仍可见',()=>{
  assert.equal(cleanAnswer('Basic usage\nsrc/index.ts'),'Basic usage\nsrc/index.ts')
  const sensitive=[
    '  MY_SERVICE_HOST=private','--token private','--api-key "private token"','--password private',
    '{"refreshToken":"private","accessToken":"private","client_secret":"private"}',
    'secret="private value"','Password: "private value', 'cookie: id=private; other=private',
    'Proxy-Authorization: Basic private','Authorization: Bearer private',
    'API Key：private','api key: private','Cookie：private','Bearer private',
    '\x1b]8;;https://private.example/sensitive\x07安全文本\x1b]8;;\x07',
    'https://test:private@localhost','ssh://u:private@demo',
    '<thi\x00nk>private</think>','<analysis>private</analysis>',
    '-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----','/Users/private/demo/src/a.ts',
  ]
  for(const value of sensitive) assert.doesNotMatch(cleanAnswer('结果\n'+value),/private/i)
})

test('文件修改按实际结果关联，只接纳可确认的变更，迟到的开始事件不重启工具',()=>{
  const {parser,types,events}=stream('codex')
  const change=(id,status)=>({id,type:'file_change',status,
    changes:[null,{}, {path:42},{path:''},{path:'/workspace/src/有效.ts',kind:'add'}]})
  const start=id=>({type:'item.started',item:change(id,'in_progress')})
  const end=(id,status)=>({type:'item.completed',item:change(id,status)})
  parser.write(encoded([start('a'),start('b'),end('b','declined'),end('a','completed'),end('a','completed'),
    end('c','completed'),start('c'),start('d'),end('d','unknown'),start('e'),end('e','failed')]))
  assert.equal(types('tool_started').length,4)
  assert.deepEqual(types('tool_completed').map(e=>[e.toolCallId,e.status]),
    [['t2','failed'],['t1','completed'],['t3','warning'],['t4','failed']])
  assert.deepEqual(types('file_changed').map(e=>[e.toolCallId,e.summary]),[['t1','新增 src/有效.ts'],[undefined,'新增 src/有效.ts']])
  assert.doesNotMatch(JSON.stringify(events),/workspace|unknown|in_progress/)
})

test('缺少工具结果时标为未知，不能据此推断写入成功',()=>{
  for(const [agent,rows] of [
    ['pi',[{type:'tool_execution_start',toolCallId:'a',toolName:'write',args:{path:'x.ts'}},
      {type:'tool_execution_end',toolCallId:'a'}]],
    ['dsh',[{type:'tool_call',callId:'a',tool:'edit',input:{path:'x.ts'}},
      {type:'tool_result',callId:'a',status:'future'}]],
    ['codex',[{type:'item.completed',item:{id:'a',type:'command_execution',command:'npm test'}}]],
  ]) {
    const {parser,types}=stream(agent)
    parser.write(encoded(rows))
    assert.equal(types('tool_completed')[0].status,'warning')
    assert.equal(types('file_changed').length,0)
  }
})

test('大量工具与重复标识有界，已跟踪的工具仍能结束，最终回答仍可读取',()=>{
  const {parser,types,events}=stream('codex')
  const cmd=i=>({type:'command_execution',id:'private-'+i,command:'rg private'})
  for(let i=0;i<streamLimits.identities+100;i++) parser.write(encoded([{type:'item.started',item:cmd(i)}]))
  parser.write(encoded([{type:'item.completed',item:{...cmd(0),status:'completed'}},
    {type:'item.completed',item:{id:'answer',type:'agent_message',text:'已完成'}},{type:'turn.completed'}]))
  assert.equal(parser.end(),'已完成')
  assert.equal(types('tool_started').length,streamLimits.tools)
  assert.equal(types('tool_completed')[0].toolCallId,'t1')
  assert.equal(types('warning').length,2)
  assert.doesNotMatch(JSON.stringify(events),/private/)
})

test('无阶段的过程消息和工具之后未再回答的历史不可当成交付，明确的最终消息允许工具回报迟到',()=>{
  const msg=(id,text,phase)=>({type:'item.completed',item:{id,type:'agent_message',text,phase}})
  const tool={type:'item.completed',item:{id:'read',type:'command_execution',status:'completed',command:'cat README.md'}}
  const end={type:'turn.completed'}
  for(const rows of [
    [msg('a','我先查一下'),tool,end],
    [msg('a','我先查一下'),msg('b','下一步','commentary'),end],
    [msg('a','之前的消息'),msg('b',null),end],
    [msg('a','第一版','final_answer'),msg('b','第二版','final_answer'),end],
  ]) {
    const {parser}=stream('codex')
    parser.write(encoded(rows))
    assert.throws(()=>parser.end(),/完整|冲突/)
  }
  for(const rows of [[msg('a','进度'),tool,msg('b','交付'),end],[msg('a','交付','final_answer'),tool,end]]) {
    const {parser}=stream('codex')
    parser.write(encoded(rows))
    assert.equal(parser.end(),'交付')
  }
  const {parser}=stream('pi')
  parser.write(encoded([{type:'agent_end',messages:[
    {role:'assistant',content:[{type:'text',text:'先检查'}]},{role:'toolResult',content:[]}]},{type:'agent_settled'}]))
  assert.throws(()=>parser.end(),/完整/)
})

test('M3 诊断 · 真实子进程的结构化服务错误优先于连接警告，不保留标准错误原文',async t=>{
  const {root}=fixture(t)
  const run=async (out,err,expected)=>{
    const issues=[]
    const child=['process.stdin.resume()', 'process.stdin.on("end",()=>{',
      'console.error('+JSON.stringify(err)+' )',
      ...(out?['console.log('+JSON.stringify(JSON.stringify({type:'turn.failed',error:{message:out}}))+')']:[]),
      'process.exitCode=1','})'].join('\n')
    const spec={bin:process.execPath,args:['-e',child],input:'查一下',cwd:root,protocol:'codex',onIssue:x=>issues.push(x)}
    await assert.rejects(runProcess(spec,{agent:'codex',timeoutMs:5000,signal:new AbortController().signal}),error=>{
      assert.doesNotMatch(error.message,/PRIVATE|insufficient_quota/)
      return true
    })
    assert.deepEqual(issues,expected?[expected]:[])
  }
  const warning='PRIVATE failed to connect to Responses WebSocket'
  await run('insufficient_quota',warning,'quota')
  await run('invalid_api_key',warning,'authFailed')
  await run('403 Forbidden',warning,'permission')
  await run('',warning,'network')
  await run('',warning+'x'.repeat(4200)+' Insufficient_quota','quota')
  await run('429 Too Many Requests','PRIVATE 429',null)
})

test('M3 活动 · 测试只记录许可名单中的名称与返回状态，不采信参数、命令拼接、输出和自报结果',async()=>{
  const {agentActivity}=await import('../src/agent-events.mjs')
  const {parser,types}=stream('codex')
  const commands=['node --test sensitive-name.test.mjs','/bin/zsh -c \'swift test --filter HiddenSuite\'',
    'npm run test --private','go test ./hidden/...','echo pytest','pytest && echo injected','npm run tests','cat private | cargo test']
  for (const [i,command] of commands.entries()) {
    const item={id:'i'+i,type:'command_execution',command}
    parser.write(encoded([{type:'item.started',item},{type:'item.completed',item:{...item,exit_code:i===1?1:0,
      status:'completed',aggregated_output:'自称测试均通过'}}]))
  }
  const all=types('tool_completed')
  assert.equal(all.length,commands.length)
  assert.deepEqual(all.slice(0,4).map(e=>e.metadata.testCommand),['node --test','swift test','npm run test','go test'])
  assert.ok(all.slice(4).every(e=>e.metadata.action==='command' && !e.metadata.testCommand))
  assert.equal(all[1].status,'failed')
  assert.match(all[1].summary,/swift test/)
  assert.doesNotMatch(JSON.stringify(all),/sensitive|private|hidden|injected|测试均通过/i)
  const forged=agentActivity({type:'tool_completed',toolCallId:'t1',metadata:{action:'test',testCommand:'传递私人参数'}})
  assert.deepEqual(forged.metadata,{action:'test'})
})
