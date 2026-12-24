import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, realpathSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { root, cli } from '../src/common.mjs'
import { Store } from '../src/store.mjs'
import { until } from '../test/fixture.mjs'
import { kitText,checkManualLinks } from './manual-links.mjs'
import { missionGuides, missionResources, onboardingGuides, onboardingResources, releaseDirectory } from './release-files.mjs'
import { verifyBundle } from './check-bundle.mjs'
import { isolation, verifyOnboarding } from './smoke-onboarding.mjs'
import { configWithFixtures, exerciseMission } from './release-mission.mjs'
import { git } from '../test/environment-fixture.mjs'

const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-release 中文 ')))
const home=join(dir,'private')
const meta=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
const dist=releaseDirectory(meta.version)
const env={HOME:dir,CFFIXED_USER_HOME:dir,LANG:'en_US.UTF-8',PATH:process.env.PATH,SHELL:'/bin/sh',DSH_HOME:join(dir,'dsh'),
  DSH_TELEMETRY_MODE:'DISABLED',SUPER_POKEMON_HOME:home,TMPDIR:dir}
const archive=join(dist,meta.name+'-'+meta.version+'.tgz')
const desktop='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const quiet=(file,args,working=dir)=>execFileSync(file,args,{cwd:working,encoding:'utf8',env,timeout:30000})

// Reproduce the guide with the extracted files and the shipped runtime.
// Leave the kit intact for the other checks, even on an assertion failure.
function verifyOrderExample(runtime) {
  const lab=mkdtempSync(join(dir,'订单练习-'))
  cpSync(join(dir,'examples/m5-orders'),lab,{recursive:true})
  const probe=`import {parseOrder} from '../backend/order.mjs'
    import {orderRequest} from './order.mjs'
    const {method,target}=orderRequest('A&B +7')
    console.log(JSON.stringify(parseOrder(method,target)))`
  const check=['--test','check-order.mjs']
  quiet(runtime,check,join(lab,'backend'))
  for (const name of ['console','mobile']) {
    const cwd=join(lab,name)
    const request=()=>JSON.parse(quiet(runtime,['--input-type=module','-e',probe],cwd))
    const config=join(cwd,'order.json')
    const rule=JSON.parse(readFileSync(config,'utf8'))
    assert.equal(rule.field,'id')
    assert.deepEqual(request(),{status:400})
    const before=spawnSync(runtime,check,{cwd,env,timeout:12000,encoding:'utf8'})
    assert.equal(before.status,1,before.stderr)
    assert.match(before.stdout,/orderId/)
    writeFileSync(config,JSON.stringify({...rule,field:'orderId'})+'\n')
    quiet(runtime,check,cwd)
    assert.deepEqual(request(),{status:200,orderId:'A&B +7'})
  }
  console.log('✓ ZIP 订单示例在包内 Node 运行，两端测试先失败，只改字段后通过，本地解析从 400 变为 200')
}

// Exercise the extracted CLI and its own daemon in a fresh, non-demo store.
// An offline stdin editor fails immediately if the copy contains local edits.
async function verifyDeliveredTask(folder,runtime) {
  const base=mkdtempSync(join(dir,'delivery-'))
  const state=join(base,'state'),source=join(base,'后端 API')
  for (const path of [state,source]) mkdirSync(path,{mode:0o700})
  const editor=[
    "const fs=require('node:fs')",
    "if(!fs.readFileSync(0,'utf8').includes('add-login') || fs.readFileSync('login.txt','utf8')!=='base' || fs.existsSync('notes.txt')) process.exit(23)",
    "fs.writeFileSync('login.txt','enabled\\n')",
    "fs.writeFileSync('tests.json',JSON.stringify({passed:2,failed:0}))",
    "console.log('done')",
  ].join('\n')
  const examples=join(existsSync(join(folder,'examples'))?folder:dir,'examples')
  const config=configWithFixtures(examples)
  config.agents.editor={bin:process.execPath,args:['-e',editor]}
  writeFileSync(join(state,'config.json'),JSON.stringify(config),{mode:0o600})
  const write=(name,data)=>writeFileSync(join(source,name),data)
  git(source,'init','-q','-b','main')
  write('login.txt','base')
  write('login.js','export const enabled = false\n')
  git(source,'add','login.txt','login.js')
  git(source,'commit','-qm','fixture')
  write('login.txt','staged')
  git(source,'add','login.txt')
  write('login.txt','draft')
  write('notes.txt','private notes')
  const index=()=>readFileSync(join(source,'.git/index'))
  const before=index()
  const entry=join(folder,'bin/super-pokemon.mjs')
  const options={cwd:base,env:{...env,SUPER_POKEMON_HOME:state}}
  const call=(...args)=>JSON.parse(execFileSync(runtime,[entry,...args],{...options,encoding:'utf8',timeout:20000}))
  call('space','add','api',source,'--agent','editor','--mode','work')
  const flags=['--space','api','--copy','worktree','--base','main','--report-path','tests.json']
  const p=call('env','preview',...flags)
  const {staged,unstaged,untracked}=p.plan.source.state
  assert.deepEqual([staged,unstaged,untracked],[1,1,1])
  const e=call('env','create',...flags,'--confirm',p.stamp,'--env-key','release-task')
  const job=call('ask','--space','api','--environment',e.id,'--run','add-login')
  assert.equal(job.status,'queued')
  const daemon=spawn(runtime,[entry,'start','--headless'],{...options,stdio:['ignore','ignore','inherit']})
  const exit=once(daemon,'exit')
  try {
    const a=await until(()=>call('artifacts','--environment',e.id)[0],20000)
    assert.equal(a.job,job.id)
    assert.ok(a.summary.complete)
    assert.equal(a.summary.reports[0].tests.passed,2)
    assert.equal(a.summary.views.cumulative.files,2)
    const patch=call('artifact','export',a.id)
    assert.equal(createHash('sha256').update(readFileSync(patch.path)).digest('hex'),a.summary.views.cumulative.sha256)
    const review=join(base,'review')
    git(source,'worktree','add','-q','--detach',review,p.plan.source.revision)
    git(review,'apply','--check','--binary','--',patch.path)
    git(source,'worktree','remove','--',review)
    call('artifact','accept',a.id)
    const preview=call('env','cleanup',e.id,'--dry-run')
    call('env','cleanup',e.id,'--confirm',preview.stamp)
    assert.ok(!existsSync(e.resources.work))
    assert.match(call('artifact','diff',a.id).text,/\+enabled/)
    const progress=call('ask','--space','api','最近项目进展怎么样？')
    assert.equal(progress.kind,'progress')
    assert.equal(progress.result.counts.completed,0)
    assert.equal(progress.result.counts.verify,1)
    assert.ok(progress.result.items[0].facts.some(f=>f.artifact===a.id && f.kind==='accepted'))
    await exerciseMission(call,examples)
    const summary=call('ask','--space','api','工作总结')
    assert.equal(summary.kind,'progress')
    assert.match(summary.result.markdown,/用户核对|最终验收/)
    assert.match(summary.result.markdown,/受控测试通过/)
    assert.match(summary.result.markdown,/独立审查通过/)
    assert.equal(readFileSync(join(source,'login.js'),'utf8'),'export const enabled = false\n')
    assert.equal(readFileSync(join(source,'login.txt'),'utf8'),'draft')
    assert.equal(readFileSync(join(source,'notes.txt'),'utf8'),'private notes')
    assert.deepEqual(index(),before)
    assert.equal(git(source,'worktree','list').split('\n').length,1)
    assert.deepEqual(call('env','orphans'),[])
    console.log('✓ 解包后的 CLI 与后台执行普通任务和 3 步示例，核对实际 Git 交接、node --test、审查、最终验收、回收与原始草稿')
  } finally {
    daemon.kill('SIGTERM')
    const timer=setTimeout(()=>daemon.kill('SIGKILL'),10000)
    try { assert.deepEqual(await exit,[0,null]) } finally { clearTimeout(timer) }
  }
}
async function verifyWorkbench(folder,runtime=process.execPath) {
  for (const bin of ['super-pokemon','spm-runner'])
    assert.equal(quiet(runtime,[join(folder,'bin',bin+'.mjs'),'--version']).trim(),meta.version)
  for(const file of [...missionResources,...onboardingResources,'src/targets.mjs','src/transport.mjs','src/process.mjs','web/targets.js',
    'bin/spm-runner.mjs','src/runner-client.mjs','src/runner-contract.mjs','src/runner-wire.mjs',
    'src/runner-service.mjs','src/runner-store.mjs','src/runner-runtime.mjs','src/runner-worker.mjs','src/runner-sync.mjs',
    'src/sessions.mjs','src/runner-sessions.mjs','src/runner-checks.mjs','web/sessions.js','web/sessions.css',
    ...readdirSync(join(root,'src')).filter(p=>/^session-.*\.mjs$/.test(p)).map(p=>'src/'+p),
    'src/environments.mjs','src/environment-schema.mjs','src/environment-cli.mjs','src/environment-demo.mjs',
    'src/environment-fs.mjs','src/environment-paths.mjs','src/environment-ledger.mjs','src/environment-worker.mjs','src/environment-policy.mjs',
    'src/environment-provider.mjs','src/worktrees.mjs','src/artifact-store.mjs','src/managed-docker.mjs',
    'src/runner-environment-admin.mjs','src/runner-environment-service.mjs','src/runner-environment-client.mjs',
    'src/runner-environment-policy.mjs','web/environments.js','web/environments.css','web/environment-choice.js','web/artifacts.js',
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
  assert.deepEqual(runner('upgrade'),{node:'test-node',instance,from:4,version:4})
  assert.deepEqual(runner('environments'),{node:'test-node',instance,environments:[]})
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
    assert.deepEqual(chat('environments'),[])
    assert.deepEqual(chat('artifacts'),[])
    const args=['--space','stream','--agent','codex','--copy','worktree']
    const authorization=chat('env','preview',...args)
    const env=chat('env','create',...args,'--confirm',authorization.stamp,'--env-key','release')
    assert.ok(env.simulated && env.available)
    const result=chat('env','collect',env.id)
    assert.equal(chat('artifact','show',result.id).environment,env.id)
    assert.ok(chat('artifact','accept',result.id).accepted)
    const remove=chat('env','cleanup',env.id,'--dry-run')
    assert.equal(chat('env','cleanup',env.id,'--confirm',remove.stamp).cleanup,'cleaned')
    assert.equal(chat('artifact','summary',result.id).id,result.id)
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
    const count=()=>store.one('SELECT count(*) n FROM jobs').n
    const before=count()
    assert.deepEqual(perform(store,'progressDemo'),['backend','console','mobile'])
    const contract=chat('ask','后端接口调整之后，移动端和运营后台是否需要同步修改？')
    assert.equal(contract.intent.type,'contract')
    assert.deepEqual(contract.intent.options.spaces.sort(),['backend','console','mobile'])
    const projects=['backend','console','mobile'].map(workspace=>({workspace,provider:workspace==='backend',
      agent:'codex',receiver:'codex',copy:'copy'}))
    const plan=perform(store,'progressPlan',{type:'contract',projects})
    assert.equal(plan.workflow.steps.length,4)
    assert.equal(count(),before)
    assert.equal(store.one('SELECT count(*) n FROM missions').n,0)
    assert.equal(perform(store,'progressQuery').counts.completed,0)
    assert.equal(perform(store,'progressReport',{share:true}).count,0)
  } finally { store.close() }
  await verifyDeliveredTask(folder,runtime)
}
try {
  quiet('shasum',['-a','256','-c','SHA256SUMS'],dist)
  quiet('tar',['-xzf',archive])
  const pkg=join(dir,'package')
  assert.ok(!quiet('tar',['-tzf',archive]).split('\n').some(p=>/\/(spm-runtime|node|runtime.json)$/.test(p)))
  if(process.platform==='darwin')
    quiet('/usr/bin/codesign',['--verify','--strict',join(pkg,'native/SuperPokemon-darwin-'+process.arch)])
  console.log('✓ 解包插件内手册、源码、示例和截图链接',checkManualLinks(pkg))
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
    const zip=join(dist,'super-pokemon-'+meta.version+'-macOS-'+process.arch+'.zip')
    const entries=quiet('/usr/bin/tar',['-tf',zip]).trim().split(/\r?\n/)
    for(const name of ['启动演示.command','安装到 dsh Desktop.command','开始使用.md']) assert.ok(entries.includes(name),name)
    assert.ok(entries.every(name=>!/(^|\/)(?:\._|__MACOSX(?:\/|$))/.test(name)),'ZIP 包含多余的 macOS 附带文件')
    quiet('/usr/bin/ditto',['-x','-k',zip,dir])
    assert.ok(readFileSync(join(dir,meta.name+'-'+meta.version+'.tgz')).equals(readFileSync(archive)))
    for(const file of ['开始使用.md','docs/product.md','docs/architecture.md','docs/guide.md','docs/memory.md','docs/development.md','安装到 dsh Desktop.command','启动演示.command']) {
      assert.ok(existsSync(join(dir,file)))
      if(file.endsWith('.command')) quiet('/bin/zsh',['-n',join(dir,file)])
    }
    console.log('✓ 解压 ZIP 内手册、源码、示例和截图链接',checkManualLinks(dir,true))
    const bundle=join(dir,'super-pokemon.app')
    const runtime=verifyBundle(bundle,env)
    assert.ok(readFileSync(join(dir,'Node-LICENSE.txt')).equals(readFileSync(join(bundle,'Contents/Resources/Node-LICENSE.txt'))))
    verifyOrderExample(runtime)
    await verifyWorkbench(join(bundle,'Contents/Resources'),runtime)
    verifyOnboarding(bundle)
    verifyOnboarding(bundle,true)
    execFileSync(process.execPath,[join(root,'scripts/smoke-discovery-ui.mjs'),bundle],{
      stdio:'inherit',env:{...process.env,SPM_ONLY_HISTORY:'',SPM_ONLY_MANUAL:'1'},
    })
    for (const key of ['CFBundleShortVersionString','CFBundleVersion'])
      assert.equal(quiet('/usr/bin/plutil',['-extract',key,'raw',join(bundle,'Contents/Info.plist')]).trim(),meta.version)
    for(const file of [...missionGuides,...onboardingGuides,'README.md','docs/environments.md','docs/artifacts.md','docs/environment-design.md','docs/verification-0.9.0.md',
      'examples/environment-config.json','examples/runner-environments.json',
      ...readdirSync(join(root,'docs','screens')).filter(p=>p.startsWith('env-')).map(p=>'docs/screens/'+p),
      'docs/sessions.md','docs/approvals.md','docs/screens/session-approval.png','docs/screens/approvals.png',
      'docs/screens/session-native-approval.png','docs/screens/session-native-file.png','docs/screens/session-native-follow-up.png',
      'docs/screens/session-node-check.png','docs/screens/session-queued.png',
      'docs/guide.md','docs/runner.md','examples/runner-policy.json','docs/screens/runner-fields.png','docs/screens/runner-stopped.png',
      'docs/screens/monitor.png','docs/screens/timeline.png','docs/screens/routing.png','docs/screens/semantic.png',
      'docs/screens/ssh-docker.png','docs/screens/unverified.png','docs/screens/verify.png']) {
      const source=readFileSync(join(root,file))
      assert.ok(readFileSync(join(pkg,file)).equals(source),file)
      const expected=file.endsWith('.md')?Buffer.from(kitText(file,source.toString())):source
      assert.ok(readFileSync(join(dir,file)).equals(expected),file)
    }
    quiet('/usr/bin/codesign',['--verify','--strict',bundle])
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
    const offline=(file,policy=isolation)=>spawnSync('/usr/bin/sandbox-exec',['-p',policy,file],{...uiOptions,
      env:{...uiOptions.env,PATH:'/usr/bin:/bin',NODE_OPTIONS:'--invalid-option-from-host',ELECTRON_RUN_AS_NODE:'1'}})
    assert.equal(offline(join(dir,'启动演示.command')).status,0)
    const demoHome=await until(()=>{
      const folder=readdirSync(dir).find(name=>name.startsWith('super-pokemon-demo-'))
      if (folder && existsSync(join(dir,folder,'state.sqlite'))) return join(dir,folder)
    },15000)
    const demo=new Store(demoHome)
    try {
      await until(()=>demo.services().desktop?.state==='已就绪',15000)
      assert.equal(demo.services().feishu?.state,'演示数据')
      assert.equal(demo.spaces().length,3)
      const demoCli=(...args)=>JSON.parse(quiet(runtime,[join(bundle,'Contents/Resources/bin/super-pokemon.mjs'),...args,'--home',demoHome]))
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
    const parent=mkdtempSync(join(dir,'只有应用 '))
    const relocated=join(parent,'超级精灵 M5.app')
    cpSync(bundle,relocated,{recursive:true})
    const sealed=isolation+'\n(deny file-write* (subpath '+JSON.stringify(relocated)+'))\n(deny file-read* '+
      [root,bundle,pkg].map(p=>'(subpath '+JSON.stringify(realpathSync(p))+')').join(' ')+')'
    const store=new Store(home)
    try {
      const launch=()=>offline(join(relocated,'Contents/MacOS/SuperPokemon'),sealed)
      assert.equal(launch().status,0)
      await until(()=>store.services().desktop?.state==='已就绪',15000)
      const first=store.services().daemon.owner
      assert.ok(first)
      assert.equal(launch().status,0)
      await until(()=>store.get('openRequested',0)>0,10000)
      assert.equal(store.services().daemon.owner,first)
      assert.equal(store.get('onboarding'),'new')
      assert.ok(!existsSync(join(dir,'Library','LaunchAgents','super-pokemon.plist')))
      assert.deepEqual(readdirSync(parent),['超级精灵 M5.app'])
      quiet('/usr/bin/codesign',['--verify','--deep','--strict',relocated])
      console.log('✓ 单独搬移应用，禁网、禁止改写包、读取源码和原包，双窗口就绪，重复启动只有一个值守进程')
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
