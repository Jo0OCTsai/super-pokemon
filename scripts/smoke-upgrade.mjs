// Rehearse an in-place 1.0.0 upgrade without reading the user's data.
// By default cover all earlier kits. Optionally pass two bundles. Only temporary
// profiles and files are created, and both bundles are read-only inputs.
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { until } from '../test/fixture.mjs'
import { isolation } from './smoke-onboarding.mjs'
import { releaseDirectory } from './release-files.mjs'
import { root } from '../src/common.mjs'

if (process.argv.length===2) {
  const current=join(releaseDirectory('1.0.0'),'super-pokemon.app')
  for (const kit of ['1.0.0','1.0.0-m1','1.0.0-m2a','1.0.0-m2a-r2','1.0.0-m2b','1.0.0-m3','1.0.0-m4']) {
    console.log('核对 '+kit)
    execFileSync(process.execPath,[process.argv[1],join(root,'dist',kit,'super-pokemon.app'),current],{stdio:'inherit'})
  }
  process.exit(0)
}
const [prior,updated]=process.argv.slice(2).map(p=>realpathSync(resolve(p)))
assert.ok(prior && updated && prior!==updated,'请指定旧版 1.0.0 应用，以及 M5 应用的两个不同路径')
const resources=bundle=>join(bundle,'Contents/Resources')
const load=(bundle,module)=>import(pathToFileURL(join(resources(bundle),'src',module+'.mjs')))
for(const bundle of [prior,updated]) {
  execFileSync('/usr/bin/codesign',['--verify','--strict','--deep',bundle])
  assert.equal(JSON.parse(readFileSync(join(resources(bundle),'package.json'),'utf8')).version,'1.0.0')
}
const m1=existsSync(join(resources(prior),'src/onboarding.mjs'))
const m2a=existsSync(join(resources(prior),'src/tools.mjs'))
const m2b=existsSync(join(resources(prior),'src/discovery.mjs'))
const m3=existsSync(join(resources(prior),'src/evidence.mjs'))
const m4=existsSync(join(resources(prior),'src/harness-policy.mjs'))
assert.ok(!existsSync(join(resources(prior),'src/progress.mjs')) && existsSync(join(resources(updated),'src/progress.mjs')))
const base=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-upgrade-')))
const home=join(base,'profile'),project=join(base,'已有项目')
const env={HOME:base,CFFIXED_USER_HOME:base,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',SUPER_POKEMON_HOME:home,TMPDIR:base}
const startup=join(updated,'Contents/MacOS/SuperPokemon')
try {
  const {Store:Baseline}=await load(prior,'store')
  const {saveSpace}=await load(prior,'spaces')
  const {submit}=await load(prior,'jobs')
  const {sessionEvent}=await load(prior,'events')
  const {newSession}=await load(prior,'sessions')
  const {createMission,saveWorkflow,missionAction}=await load(prior,'missions')
  const {missionRow,versionRow}=await load(prior,'mission-ledger')
  const {proposeNote,reviewNote}=await load(prior,'memory')
  Object.assign(process.env,env,{PATH:base+':'+env.PATH})
  writeFileSync(join(base,'pi'),'#!/bin/sh\nexit 42\n',{mode:0o700})
  mkdirSync(project)
  writeFileSync(join(project,'README.md'),'# 订单查询')
  const old=new Baseline(home)
  const rows=store=>Object.fromEntries(['spaces','jobs','job_routes','notes','sessions','execution_records',
    'managed_sessions','session_turns','session_requests','session_messages','runner_keys',
    'missions','workflow_revisions','authorization_records'].map(table=>
    [table,store.many('SELECT * FROM '+table).map(row=>({...row}))]))
  let expected,priorPolicy
  try {
    saveSpace(old,{id:'api',label:'旧项目',agent:'pi',mode:'work',personal:true,root:project,keywords:'保留旧资料'})
    sessionEvent(old,{id:'history',header:{cwd:project}},{seq:1,type:'turn/end',data:{reason:{kind:'completed'}}})
    newSession(old,{space:'api',agent:'pi',title:'升级前绑定的会话'})
    const {id}=createMission(old,{goal:'核对订单',acceptance:['人工确认'],scope:{spaces:['api'],agents:['pi']}})
    await saveWorkflow(old,id,{generation:0,workflow:{title:'待确认',summary:'本机核对',steps:[
      {kind:'approval',id:'review',title:'核对订单',dependsOn:[],prompt:'请核对',acceptance:['已确认']}]}})
    const mission=missionRow(old,id)
    missionAction(old,id,'approve',{generation:mission.generation,revision:mission.revision,seal:versionRow(old,mission).seal})
    reviewNote(old,proposeNote(old,{scope:'personal',kind:'memory',body:'使用中文列出验收步骤。'}).id,'save')
    reviewNote(old,proposeNote(old,{scope:'api',kind:'knowledge',body:'订单列表沿用游标分页。'}).id,'save')
    submit(old,{space:'api',agent:'claude',prompt:'检查订单查询的分页处理。'})
    if (m1) {
      const {perform}=await load(prior,'app')
      const input={space:'api',prompt:'未选择 AI 工具的草稿'}
      perform(old,'projectDraft',{...input,stamp:perform(old,'projectPreview',input).stamp})
      assert.equal(old.job(2).agent,null)
      if (m4) {
        const p=perform(old,'harnessPolicy',{space:'api'})
        perform(old,'saveHarnessPolicy',{space:'api',stamp:p.stamp,confirm:true,preference:'pi:external',
          policy:{...p.policy,mode:'fixed',preferred:'pi:external',history:false,excluded:['codex:external']}})
        priorPolicy=perform(old,'harnessPolicy',{space:'api'})
      }
    }
    old.set('nickname','风铃')
    if (m2a) old.set('toolTips',false)
    old.set('paused',true)
    old.service('desktop','已停止')
    expected=rows(old)
    for (const name of ['sessions','managed_sessions','authorization_records']) assert.equal(expected[name].length,1)
  } finally { old.close() }

  const {Store}=await load(updated,'store')
  const {snapshot,perform}=await load(updated,'app')
  // Start through the native launcher before opening the upgraded database.
  const launch=spawnSync('/usr/bin/sandbox-exec',['-p',isolation,startup],{env,stdio:'ignore',cwd:base,timeout:15000})
  assert.equal(launch.status,0)
  const store=new Store(home)
  try {
    await until(()=>store.services().desktop?.state==='已就绪',20000)
    assert.equal(store.one('PRAGMA user_version').user_version,8)
    const state=snapshot(store)
    assert.equal(state.onboarding.show,false)
    assert.equal(state.nickname,'风铃')
    assert.equal(state.paused,true)
    assert.equal(state.spaces[0].agent,'pi')
    if (m4) {
      assert.deepEqual(perform(store,'harnessPolicy',{space:'api'}),priorPolicy)
      assert.equal(state.spaces[0].harness.mode,'fixed')
      assert.equal(state.harnessPreference,'pi:external')
    } else {
      assert.equal(state.spaces[0].harness.mode,'legacy')
      assert.equal(perform(store,'harnessPolicy',{space:'api'}).policy.revision,0)
      assert.ok(!store.get('harness.project.api'))
    }
    const overview=perform(store,'progressQuery',{scope:'selected',spaces:['api']})
    assert.equal(overview.counts.completed,0)
    assert.equal(overview.counts.confirm,m1?3:2)
    assert.ok(overview.items.some(i=>i.kind==='note'))
    assert.ok(overview.items.some(i=>i.kind==='mission' && i.status==='approved'))
    assert.doesNotMatch(perform(store,'progressReport',{share:true}).markdown,/订单|游标|api|风铃|未选择 AI 工具的草稿|history|旧项目/)
    assert.equal(store.one('SELECT count(*) n FROM progress_choices').n,0)
    assert.equal(store.one('SELECT count(*) n FROM progress_confirmations').n,0)
    assert.equal(store.one('SELECT count(*) n FROM progress_edits').n,0)
    const job=perform(store,'job',{id:1})
    assert.equal(job.agent,'claude')
    assert.equal(job.status,'proposed')
    assert.equal(job.route.recommendation.agent,'claude')
    assert.deepEqual(rows(store),expected)
    if (m2a) assert.equal(state.toolTips,false)
    const {session}=perform(store,'discoveryOpen')
    const {operation}=perform(store,'discoveryStart',{session,type:'choose',paths:[project,project]})
    const list=await until(()=>perform(store,'discoveryStatus',{session,operation}).rows)
    assert.equal(list.length,1)
    assert.equal(list[0].existing,'api')
    const items=perform(store,'discoveryPreview',{session,ids:[list[0].id]})
    assert.equal(items[0].existing.keywords,'保留旧资料')
    assert.ok(perform(store,'discoveryCommit',{session,items,confirm:true})[0].error)
    await perform(store,'discoveryClear',{session})
    await perform(store,'discoveryClose',{session})
    assert.deepEqual(rows(store),expected)
    assert.equal(readFileSync(join(project,'README.md'),'utf8'),'# 订单查询')
    assert.equal(store.one('PRAGMA quick_check').quick_check,'ok')
    console.log('✓ '+(m4?'M4':m3?'M3':m2b?'M2B':m2a?'M2A':m1?'M1':'原版 1.0.0')+' 资料库直接启动 M5，进展查询、重新发现、重复提交和清除后，项目、会话、授权、知识、草稿、路由、暂停和偏好保持不变')
  } finally {
    if(store.services().daemon?.owner) {
      store.set('stopRequested',store.services().daemon.owner)
      await until(()=>store.services().daemon?.state==='已停止',10000)
    }
    store.close()
  }
} finally { rmSync(base,{recursive:true,force:true}) }
