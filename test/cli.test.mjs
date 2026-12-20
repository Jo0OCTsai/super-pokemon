import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cli, defaults } from '../src/common.mjs'
import { Store } from '../src/store.mjs'
import { plist } from '../src/service.mjs'
import { fixture, until } from './fixture.mjs'

test('CLI 按设置调用语义路由，指定目标、目录、强规则和仅规则模式不会触发调用', {skip:process.platform==='win32'}, t=>{
  const {root,home,local}=fixture(t)
  // searchPath puts the directory of Node first. Never run a real client here.
  const agent=['codex','qoder','claude','pi','dsh'].find(id=>!existsSync(join(dirname(process.execPath),id)))
  if (!agent) return t.skip('Node 目录已安装全部标准输入适配器')
  const api=local('api',{keywords:'分页',summary:'检索服务'})
  local('guide',{summary:'维护产品文档',agent:'claude'})
  const env={PATH:[root,dirname(process.execPath),'/usr/bin','/bin'].join(delimiter),HOME:root,SUPER_POKEMON_HOME:home,TMPDIR:root}
  const calls=join(root,'calls')
  writeFileSync(join(root,agent),[
    '#!/usr/bin/env node',
    "const {appendFileSync,readFileSync}=require('node:fs')",
    "const data=JSON.parse(readFileSync(0,'utf8').trim().split('\\n').at(-1))",
    "if(process.env.SUPER_POKEMON_WORKER!=='1'||data.workspaces.length!==2||process.env.SUPER_POKEMON_HOME) process.exit(3)",
    "appendFileSync(process.env.HOME+'/calls',process.cwd()+'\\n')",
    "if(data.task==='超时示例') setInterval(()=>{},1000)",
    "else if(data.task==='错误示例') console.log('invalid model data')",
    "else console.log(JSON.stringify({space:'guide',confidence:0.9,reason:'说明材料归属产品文档'}))",
  ].join('\n'),{mode:0o700})
  const run=(args,expected=0,cwd=root)=>{
    const r=spawnSync(process.execPath,[cli,...args],{cwd,env,encoding:'utf8',timeout:5000})
    assert.equal(r.status,expected,r.stderr)
    return expected?r.stderr:JSON.parse(r.stdout)
  }
  const prompt='做一份上手指南'
  assert.equal(run(['routing']).enabled,false)
  assert.equal(run(['suggest',prompt]).space,null)
  const options=run(['routing','enable','--space','api,guide','--agent',agent])
  assert.deepEqual(run(['routing','status']),options)
  assert.deepEqual(run(['doctor']).semanticRouting,options)
  assert.equal(run(['suggest',prompt,'--rules-only']).space,null)
  assert.equal(run(['suggest',prompt],0,api.root).space,'api')
  assert.equal(run(['suggest','检查分页']).kind,'rules')
  assert.equal(run(['suggest',prompt,'--space','api']).kind,'direct')
  assert.match(run(['ask',prompt,'--run'],1),/明确指定/)
  assert.match(run(['ask','token=test-value'],1),/敏感信息/)
  assert.equal(run(['ask',prompt,'--space','api']).space,'api')
  assert.equal(run(['ask',prompt,'--rules-only']).space,null)
  assert.equal(existsSync(calls),false)
  const suggestion=run(['suggest',prompt])
  assert.equal(suggestion.kind,'semantic')
  assert.equal(suggestion.space,'guide')
  assert.equal(suggestion.agent,'claude')
  assert.equal(run(['jobs']).length,2)
  const job=run(['ask',prompt,'--agent','pi'])
  assert.equal(job.space,'guide')
  assert.equal(job.agent,'pi')
  assert.equal(job.status,'proposed')
  assert.deepEqual(run(['job',String(job.id)]).route.recommendation,suggestion)
  const bad=run(['ask','错误示例'])
  assert.equal(bad.space,null)
  assert.equal(bad.status,'proposed')
  assert.equal(run(['job',String(bad.id)]).route.recommendation.code,'invalid')
  assert.equal(run(['approve',String(bad.id),'--space','api']).status,'queued')
  const config=join(home,'config.json')
  writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),timeoutSeconds:1}))
  assert.equal(run(['suggest','超时示例']).code,'timeout')
  assert.equal(run(['routing','disable']).enabled,false)
  assert.equal(run(['suggest',prompt]).kind,'rules')
  const directories=readFileSync(calls,'utf8').trim().split('\n')
  assert.equal(directories.length,4)
  assert.ok(directories.every(path=>path.includes('super-pokemon-route-') && !existsSync(path)))
})

test('CLI 和独立后台闭环，收到提议、确认、执行、审核与再次利用经验', {timeout:20000},async()=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-cli-')))
  const home=join(dir,'settings'), space=join(dir,'项目 a')
  const env={PATH:process.env.PATH,HOME:dir,SUPER_POKEMON_HOME:home,TMPDIR:dir,EXTRA_PRIVATE:'not for agent'}
  const run=(args,input='',expected=0)=>{
    const res=spawnSync(process.execPath,[cli,...args],{cwd:dir,env,input,encoding:'utf8',timeout:3000})
    assert.equal(res.status,expected,res.stderr)
    try { return JSON.parse(res.stdout) } catch {return res.stdout}
  }
  let processHandle,onExit,store,err=''
  try {
    mkdirSync(space)
    writeFileSync(join(space,'README.md'),'# 溪流\n\n首页缓存有效期。')
    const helper=join(dir,'fixture.mjs')
    writeFileSync(helper,[
      "import {readFileSync} from 'node:fs'",
      "const text=readFileSync(0,'utf8')",
      "if(process.env.SUPER_POKEMON_WORKER!=='1'||process.env.SUPER_POKEMON_HOME||process.env.EXTRA_PRIVATE)process.exit(3)",
      "if(!text.includes('首页缓存有效期')||!process.cwd().endsWith('项目 a'))process.exit(4)",
      "console.log(text.includes('二次检查')&&text.includes('首次审核意见')?'复用成功':'初次回答')",
      "console.log('SUPER_POKEMON_NOTE '+JSON.stringify({kind:'knowledge',body:'首页缓存必须复查首次审核意见'}))",
    ].join('\n'))
    const init=run(['init'])
    writeFileSync(init.config,JSON.stringify({...defaults(),agents:{fixture:{bin:process.execPath,args:[helper]}}}))
    assert.equal(run(['inspect',space]).summary,'溪流')
    run(['space','add','api',space,'--agent','fixture','--keywords','缓存'])
    assert.equal(run(['suggest','检查首页缓存']).space,'api')
    run(['ask','未指定目标','--run'],'',1)
    assert.equal(run(['jobs']).length,0)
    const key='demo-1', input=JSON.stringify({key,title:'本地消息',body:'检查缓存',task:{prompt:'检查首页缓存'}})
    const p=run(['ingest','fixture'],input)
    assert.equal(p.status,'proposed')
    assert.equal(run(['ingest','fixture'],input),null)
    run(['pause'])
    processHandle=spawn(process.execPath,[cli,'start','--headless'],{cwd:dir,env,stdio:['ignore','ignore','pipe']})
    onExit=once(processHandle,'exit')
    processHandle.stderr.on('data',s=>{err+=s})
    store=new Store(home)
    await until(()=>store.services().daemon?.owner)
    assert.ok(run(['status']).running)
    assert.match(run(['start','--headless']),/已有值守/)
    assert.equal(run(['approve','1']).status,'queued')
    assert.equal(store.job(p.id).status,'queued')
    const load=run(['monitor'])
    assert.ok(load.online && load.paused)
    assert.equal(load.limit,2)
    assert.equal(load.queued[0].reasons[0].code,'paused')
    assert.equal(load.running.length,0)
    assert.doesNotMatch(JSON.stringify(load),/fixture\.mjs|项目 a|首次审核意见/)
    const queued=run(['job','1'])
    assert.equal(queued.route.recommendation.space,'api')
    assert.ok(queued.route.recommendation.score>=12)
    assert.equal(queued.execution.queued,load.queued[0].queued)
    run(['resume'])
    await until(()=>store.job(1).status==='succeeded')
    assert.equal(run(['job','1']).result,'初次回答')
    assert.equal(run(['notes'])[0].status,'pending')
    assert.doesNotMatch(JSON.stringify(run(['preview','api','首页缓存'])),/首次审核意见/)
    run(['review','1','save'])
    run(['feedback','1','useful'])
    assert.match(JSON.stringify(run(['preview','api','首页缓存'])),/首次审核意见/)
    run(['ask','首页缓存二次检查','--space','api','--run'])
    await until(()=>store.job(2).status==='succeeded')
    assert.equal(store.job(2).result,'复用成功')
    assert.equal(run(['notes']).length,1)
    assert.equal(run(['notes'])[0].hits,1)
    processHandle.kill('SIGTERM')
    assert.equal((await onExit)[0],0,err)
    assert.equal(run(['status']).running,false)
    assert.equal(run(['monitor']).recent.length,2)
    assert.equal(run(['job','1']).execution.finished,run(['monitor']).recent.find(r=>r.id===1).finished)
    writeFileSync(init.config,'invalid SECRET=localtext')
    const bad=run(['monitor'])
    assert.equal(bad.blocked,true)
    assert.equal(bad.limit,null)
    assert.doesNotMatch(JSON.stringify(bad),/localtext/)
    run(['approve','1'],'',1)
    assert.match(readFileSync(join(init.vault,'工作区','api','概览.md'),'utf8'),/首页缓存二次检查/)
    assert.equal(err,'')
  } finally {
    if(processHandle && processHandle.exitCode===null && !processHandle.signalCode) { processHandle.kill('SIGKILL');await onExit }
    store?.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
test('LaunchAgent 配置通过语法检测，默认不安装', {skip:process.platform!=='darwin'},t=>{
  const {store}=fixture(t)
  const content=plist(store,true)
  assert.ok(content.includes(store.home))
  assert.ok(content.includes(cli))
  assert.match(content,/--headless/)
  assert.doesNotMatch(content,/API_KEY|SECRET/)
  const checked=spawnSync('/usr/bin/plutil',['-lint','-'],{encoding:'utf8',input:content})
  assert.equal(checked.status,0,checked.stderr)
})

test('登录项在隔离的用户目录中写入和移除，拒绝覆盖他人的配置或演示库', {skip:process.platform!=='darwin'},async t=>{
  const {loginStatus,setLogin}=await import('../src/login.mjs')
  const {store,root}=fixture(t)
  const tempHome=join(root,'demo & isolated')
  assert.equal(loginStatus(store,tempHome).enabled,false)
  const status=setLogin(store,true,tempHome)
  assert.equal(status.enabled,true)
  assert.match(readFileSync(status.path,'utf8'),/<key>RunAtLoad<\/key><true\/>/)
  assert.equal(setLogin(store,false,tempHome).enabled,false)
  writeFileSync(status.path,'existing user data')
  assert.throws(()=>setLogin(store,true,tempHome),/其他配置/)
  assert.throws(()=>setLogin(store,false,tempHome),/其他配置/)
  assert.equal(readFileSync(status.path,'utf8'),'existing user data')
  store.demo=true
  assert.equal(loginStatus(store,tempHome).supported,false)
  assert.throws(()=>setLogin(store,true,tempHome),/正式工作台/)
})
