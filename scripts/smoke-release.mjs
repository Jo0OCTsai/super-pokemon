import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, realpathSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { root, cli } from '../src/common.mjs'
import { Store } from '../src/store.mjs'
import { until } from '../test/fixture.mjs'

const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-release 中文 ')))
const home=join(dir,'private')
const meta=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
const dist=join(root,'dist')
const env={HOME:dir,PATH:process.env.PATH,SHELL:'/bin/sh',DSH_HOME:join(dir,'dsh'),
  DSH_TELEMETRY_MODE:'DISABLED',SUPER_POKEMON_HOME:home,TMPDIR:dir}
const archive=join(dist,meta.name+'-'+meta.version+'.tgz')
const desktop='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const quiet=(file,args,working=dir)=>execFileSync(file,args,{cwd:working,encoding:'utf8',env,timeout:30000})
async function verifyWorkbench(folder) {
  for(const file of ['src/targets.mjs','src/transport.mjs','src/process.mjs','web/targets.js',
    'bin/spm-runner.mjs','src/runner-client.mjs','src/runner-contract.mjs','src/runner-wire.mjs',
    'src/runner-service.mjs','src/runner-store.mjs','src/runner-runtime.mjs','src/runner-worker.mjs','src/runner-sync.mjs',
    'src/sessions.mjs','src/runner-sessions.mjs','src/runner-checks.mjs','web/sessions.js','web/sessions.css',
    ...readdirSync(join(root,'src')).filter(p=>/^session-.*\.mjs$/.test(p)).map(p=>'src/'+p),
    'src/harness.mjs','src/protocol.mjs','src/agent-events.mjs','src/activity.mjs','web/timeline.js',
    'src/monitor.mjs','src/records.mjs','src/semantic.mjs','src/bubbles.mjs','web/bubbles.js','web/pet.js','web/pet.html',
    'web/routing.js','web/monitor.js','web/monitor.css','web/pikachu/idle.png',
    ...['idle','waiting','busy','happy','sleep','success','error'].map(name=>'web/pikachu/'+name+'.gif')]) {
    assert.ok(readFileSync(join(folder,file)).equals(readFileSync(join(root,file))),file)
  }
  const load=JSON.parse(quiet(process.execPath,[join(folder,'bin/super-pokemon.mjs'),'monitor','--home',join(dir,'monitor-check')]))
  assert.deepEqual(load,{online:false,blocked:false,paused:false,limit:2,running:[],queued:[],unverified:[],recent:[]})
  const routing=JSON.parse(quiet(process.execPath,[join(folder,'bin/super-pokemon.mjs'),'routing','status','--home',join(dir,'monitor-check')]))
  assert.deepEqual(routing,{enabled:false,agent:'codex',spaces:[]})
  const runnerHome=mkdtempSync(join(dir,'runner-'))
  const runner=(...args)=>JSON.parse(execFileSync(process.execPath,[join(folder,'bin/spm-runner.mjs'),...args],
    {cwd:dir,env:{...env,SUPER_POKEMON_RUNNER_HOME:runnerHome},encoding:'utf8',timeout:8000}))
  const {instance,targets}=runner('init','test-node')
  assert.deepEqual(targets,[])
  assert.deepEqual(runner('upgrade'),{node:'test-node',instance,from:2,version:2})
  assert.deepEqual(runner('status'),{node:'test-node',instance,limit:1,active:[]})

  // Exercise the extracted code in a fresh offline store for each package.
  const bundled=name=>import(pathToFileURL(join(folder,'src',name+'.mjs')).href)
  const {Store}=await bundled('store')
  const {seedDemo}=await bundled('demo')
  const {perform,snapshot}=await bundled('app')
  const store=new Store(mkdtempSync(join(dir,'route-check-')))
  try {
    seedDemo(store)
    const activities=perform(store,'executionEvents',{id:2,after:0})
    assert.equal(activities.simulated,true)
    assert.equal(activities.events.at(-1).type,'run_completed')
    assert.ok(activities.events.some(e=>e.type==='tool_completed'))
    assert.equal(perform(store,'job',{id:2}).attempts[0].runId,activities.runId)
    assert.equal(snapshot(store).bubble,null)
    const tone='lively', agent='codex'
    const lines=await perform(store,'generateBubbles',{tone,agent,request:'release'})
    assert.equal(perform(store,'previewBubbles',{tone,lines}).length,10)
    assert.equal(snapshot(store).bubble,null)
    perform(store,'smartBubbles',{enabled:true,tone,agent,packs:{[tone]:{agent,lines}}})
    assert.equal(snapshot(store).bubble.text,'2 个任务待确认\n'+lines.proposal)
    assert.equal(snapshot(store).jobs.length,4)
    const prompt='为首次使用的同事写一份新手入门指南'
    perform(store,'semanticRouting',{enabled:true,agent:'codex',spaces:['stream','notes']})
    const {scope}=perform(store,'suggest',{prompt,withScope:true})
    assert.deepEqual(scope.cards.map(card=>card.id).sort(),['notes','stream'])
    const {route,token}=await perform(store,'semanticSuggest',{prompt,scopeStamp:scope.stamp})
    assert.equal(route.kind,'semantic')
    assert.equal(route.space,'notes')
    const save=()=>perform(store,'propose',{prompt,space:route.space,routeToken:token})
    const job=save()
    assert.equal(job.status,'proposed')
    assert.deepEqual(perform(store,'job',{id:job.id}).route.recommendation,route)
    assert.throws(save,/失效/)
    const {claim,beginDispatch,recover}=await bundled('jobs')
    perform(store,'space',{space:{id:'remote',ssh:'dev.invalid',container:'api-dev',root:'/work',resource:'api'}})
    const data={space:'remote',prompt:'离线测试目标'}
    const preview=perform(store,'context',data)
    assert.equal(preview.space.kind,'ssh-docker')
    const {id}=perform(store,'dispatch',{...data,stamp:preview.stamp})
    beginDispatch(store,claim(store),[],'a'.repeat(64))
    recover(store)
    assert.equal(perform(store,'monitor').unverified[0].id,id)
    assert.equal(perform(store,'executionEvents',{id}).events.at(-1).type,'run_unverified')
    perform(store,'verify',{id,stopped:true})
    assert.equal(perform(store,'job',{id}).dispatch.basis,'verified')
    assert.equal(perform(store,'executionEvents',{id}).events.at(-1).type,'run_verified')
    const chat=(...args)=>JSON.parse(quiet(process.execPath,
      [join(folder,'bin/super-pokemon.mjs'),...args,'--home',store.home]))
    assert.equal((await bundled('session-spec')).sessionClientVersion,meta.version)
    assert.deepEqual(chat('sessions'),[])
    assert.deepEqual(chat('approvals'),[])
    const session=chat('session','new','--space','stream','--title','离线测试')
    assert.equal(session.simulated,true)
    const start=()=>chat('session','send',session.id,'--key','smoke-one','测试离线发送')
    assert.equal(start().kind,'prompt')
    assert.equal(start().duplicate,true)
    const turn=chat('session','show',session.id).turns[0]
    assert.equal(turn.messages[0].body,'测试离线发送')
    assert.equal(turn.status,'queued')
    assert.equal(chat('session','interrupt',session.id).status,'idle')
    chat('session','archive',session.id)
    assert.equal(chat('session','clear',session.id,'--local-only').cleared,true)
    assert.deepEqual(chat('sessions'),[])
  } finally { store.close() }
}
try {
  quiet('shasum',['-a','256','-c','SHA256SUMS'],dist)
  quiet('tar',['-xzf',archive])
  const pkg=join(dir,'package')
  await verifyWorkbench(pkg)
  assert.match(quiet(process.execPath,[join(pkg,'bin/super-pokemon.mjs'),'--help']),/spm start/)
  assert.equal(readFileSync(join(pkg,'web/pikatail.png'),'base64'),readFileSync(join(root,'web/pikatail.png'),'base64'))
  console.log('✓ 压缩包校验和、图标、桌宠素材、独立解包、智能气泡生成与保存、命令行监控与离线语义推荐、保存和防重')
  if(existsSync(desktop)) {
    const target=join(env.DSH_HOME,'profiles','desktop')
    mkdirSync(target,{recursive:true})
    const profile=join(target,'package.json')
    const initial={name:'test-desktop',private:true,version:'0.0.0',dependencies:{}}
    writeFileSync(profile,JSON.stringify(initial))
    const dsh=(...args)=>quiet(desktop,['plugin','--profile','desktop',...args])
    dsh('add','--ignore-scripts','--offline','file:'+archive)
    assert.ok(JSON.parse(readFileSync(profile,'utf8')).dependencies[meta.name])
    const installed=join(target,'node_modules',meta.name)
    assert.equal(JSON.parse(readFileSync(join(installed,'package.json'),'utf8')).version,meta.version)
    assert.match(quiet(process.execPath,[join(installed,'bin/super-pokemon.mjs'),'--help']),/spm open/)
    dsh('remove',meta.name)
    assert.equal(JSON.parse(readFileSync(profile,'utf8')).dependencies?.[meta.name],undefined)
    console.log('✓ Desktop 自带 CLI 在空白的临时 desktop 配置中成功安装和卸载插件')
  }
  if(process.platform==='darwin') {
    quiet('/bin/zsh',['-n',join(dist,'安装到 dsh Desktop.command')])
    quiet('/usr/bin/ditto',['-x','-k',join(dist,'super-pokemon-'+meta.version+'-macOS-'+process.arch+'.zip'),dir])
    assert.ok(readFileSync(join(dir,meta.name+'-'+meta.version+'.tgz')).equals(readFileSync(archive)))
    for(const file of ['开始使用.md','docs/product.md','docs/architecture.md','docs/guide.md','docs/memory.md','docs/development.md','安装到 dsh Desktop.command','启动演示.command']) {
      assert.ok(existsSync(join(dir,file)))
      if(file.endsWith('.command')) quiet('/bin/zsh',['-n',join(dir,file)])
    }
    const bundle=join(dir,'super-pokemon.app')
    await verifyWorkbench(join(bundle,'Contents/Resources'))
    for(const file of ['docs/sessions.md','docs/approvals.md','docs/screens/session-approval.png','docs/screens/approvals.png',
      'docs/screens/session-native-approval.png','docs/screens/session-native-file.png','docs/screens/session-native-follow-up.png',
      'docs/screens/session-node-check.png','docs/screens/session-queued.png',
      'docs/guide.md','docs/runner.md','examples/runner-policy.json','docs/screens/runner-fields.png','docs/screens/runner-stopped.png',
      'docs/screens/monitor.png','docs/screens/timeline.png','docs/screens/routing.png','docs/screens/semantic.png',
      'docs/screens/ssh-docker.png','docs/screens/unverified.png','docs/screens/verify.png']) {
      for(const folder of [pkg,dir]) assert.ok(readFileSync(join(folder,file)).equals(readFileSync(join(root,file))),file)
    }
    quiet('/usr/bin/codesign',['--verify','--strict',bundle])
    const exe=join(bundle,'Contents/MacOS/SuperPokemon')
    const uiOptions={env:{...env,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',CFFIXED_USER_HOME:dir},
      cwd:dir,stdio:'ignore',timeout:18000}
    if(existsSync(desktop)) {
      const installer=spawnSync(join(dir,'安装到 dsh Desktop.command'),[],{...uiOptions,stdio:'pipe',encoding:'utf8',timeout:50000})
      const pkg=join(env.DSH_HOME,'profiles/desktop/package.json')
      const installed=()=>JSON.parse(readFileSync(pkg,'utf8')).dependencies?.[meta.name]
      if(installer.status===0) {
        assert.ok(installed())
        quiet(desktop,['plugin','--profile','desktop','remove',meta.name])
        console.log('✓ 双击安装脚本在隔离配置下完成安装')
      } else {
        assert.match(installer.stderr,/完全退出/,installer.stderr)
        assert.equal(installed(),undefined)
        console.log('✓ 安装脚本检测到使用中的 Desktop，未触碰任何配置')
      }
    }
    assert.equal(spawnSync(join(dir,'启动演示.command'),[],uiOptions).status,0)
    const demoHome=await until(()=>{
      const folder=readdirSync(dir).find(name=>name.startsWith('super-pokemon-demo-'))
      if (folder && existsSync(join(dir,folder,'state.sqlite'))) return join(dir,folder)
    },15000)
    const demo=new Store(demoHome)
    try {
      await until(()=>demo.services().desktop?.state==='已就绪',15000)
      assert.equal(demo.services().feishu?.state,'演示数据')
      assert.equal(demo.spaces().length,3)
      const demoCli=(...args)=>JSON.parse(quiet(process.execPath,[join(bundle,'Contents/Resources/bin/super-pokemon.mjs'),...args,'--home',demoHome]))
      const load=demoCli('monitor')
      assert.equal(load.online,true)
      assert.deepEqual(load.recent.map(r=>r.id),[2,1])
      assert.equal(load.running.length+load.queued.length,0)
      const page=demoCli('events','2','--limit','2')
      assert.equal(page.simulated,true)
      assert.deepEqual(page.events.map(e=>e.type),['agent_completed','run_completed'])
      const draft=demoCli('job','4')
      assert.equal(draft.route.recommendation.space,'stream')
      assert.equal(draft.status,'proposed')
      assert.equal(draft.execution,null)
      const session=demoCli('session','new','--space','stream','演示审批')
      assert.equal(session.simulated,true)
      const approval=await until(()=>demo.one("SELECT id FROM session_requests WHERE status='pending'"),9000)
      const request=demoCli('approval','show',approval.id)
      assert.equal(request.valid,true)
      assert.equal(request.simulated,true)
      assert.equal(request.sessionId,session.id)
      assert.equal(demoCli('approval','deny',approval.id).decision,'deny')
      await until(()=>demo.job(request.jobId).status==='succeeded',8000)
      const end=demoCli('session','show',session.id)
      assert.match(end.turns[0].messages.at(-1).body,/已跳过修改/)
      assert.equal(end.turns[0].requests[0].deliveryStatus,'written')
      console.log('✓ 安装包内的应用和独立 CLI 同步演示审批，不连接真实 Agent')
    } finally {
      if (demo.services().daemon?.owner) demo.set('stopRequested',demo.services().daemon.owner)
      demo.close()
      await until(()=>!existsSync(demoHome),8000)
    }
    assert.equal(existsSync(join(home,'state.sqlite')),false)
    console.log('✓ 演示脚本在独立临时资料库运行，退出后清理完毕')
    const store=new Store(home)
    try {
      const launch=()=>spawnSync(exe,[],uiOptions)
      assert.equal(launch().status,0)
      await until(()=>store.services().desktop?.state==='已就绪',15000)
      const first=store.services().daemon.owner
      assert.ok(first)
      assert.equal(launch().status,0)
      await until(()=>store.get('openRequested',0)>0,10000)
      assert.equal(store.services().daemon.owner,first)
      console.log('✓ ZIP 内应用签名、精简 PATH 下的启动、双窗口就绪、重复启动只有一个值守进程')
    } finally {
      if(store.services().daemon?.owner) {
        quiet(process.execPath,[cli,'stop'])
        await until(()=>store.services().daemon?.state==='已停止',8000)
      }
      store.close()
    }
    console.log('✓ 独立应用收到退出请求后停止，未改动登录项')
  }
} finally { rmSync(dir,{recursive:true,force:true}) }
