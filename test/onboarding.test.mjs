import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli } from '../src/common.mjs'
import { fixture } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { addProject, inspectProject, onboarding, prepareOnboarding, toolChoices } from '../src/onboarding.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { approve } from '../src/jobs.mjs'

test('首次启动 · 首帧前保留首次状态，跳过、完成和桌宠偏好可跨进程恢复', t=>{
  const {store,home}=fixture(t)
  prepareOnboarding(store)
  store.service('desktop','正在启动')
  assert.equal(snapshot(store).onboarding.show,true)
  assert.equal(snapshot(store).practiceTips,true)
  assert.throws(()=>perform(store,'practiceTips',{on:'false'}),/提醒/)
  assert.throws(()=>perform(store,'onboarding',{status:'done'}),/引导状态/)
  perform(store,'practiceTips',{on:false})
  perform(store,'onboarding',{status:'skipped'})
  const second=new Store(home)
  try {
    prepareOnboarding(second)
    const s=snapshot(second)
    assert.equal(s.onboarding.show,false)
    assert.equal(s.practiceTips,false)
    assert.ok(s.onboarding.tools.length>=6)
    perform(second,'onboarding',{status:'completed'})
  } finally { second.close() }
  assert.equal(store.get('onboarding'),'completed')
  assert.equal(snapshot(store).onboarding.show,false)
})

test('首次启动 · 1.0.0 已开过工作台、已有资料或独立演示均直达原工作台', t=>{
  const {store,local,root}=fixture(t)
  store.service('desktop','已停止')
  prepareOnboarding(store)
  assert.equal(store.get('onboarding'),null)
  assert.equal(snapshot(store).onboarding.show,false)
  store.run("DELETE FROM services WHERE id='desktop'")
  store.demo=true
  assert.equal(snapshot(store).onboarding.show,false)
  assert.throws(()=>inspectProject(store,root),/演示/)
  store.demo=false
  const project=local('old',{mode:'work',personal:true,agent:'pi',summary:'旧项目'})
  prepareOnboarding(store)
  assert.equal(snapshot(store).onboarding.show,false)
  assert.deepEqual(store.space('old'),project)
  assert.equal(store.one('PRAGMA user_version').user_version,8)
})

test('首次启动 · 优先展示主动提供的目录，其次是检测结果，未找到时进入新手介绍', t=>{
  const {store,root}=fixture(t)
  const agents={codex:{path:null},pi:{path:join(root,'pi'),custom:true}}
  assert.equal(onboarding(store,{},false,null).recommended,'learn')
  assert.equal(onboarding(store,agents,false,null).recommended,'tools')
  store.set('directoryHint',{path:root,until:Date.now()+60000})
  assert.equal(snapshot(store).onboarding.recommended,'project')
  assert.equal(store.spaces().length,0)
  const tools=toolChoices(agents)
  assert.deepEqual(tools.map(t=>[t.id,t.detected]),[['pi',true],['codex',false]])
  assert.ok(tools.every(t=>t.account==='unverified' && t.execution==='unverified'))
})

test('首次启动 · 工具检测仅检查程序，不执行工具或读取凭据', t=>{
  const {store,root}=fixture(t)
  const bin=join(root,'test-tool'),marker=join(root,'marker')
  const inspect=()=>perform(store,'localTools').find(t=>t.id==='private-tool')
  store.config.agents['private-tool']={bin,args:['do-not-return-this']}
  assert.equal(inspect().detected,false)
  writeFileSync(bin,'#!/bin/sh\ntouch "' + marker + '"\n',{mode:0o700})
  assert.deepEqual(inspect(),{id:'private-tool',custom:true,path:bin,detected:true,version:null,account:'unverified',execution:'unverified'})
  assert.equal(existsSync(marker),false)
})

test('项目入口 · 用户指定文件夹才预览，确认后添加，识别真实路径和同名项目', t=>{
  const {store,root,home}=fixture(t)
  const path=join(root,'a','我的项目'),other=join(root,'b','我的项目'),alias=join(root,'别名')
  for (const dir of [path,other]) mkdirSync(dir,{recursive:true})
  symlinkSync(path,alias)
  writeFileSync(join(path,'README.md'),'# 天气查询\n\n托管城市站。')
  writeFileSync(join(path,'package.json'),'{}')
  writeFileSync(join(path,'.env'),'hidden')
  symlinkSync(join(path,'.env'),join(path,'AGENTS.md'))
  for (const folder of [home,root,join(root,'missing'),join(path,'.env'),'relative'])
    assert.throws(()=>inspectProject(store,folder))
  const look=perform(store,'inspectProject',{path:alias})
  assert.deepEqual(look.refs,['README.md'])
  assert.deepEqual(look.markers,['package.json'])
  assert.equal(look.root,path)
  assert.equal(look.summary,'天气查询')
  assert.equal(store.spaces().length,0)
  store.set('directoryHint',{path})
  const a=perform(store,'addProject',{path:alias,stamp:look.stamp,label:'天气',summary:'查城市天气',mode:'work',personal:true,refs:['.env']})
  assert.equal(a.root,path)
  assert.deepEqual([a.label,a.summary,a.mode,a.personal,a.refs],['天气','查城市天气','plan',false,['README.md']])
  assert.equal(store.get('directoryHint'),null)
  assert.equal(inspectProject(store,alias).existing.id,a.id)
  assert.throws(()=>addProject(store,{path,stamp:look.stamp}),/重新预览/)
  const b=addProject(store,{path:other,stamp:inspectProject(store,other).stamp})
  assert.equal(b.summary,'')
  assert.deepEqual(b.refs,[])
  assert.notEqual(a.id,b.id)
  assert.deepEqual(readdirSync(other),[])
})

test('项目入口 · 内容提示、目录身份发生变化或没有预览时拒绝登记', t=>{
  const {store,root}=fixture(t)
  const path=join(root,'app')
  mkdirSync(path)
  const old=inspectProject(store,path)
  assert.throws(()=>addProject(store,{path}),/重新预览/)
  writeFileSync(join(path,'README.md'),'# 已更改')
  assert.throws(()=>addProject(store,{path,stamp:old.stamp}),/重新预览/)
  renameSync(path,path+'-old')
  mkdirSync(path)
  assert.throws(()=>addProject(store,{path,stamp:old.stamp}),/重新预览/)
  assert.equal(store.spaces().length,0)
})

test('项目草稿 · 不选工具仍能预览和保存，真实权限与个人资料不被继承或擅自修改', t=>{
  const {store,local,note,home}=fixture(t)
  const project=local('a',{agent:'pi'},{'README.md':'# 飞行日志\n航班延误时推送提醒。'})
  note('personal','航班延误时改签的私人资料')
  const input={space:project.id,prompt:'帮我找找航班延误提醒的实现。'}
  const preview=perform(store,'projectPreview',input)
  assert.equal(preview.agent,null)
  assert.equal(preview.agentInfo,null)
  assert.equal(preview.route.agent,null)
  assert.deepEqual(preview.references,['README.md'])
  assert.doesNotMatch(JSON.stringify(preview),/私人资料/)
  assert.equal(store.one('SELECT COUNT(*) n FROM jobs').n,0)
  assert.throws(()=>perform(store,'projectDraft',{...input,agent:'pi',stamp:preview.stamp}),/重新预览/)
  const job=perform(store,'projectDraft',{...input,stamp:preview.stamp,mode:'work',run:true,environment:'ignored'})
  assert.deepEqual([job.status,job.agent,job.environment],['proposed',null,null])
  const second=new Store(home)
  try {
    const current=perform(second,'job',{id:job.id})
    assert.equal(current.route.initial.agent,null)
    assert.equal(current.prompt,input.prompt)
    const draft={id:job.id,...input}
    const context=perform(second,'context',draft)
    assert.equal(context.agent,null)
    assert.throws(()=>perform(second,'dispatch',{...draft,stamp:context.stamp}),/选择 AI 工具/)
    assert.throws(()=>approve(second,job.id),/选择 AI 工具/)
    const refused=spawnSync(process.execPath,[cli,'approve',String(job.id),'--home',home],
      {cwd:home,env:{HOME:home,PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:10000})
    assert.equal(refused.status,1)
    assert.match(refused.stderr,/选择 AI 工具/)
    saveSpace(second,{id:'other',ssh:'dev',root:'/srv/other'})
    assert.throws(()=>perform(second,'dispatch',{...draft,space:'other',stamp:context.stamp}),/选择 AI 工具/)
    const selected=perform(second,'context',{...draft,agent:'codex'})
    assert.equal(selected.agent,'codex')
    assert.notEqual(context.stamp,selected.stamp)
    assert.throws(()=>perform(second,'dispatch',{...draft,agent:'codex',stamp:context.stamp}),/预览/)
    assert.equal(second.one('SELECT count(*) n FROM execution_records').n,0)
    assert.equal(second.job(job.id).plan,null)
    assert.equal(second.job(job.id).status,'proposed')
    assert.deepEqual(second.space('a'),project)
    assert.equal(readFileSync(join(project.root,'README.md'),'utf8'),'# 飞行日志\n航班延误时推送提醒。')
  } finally { second.close() }
})

test('项目草稿 · 任务、权限、目标变化需重做预览，不接受空白、凭据或远程目标', t=>{
  const {store,local}=fixture(t)
  const project=local('a',{agent:'pi'})
  const input={space:'a',agent:'codex',prompt:'检查项目入口'}
  const {stamp}=perform(store,'projectPreview',input)
  assert.throws(()=>perform(store,'projectDraft',{...input,prompt:'替换任务',stamp}),/重新预览/)
  assert.throws(()=>perform(store,'projectPreview',{...input,prompt:'token=secret'}),/敏感/)
  assert.throws(()=>perform(store,'projectPreview',{...input,agent:'invalid'}),/Agent/)
  saveSpace(store,{...project,mode:'work'},true)
  assert.throws(()=>perform(store,'projectDraft',{...input,stamp}),/重新预览/)
  saveSpace(store,{id:'remote',ssh:'dev',root:'/srv/repo'})
  assert.throws(()=>perform(store,'projectPreview',{...input,space:'remote'}),/本地项目/)
  const empty={...input,prompt:' '}
  assert.throws(()=>perform(store,'projectDraft',{...empty,stamp:perform(store,'projectPreview',empty).stamp}),/任务字数/)
  const job=perform(store,'projectDraft',{...input,stamp:perform(store,'projectPreview',input).stamp})
  assert.deepEqual([job.agent,job.status,store.space('a').agent],['codex','proposed','pi'])
  assert.equal(store.job(job.id).plan,null)
})
