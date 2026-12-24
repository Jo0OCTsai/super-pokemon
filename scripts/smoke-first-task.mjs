// Real AppKit, worker protocol, Codex and MCP. The model is a fixed local
// fixture. Never attach a user-supplied home, profile, database or project.
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { samples } from './discovery-samples.mjs'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { isolation } from './smoke-onboarding.mjs'

const first='帮我检查移动端图片缓存和加载逻辑。'
const second='图片去重有哪些边界条件？'
const knowledge='移动端图片去重使用 image.id 作为缓存键，同一 ID 共享缓存。'
const noReadme='请核对这个新项目的入口和测试方法，运行已有的无副作用单元测试，标出不确定的内容。'
const failed='检查额度异常时的恢复流程。'
const source='Sources/Network/ImageLoader.swift'
const policy=`(version 1)(allow default)
(deny network-outbound network-inbound)
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))
(allow network-inbound network-outbound (local ip "localhost:*")(remote ip "localhost:*"))`

async function verify(bundle,beginner=false) {
  if (beginner) assert.ok(bundle,'新手验收请指定带独立运行时的 M3 应用')
  const f=samples()
  try {
    const {base,env,projects,paths}=f
    assert.ok(paths.codex,'本项回归需要 Codex 程序，无需实际登录')
    const resources=bundle?join(bundle,'Contents/Resources'):root
    const runtime=bundle?join(bundle,'Contents/MacOS/spm-runtime'):process.execPath
    const binary=bundle?join(bundle,'Contents/MacOS/SuperPokemon'):buildNative()
    const screens=resolve(process.env.SPM_UI_SCREEN_DIR || join(root,'.build','m3','screens'))
    mkdirSync(screens,{recursive:true})
    const marker='verified-read-'+randomUUID()
    const plainMarker='plain-read-'+randomUUID()
    // The kit contains the same source users can inspect. Only the disposable
    // copy has a nonce, so a canned answer cannot stand in for an actual read.
    const sample=join(root,'examples','移动端')
    const code=readFileSync(join(sample,source),'utf8')+'\n\n// '+marker+'\n'
    assert.match(code.split('\n')[5],/func loadImage/)
    assert.match(code.split('\n')[10],/^\s*}/)
    const mobile=projects[2]
    copyFileSync(join(sample,'Package.swift'),join(mobile,'Package.swift'))
    cpSync(join(sample,'Checks'),join(mobile,'Checks'),{recursive:true})
    if (beginner) copyFileSync(join(sample,'README.md'),join(mobile,'README.md'))
    mkdirSync(dirname(join(mobile,source)),{recursive:true})
    writeFileSync(join(mobile,source),code,{flag:'wx'})
    copyFileSync(join(root,'test/mcp-fixture.mjs'),join(base,'read-tool.mjs'))
    // Keep controlled verification entirely outside the project and the UI.
    const check=f.make('control')
    copyFileSync(join(mobile,'Checks/main.swift'),join(check,'main.swift'))
    execFileSync('/usr/bin/xcrun',['swiftc',join(mobile,source),'main.swift','-o','control'],{cwd:check,env,timeout:90000})
    execFileSync(join(check,'control'),[],{cwd:check,env,timeout:5000})
    console.log('✓ Swift 独立编译与受控断言通过，同 ID、不同 ID 和空 ID 各一项')
    const plain=f.make('无说明项目',{
      'package.json':JSON.stringify({name:'local-fixture',type:'module',main:'cache.mjs',scripts:{test:'node --test'}}),
      'cache.mjs':'export const key = row => row.url.trim()\n\n\n\n// '+plainMarker+'\n',
      'cache.test.mjs':"import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { key } from './cache.mjs'\ntest('trim',()=>assert.equal(key({url:' one '}),'one'))\n",
    })
    const blank=f.make('文档/周报',{'notes.txt':'周一评审。待办 · 核对文档。'})
    const programs=beginner?f.make('.local/bin'):dirname(paths.codex)
    env.PATH=[programs,'/usr/bin','/bin'].join(':')
    if (!beginner) {
      // Only the no-README case runs the single local test. Do not inherit
      // the developer's PATH or shell login scripts.
      const bin=f.make('.local/bin')
      symlinkSync(process.execPath,join(bin,'node'))
      env.PATH=bin+':'+env.PATH
      await f.codex()
    }
    cpSync(join(resources,'web'),join(base,'web'),{recursive:true})
    writeFileSync(join(base,'host'),'#!/bin/sh\nexec "$SPM_BINARY" --bridge "$HOME/web" --show --test "$SPM_SCREENS"\n',{mode:0o700})
    const flavor={first,second,knowledge,source,plain,blank,failed,noReadme,mobilePath:mobile}
    f.make('scripts')
    for (const stage of beginner?['describe','resumeText','fresh','firstRun']:['discover','execute','recheck']) {
      // Between launches the test user obtains Codex outside the app. Its
      // real executable will use only the disposable file login and localhost.
      if (stage==='firstRun') {
        // An app-bound executable needs its own code signature resources.
        const bin=join(programs,'codex')
        if (paths.codex.endsWith('/CodexCLI.app/Contents/MacOS/codex')) {
          const dest=join(base,'CodexCLI.app')
          cpSync(dirname(dirname(dirname(paths.codex))),dest,{recursive:true})
          symlinkSync(join(dest,'Contents/MacOS/codex'),bin)
        } else copyFileSync(paths.codex,bin)
      }
      if (stage==='recheck') {
        assert.equal(readFileSync(join(mobile,source),'utf8'),code)
        // Simulate a subsequent user edit only after the workbench has exited.
        writeFileSync(join(mobile,source),code+'// 更新说明，缓存逻辑未变\n')
      }
      const test=join(base,'scripts/ui-suite.js')
      writeFileSync(test,'const fixture='+JSON.stringify({...flavor,stage})+';\n'+readFileSync(join(root,'scripts/ui-first-task.js'),'utf8'))
      // Discovery adapters apply their own per-source sandbox. No model
      // service exists until the second, separately sandboxed launch.
      const cmd=[runtime,process.argv[1],'--child',resources,stage]
      const shield=beginner?isolation+policy.slice(policy.indexOf('(allow network-inbound')):policy
      const [bin,...args]=stage==='discover'?cmd:['/usr/bin/sandbox-exec','-p',shield,...cmd]
      const home=['describe','resumeText'].includes(stage)?join(base,'store-offline'):env.SUPER_POKEMON_HOME
      const p=spawnSync(bin,args,{cwd:base,env:{...env,SUPER_POKEMON_HOME:home,SPM_BINARY:binary,SPM_SCREENS:screens,
        SPM_FIXTURE_NODE:beginner?runtime:process.execPath,SPM_MARKER:marker,SPM_PLAIN_MARKER:plainMarker,NO_PROXY:'127.0.0.1,localhost'},timeout:150000,stdio:'inherit'})
      assert.equal(p.status,0,p.error?.message || stage+' 阶段失败')
    }
    assert.equal(readFileSync(join(mobile,source),'utf8'),beginner?code:code+'// 更新说明，缓存逻辑未变\n')
    assert.deepEqual(readdirSync(plain).sort(),['cache.mjs','cache.test.mjs','package.json'])
  } finally { f.close() }
}

function respond(res,call,text,id) {
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const stream=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
  const response={id:'resp_spm'+id,object:'response',status:'in_progress',output:[],model:'gpt-5'}
  const item=call?{id:'fc_fixture',type:'function_call',call_id:'call_read',status:'completed',...call}:
    {id:'msg_spm'+id,type:'message',role:'assistant',content:[{type:'output_text',text,annotations:[]}],status:'completed'}
  stream('response.created',{response})
  stream('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',...(call?{arguments:''}:{content:[]})}})
  if (call) stream('response.function_call_arguments.delta',{output_index:0,item_id:item.id,delta:call.arguments})
  else stream('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:text})
  stream('response.output_item.done',{item,output_index:0})
  stream('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:11,output_tokens:6,total_tokens:17}}})
  res.end()
}
async function loopback(base,store) {
  const validation={}
  const calls=[],marker=process.env.SPM_MARKER,plainMarker=process.env.SPM_PLAIN_MARKER
  const sourceText=readFileSync(join(base,'Documents/移动端',source),'utf8')
  const server=createServer(async(req,res)=>{
    if (req.method==='GET') return res.writeHead(426).end()
    if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
    const chunks=[]
    for await (const chunk of req) chunks.push(chunk)
    const data=Buffer.concat(chunks)
    const text=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(data):data).toString()
    assert.ok(!text.includes('MUST-STAY-PRIVATE'))
    assert.equal(req.headers.authorization,'Bearer sk-fixture-only-local')
    const type=text.includes(first)?'first':text.includes(second)?'second':text.includes(noReadme)?'plain':text.includes(failed)?'quota':'unexpected'
    assert.notEqual(type,'unexpected','不能在预览、连接检查或编辑草稿时调用模型')
    const job=store.one("SELECT * FROM jobs WHERE status='running'")
    assert.ok(job && JSON.parse(job.plan).tool.provider==='loopback')
    assert.equal(store.one('SELECT connection FROM job_dispatch WHERE job=?',job.id).connection,'sent')
    const msg=JSON.parse(text)
    const id=calls.length+1
    const read=type==='first'?'read':type==='plain'?'read-plain':null
    if (read && !calls.includes(read)) {
      assert.ok(!text.includes(marker) && !text.includes(plainMarker) && !text.includes(knowledge))
      const namespace='mcp__spm_read',name='read_sample'
      assert.ok(msg.tools.some(t=>t.name===namespace && t.tools?.some(child=>child.name===name)),
        '未注册样例只读工具 '+msg.tools.map(t=>t.name || t.type).join(','))
      calls.push(read)
      await delay(1200)
      return respond(res,{namespace,name,arguments:'{}'},'',id)
    }
    if (type==='plain' && !calls.includes('test-plain')) {
      assert.ok(text.includes(plainMarker) && text.includes('row.url.trim()'),'MCP 只返回了无文档项目的实际源码')
      assert.ok(msg.tools.some(t=>t.name==='exec_command'),'Codex 没有提供命令工具')
      calls.push('test-plain')
      return respond(res,{id:'fc_test',call_id:'call_test',name:'exec_command',arguments:JSON.stringify({cmd:'node --test cache.test.mjs',login:false})},'',id)
    }
    calls.push(type)
    if (type==='first') {
      assert.ok(text.includes(marker) && text.includes('cache[image.id] = bytes'),'工具实际返回了临时源码中的随机标记')
      assert.ok(sourceText.includes(marker))
      const answer=['结论 · 图片以 image.id 作为缓存键。命中缓存时直接返回，不再调用 fetch。','',
        '依据 · '+String.fromCharCode(96)+source+':6-11'+String.fromCharCode(96)+' 的 loadImage()。','',
        '改动 · 未主动修改文件。','验证 · 只核对了实现，未运行测试。','待确认 · 不同尺寸的图片是否会共用一个 ID？',
        '下一步 · 为同 ID 和不同尺寸补充对照用例。',
        'SUPER_POKEMON_NOTE '+JSON.stringify({kind:'knowledge',body:'图片缓存键使用 image.id，命中后跳过 fetch。'})].join('\n')
      return respond(res,null,answer,id)
    }
    if (type==='second') {
      assert.ok(text.includes(knowledge) && !text.includes(first) && !text.includes(marker) && !text.includes('结算服务') &&
        !text.includes('运营后台') && !text.includes('命中后跳过 fetch。'),'只传递核对后的项目知识与适用摘录')
      return respond(res,null,[
        '结论 · 最值得先查的是两张不同的图有没有可能拿到同一个 ID。',
        '依据 · 已确认的项目知识写明，缓存键是 image.id，同一 ID 共享缓存。',
        '本轮依据这条知识列出检查建议，没有重新读源码、改文件或运行测试。','',
        '可以先做三组对照',
        '1. 同一张图片连续打开两次，记录取图次数和返回内容。',
        '2. 两张不同图片使用不同 ID，确认各自返回对应的数据。',
        '3. 两张不同图片的 ID 都为空，检查第二张是否会显示第一张的内容。','',
        '还要确认哪些条件会改变图片内容',
        '• 同一张图片的缩略图和原图是否共用 ID？',
        '• 替换图片后，ID 会不会保持不变？缓存何时失效？',
        '• 不同账号之间的 ID 是否可能重复？退出登录时如何清理缓存？',
        '• 同时发起两个相同请求时，有没有合并正在加载的请求？','',
        '待确认 · 现有知识没有说明尺寸、账号或并发策略，需要核对调用方。',
        '测试输入示意 <example>两个空 ID，不同图片内容</example>',
        '下一步 · 先确定空 ID 的处理规则，再补一个能区分两张图片的用例。',
      ].join('\n'),id)
    }
    if (type==='plain') {
      assert.ok(!text.includes(knowledge) && !text.includes('ImageLoader') && !text.includes(marker))
      const observed=msg.input.find(item=>item.type==='function_call_output' && item.call_id==='call_test')
      const output=observed?.output
      // Apple can reject nested Seatbelt profiles. Never weaken the outer
      // network and credential policy in order to run a command.
      const denied=typeof output==='string' && output.includes('sandbox_apply: Operation not permitted')
      if (denied) assert.match(output,/exited with code 71/)
      else {
        assert.match(output,/exited with code 0/)
        assert.match(output,/pass 1/)
      }
      validation.status=denied?'failed':'completed'
      const receipt=denied?'工具启动测试时受到系统限制，没有测试结果。':'node --test 返回 1 项通过。'
      return respond(res,null,['清单指定了入口 \x60cache.mjs:1\x60。测试见 \x60cache.test.mjs:4\x60。',
        '验证 · '+receipt,'待确认 · 空 URL 情况。',
        'SUPER_POKEMON_NOTE {"kind":"knowledge","body":"缓存键来自去空格的 URL。"}'].join('\n'),id)
    }
    res.writeHead(400,{'Content-Type':'application/json'})
    res.end(JSON.stringify({error:{type:'insufficient_quota',code:'insufficient_quota',message:'Insufficient_quota: exceeded your current quota'}}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const profile=process.env.CODEX_HOME
  const config=['cli_auth_credentials_store = "file"','model = "gpt-5"','check_for_update_on_startup = false',
    'openai_base_url = "http://127.0.0.1:'+server.address().port+'/v1"','[mcp_servers.spm_read]',
    'command = '+JSON.stringify(process.env.SPM_FIXTURE_NODE),'args = '+JSON.stringify([join(base,'read-tool.mjs'),'m3'])]
  writeFileSync(join(profile,'config.toml'),config.join('\n'))
  const login=spawnSync('codex',['login','--with-api-key'],{input:'sk-fixture-only-local\n',timeout:12000})
  assert.equal(login.status,0,login.error?.message || login.signal || '无法创建回环测试账号')
  return {server,calls,validation}
}
async function child(resources,stage) {
  const base=process.cwd()
  assert.match(base,/^\/private\/tmp\/spm-[a-zA-Z0-9]{6}$/)
  assert.equal(base,process.env.HOME)
  assert.equal(process.env.CODEX_HOME,join(base,'.codex'))
  const offline=['describe','resumeText'].includes(stage)
  assert.equal(process.env.SUPER_POKEMON_HOME,join(base,offline?'store-offline':'store'))
  const load=name=>import(pathToFileURL(join(resources,'src',name+'.mjs')))
  const {Store}=await load('store'),{startDaemon}=await load('daemon'),{perform}=await load('app')
  const store=new Store()
  const discover=stage==='discover'
  if (offline || ['fresh','firstRun'].includes(stage)) {
    const {searchPath,bundledRuntime}=await load('runtime')
    const {which}=await load('common')
    const {availability}=await load('harness')
    assert.ok(bundledRuntime)
    process.env.PATH=searchPath()
    assert.equal(which('node'),undefined)
    assert.equal(which('git'),undefined)
    if (offline || stage==='fresh') assert.ok(Object.values(availability(store)).every(a=>!a.path))
    else assert.equal(which('codex'),join(base,'.local/bin/codex'))
  }
  const model=['execute','firstRun'].includes(stage)?await loopback(base,store):null
  const testDir=process.env.SPM_SCREENS
  try {
    const app=startDaemon(store,{binary:join(base,'host'),show:true,testDir,pollMs:80,...(!model?{runner:async()=>assert.fail('未确认不能执行')}:{})})
    const status=await app.done
    if (status) console.error('测试进度',model?.calls,store.many('SELECT id,status,reason,error FROM jobs'))
    assert.equal(status,0)
    if (offline) {
      assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
      assert.equal(store.one('SELECT count(*) n FROM notes').n,0)
      assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,0)
      const j=store.job(1)
      assert.equal(j.status,'proposed')
      assert.equal(j.agent,null)
      assert.equal(j.plan,null)
      assert.match(j.prompt,/先列出下周要办的事/)
      if (stage==='describe') {
        assert.equal(j.space,null)
        assert.equal(store.spaces().length,0)
      } else {
        assert.match(j.prompt,/未完成事项/)
        assert.equal(store.spaces().length,1)
        assert.equal(store.space(j.space).root,join(base,'文档/周报'))
        assert.equal(store.space(j.space).summary,'每周的评审记录和后续待办')
        console.log('✓ 无工具先描述，冷启动恢复、添加文档目录、编辑建议、补充职责、往返工具页后仍是唯一草稿')
      }
      return
    }
    if (stage==='fresh') {
      for (const table of ['jobs','execution_runs','notes','spaces'])
        assert.equal(store.one('SELECT count(*) n FROM '+table).n,0)
      console.log('✓ 打包应用未检测到外部 Node、Git 和 AI 工具，完成离线练习，不留模拟记录')
      return
    }
    if (stage==='firstRun') {
      assert.deepEqual(model.calls,['read','first','second'])
      assert.equal(store.spaces().length,1)
      assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,2)
      assert.equal(store.one('SELECT count(*) n FROM notes').n,1)
      assert.equal(store.job(1).status,'succeeded')
      assert.equal(store.job(2).status,'succeeded')
      assert.equal(store.job(2).prompt,second)
      assert.ok(JSON.parse(store.job(2).inputs).some(n=>n.id===1))
      console.log('✓ 打包应用无开发工具，加入临时外部 Codex，单个项目登记、真实协议、核对和二次发送')
      return
    }
    if (discover) {
      assert.equal(store.spaces().length,3)
      assert.equal(store.job(1).status,'proposed')
      assert.equal(store.job(1).agent,null)
      assert.equal(store.job(1).prompt,first)
      assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,0)
      assert.equal(store.one('SELECT count(*) n FROM notes').n,0)
      console.log('✓ 真实 Codex 临时历史，三项目发现、澄清、保留手选、保存同一份草稿并退出')
      return
    }
    if (stage==='recheck') {
      assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,4)
      assert.equal(store.one('SELECT count(*) n FROM notes').n,2)
      assert.deepEqual(store.many('SELECT status FROM notes ORDER BY id').map(n=>n.status),['archived','deleted'])
      assert.equal(store.job(1).feedback,'useful')
      assert.equal(store.one('SELECT count(*) n FROM note_sources').n,1)
      assert.equal(store.one('SELECT count(*) n FROM jobs').n,5)
      console.log('✓ 重启暂停变更依据，手动复核恢复召回。编辑、撤回旧摘录、归档和删除互相隔离，无额外执行')
      return
    }
    assert.deepEqual(model.calls,['read','first','second','read-plain','test-plain','plain','quota'])
    const job=id=>perform(store,'job',{id})
    assert.equal(job(1).feedback,'useful')
    assert.equal(job(1).route.instance,'codex:external')
    assert.ok(job(1).review.events.some(e=>e.action==='mcp' && e.status==='completed'))
    assert.equal(job(1).review.notes[0].evidence.path,source)
    assert.equal(job(1).review.notes[0].body,knowledge)
    assert.equal(job(2).status,'succeeded')
    assert.equal(job(2).prompt,second)
    assert.equal(job(2).space,job(1).space)
    assert.ok(JSON.parse(job(2).inputs).some(n=>n.id===1))
    assert.equal(job(3).review.notes[0].status,'saved')
    const testEvent=job(3).review.events.find(e=>e.action==='test')
    assert.equal(testEvent?.status,model.validation.status)
    assert.match(testEvent.summary,/node --test/)
    console.log('✓ 真实工具报告的 node --test 事件 · '+testEvent.status+'，与进程回执一致')
    assert.equal(job(4).status,'failed')
    assert.equal(job(4).execution.issue,'quota')
    assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,4)
    assert.equal(store.one('SELECT count(*) n FROM notes').n,2)
    assert.equal(store.one("SELECT count(*) n FROM notes WHERE scope='personal'").n,0)
    const pet=JSON.parse(readFileSync(join(testDir,'pet-m3-result.json'),'utf8'))
    assert.ok(!pet.clipped && !/图片|移动|swift|codex|example|账号/i.test(pet.text))
    const controlled=execFileSync(process.env.SPM_FIXTURE_NODE,['--test','cache.test.mjs'],{cwd:join(base,'无说明项目'),encoding:'utf8'})
    assert.match(controlled,/pass 1/)
    console.log('✓ Codex '+JSON.parse(store.job(1).plan).tool.version+' · 实际 MCP 回读、受限行段核对、知识确认、再次派发与隔离、无文档任务及失败恢复')
    console.log('✓ 回环请求顺序 '+model.calls.join(' → ')+'。无文档目录的 node --test 独立通过 1 项，未将测试结果注入回答。')
  } finally {
    model?.server.close()
    store.close()
  }
}
if (process.argv[2]==='--child') await child(process.argv[3],process.argv[4])
else if (process.argv[2]==='--beginner') await verify(process.argv[3] && resolve(process.argv[3]),true)
else await verify(process.argv[2] && resolve(process.argv[2]))
