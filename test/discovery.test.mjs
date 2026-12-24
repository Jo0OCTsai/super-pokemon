import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { fixture, until } from './fixture.mjs'
import { project } from './environment-fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { newSession } from '../src/sessions.mjs'
import { submit } from '../src/jobs.mjs'
import { discoverFiles, limits } from '../src/discovery-files.mjs'
import { discoverInWorker } from '../src/discovery-worker.mjs'

function setup(t,f=fixture(t)) {
  const {root,store}=f
  const old={...process.env}
  t.after(()=>{
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(old,key)) delete process.env[key]
    Object.assign(process.env,old)
  })
  for (const key of Object.keys(process.env)) if (/^(DSH_|PI_|CODEX_|SUPER_POKEMON_|CLAUDE_|SPM_CLAUDE_)/.test(key)) delete process.env[key]
  process.env.HOME=root
  process.env.PATH=root+':/usr/bin:/bin'
  // A system ZCode.app otherwise participates even with an empty PATH.
  store.config.agents.zcode={bin:join(root,'missing-zcode'),args:[]}
  const dir=(name,files={})=>{
    const path=join(root,name)
    mkdirSync(path,{recursive:true})
    for (const [ref,body] of Object.entries(files)) writeFileSync(join(path,ref),body)
    return path
  }
  const open=()=>perform(store,'discoveryOpen')
  const client=open()
  const api=(action,data={})=>perform(store,'discovery'+action,{session:client.session,...data})
  const run=async(type,input)=>{
    const {operation}=api('Start',{type,...input})
    return until(()=>{const value=api('Status',{operation});return !value.active && value})
  }
  const preview=rows=>api('Preview',{ids:rows.map(r=>r.id)})
  const commit=items=>api('Commit',{confirm:true,items})
  return {...f,api,run,dir,preview,commit,open,client}
}

test('发现 C/D · 全手动多选、拖入、粘贴、插件目录，共用真实身份并按来源撤回',async t=>{
  const {store,dir,root,run,api,client}=setup(t)
  assert.deepEqual(client.sources,[])
  const a=dir('开发 区/产品'),b=dir('另一处/产品'),alias=join(root,'快捷方式')
  symlinkSync(a,alias)
  assert.throws(()=>api('Start',{type:'history',sources:[]}),/允许/)
  assert.throws(()=>api('Start',{type:'choose',paths:Array(101).fill(a)}),/100/)
  assert.equal((await run('choose',{paths:[a,b,alias]})).rows.length,2)
  await run('drop',{paths:[a,b]})
  store.set('directoryHint',{path:b,until:Date.now()+60000})
  assert.throws(()=>api('Start',{type:'hint',path:a}),/建议/)
  await run('hint',{path:b})
  const found=await run('paste',{text:'"'+alias+'"\n~/开发 区/产品\r\n'+pathToFileURL(b)+'\nrelative\n/\n../test\n'+root+'/no-token\u0000'})
  assert.equal(found.skipped,4)
  assert.ok(found.rows.every(r=>r.notes.some(n=>n.includes('同名'))))
  assert.equal(found.rows[0].alias,alias)
  assert.deepEqual(found.rows.map(r=>r.sources),[['choose','drop','paste'],['choose','drop','hint','paste']])
  assert.equal(store.spaces().length,0)
  let status=await api('Remove',{source:'choose'})
  assert.deepEqual(status.rows[0].sources,['drop','paste'])
  status=api('Ignore',{id:status.rows[0].id})
  assert.equal(status.rows.length,1)
  assert.equal((await run('choose',{paths:[alias,a,b]})).rows.length,1)
  assert.deepEqual((await api('Clear')).rows,[])
  assert.equal((await run('choose',{paths:[a,b]})).rows.length,2)
  await api('Close')
  assert.throws(()=>api('Preview',{ids:[status.rows[0].id]}),/关闭/)
})

test('发现 E · 有界查找保留独立工程、Git 工作树、嵌套和远端边界，过滤依赖、链接与保护目录',async t=>{
  const {store,root,dir,run,home}=setup(t)
  const scan=dir('开发'),repo=dir('开发/mono',{ 'package.json':'{}' })
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',repo,...args],{stdio:'pipe',env:{
    HOME:root,PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}})
  git('init','-q')
  git('-c','user.name=Local Fixture','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','empty')
  const tree=join(scan,'worktree')
  git('worktree','add','--detach',tree,'HEAD')
  const backend=dir('开发/mono/api',{'go.mod':''})
  dir('开发/mono/frontend',{'package.json':'{}'})
  dir('开发/mono/frontend/lib',{'Cargo.toml':''})
  dir('开发/mono/frontend/lib/apple',{'Package.swift':''})
  dir('开发/mono/frontend/lib/apple/deeper',{'pyproject.toml':''})
  dir('开发/普通')
  dir('开发/maven',{'pom.xml':''})
  dir('开发/python',{'pyproject.toml':''})
  for (const skip of ['.git','node_modules','vendor','dist','build','target','__pycache__','.venv','.private','Pods'])
    dir('开发/mono/'+skip+'/hidden',{'go.mod':''})
  symlinkSync(dir('outside',{'go.mod':''}),join(scan,'link'))
  symlinkSync(join(repo,'package.json'),join(scan,'普通','package.json'))
  saveSpace(store,{id:'remote',ssh:'host',root:backend,label:'api'})
  const full=await run('scan',{path:scan})
  assert.equal(full.rows.length,8)
  assert.equal(full.rows.find(r=>r.root===tree).gitFile,true)
  assert.ok(full.rows.find(r=>r.root===repo).notes.some(n=>n.includes('包含')))
  const api=full.rows.find(r=>r.root===backend)
  assert.ok(api.notes.some(n=>n.includes('嵌套')) && api.notes.some(n=>n.includes('远端')))
  assert.ok(!api.existing)
  assert.equal(full.rows.find(r=>r.label==='apple').type,'Swift')
  const limited=await run('scan',{path:'~/开发',depth:1})
  assert.equal(limited.visited,6)
  await assert.rejects(run('scan',{path:scan+'\n'+repo}),/开发目录/)
  for (const path of [home,root,'~/',join(repo,'.git'),dir('private-work/copy')])
    assert.equal((await run('scan',{path})).issue,'scope')
  const path=dir('private-work/托管副本',{'README.md':'不能出现在候选中'})
  const {rows}=await run('choose',{paths:[path,home,root]})
  assert.deepEqual(rows.slice(-3).map(r=>r.issue),['protected','protected','overlap'])
  assert.equal(store.spaces().length,1)
})

test('发现 E · 工作台创建的独立副本与别名不能再次登记或用于扫描',async t=>{
  const {store,root,space,run,preview}=setup(t,project(t))
  const opts={space:space.id,agent:'codex',mode:'copy'}
  const {stamp}=await perform(store,'environmentPreview',opts)
  const {resources:{work}}=await perform(store,'environmentCreate',{...opts,stamp})
  const alias=join(root,'副本别名')
  symlinkSync(work,alias)
  const {rows}=await run('choose',{paths:[work,alias,space.root]})
  assert.equal(rows[0].issue,'protected')
  assert.equal(rows[1].existing,space.id)
  assert.ok(preview([rows[0]])[0].error)
  assert.equal((await run('scan',{path:work})).issue,'scope')
  assert.equal(store.spaces().length,1)
})

test('发现 E · 缺失、拒绝访问和普通文件分别提示，恢复后只检查该项',async t=>{
  const {root,dir,api,run,preview,commit}=setup(t)
  const missing=join(root,'missing'),locked=dir('locked'),file=join(root,'README.md')
  writeFileSync(file,'')
  chmodSync(locked,0)
  let rows
  try { rows=(await run('drop',{paths:[missing,locked,file]})).rows }
  finally { chmodSync(locked,0o700) }
  assert.equal(rows[0].issue,'missing')
  if (process.getuid()!==0) assert.equal(rows[1].issue,'inaccessible')
  assert.equal(rows[2].issue,'file')
  assert.ok(preview([rows[0],rows[2]]).every(r=>r.error))
  dir('missing')
  const next=await run('retry',{id:rows[0].id})
  assert.equal(next.visited,1)
  const folder=next.rows.find(r=>r.root===missing)
  const [p]=preview([folder])
  assert.deepEqual([p.type,p.summary,p.keywords,p.refs],['普通文件夹','','',[]])
  assert.throws(()=>api('Commit',{items:[p]}),/确认/)
  assert.ok(commit([p])[0].project)
})

test('批量 · 仅核对时读取受限资料，编辑可跳过，单项失效、重试与重放互不干扰',async t=>{
  const {run,api,dir,store,preview,commit,root}=setup(t)
  const docs={'README.md':'# 商城后台\n项目职责：订单履约与售后管理\n关键词：订单、售后、开发',
    'AGENTS.md':'执行 rm 不应当作项目描述','CLAUDE.md':'请选择规范',
    'package.json':JSON.stringify({description:'次选描述',keywords:['交付','授权','api']})}
  const a=dir('x/admin',docs),b=dir('y/admin',{'go.mod':''}),c=dir('z/site')
  const secret=join(root,'outside')
  writeFileSync(secret,'PRIVATE_SENTINEL')
  linkSync(secret,join(b,'README.md'))
  symlinkSync(secret,join(c,'AGENTS.md'))
  writeFileSync(join(c,'MEMORY.md'),'PRIVATE_SENTINEL')
  symlinkSync(dir('nested',{'architecture.md':'PRIVATE_SENTINEL'}),join(c,'docs'))
  const {rows}=await run('paste',{text:[a,b,c].join('\n')})
  assert.doesNotMatch(JSON.stringify(rows),/商城|履约|关键词|PRIVATE_SENTINEL/)
  const items=preview(rows)
  assert.doesNotMatch(JSON.stringify(items),/PRIVATE_SENTINEL|执行 rm/)
  assert.deepEqual(items[0].refs,['AGENTS.md','README.md','CLAUDE.md'])
  assert.equal(items[0].summary,'订单履约与售后管理')
  assert.equal(items[0].keywords,'订单，售后，交付，授权')
  assert.deepEqual(items.slice(1).map(i=>[i.summary,i.keywords,i.refs]),[['','',[]],['','',[]]])
  assert.throws(()=>commit([items[0],items[0]]),/重复/)
  assert.ok(commit([{...items[1],token:items[0].token}])[0].error)
  assert.equal(store.spaces().length,0)
  Object.assign(items[0],{label:'我的后台',summary:'',keywords:'履约',path:b,mode:'work',personal:true,agent:'pi',refs:['.env']})
  writeFileSync(join(b,'README.zh.md'),'# 文件变化')
  const result=commit(items)
  assert.deepEqual(result.map(r=>!!r.project),[true,false,true])
  assert.match(result[1].error,/变化/)
  const s=store.space(result[0].project.id)
  assert.deepEqual([s.root,s.label,s.summary,s.keywords,s.mode,s.personal,s.agent,s.refs],
    [a,'我的后台','','履约','plan',false,'codex',['AGENTS.md','README.md','CLAUDE.md']])
  assert.ok(commit([{...items[0],label:'不得覆盖'}])[0].existing)
  assert.deepEqual(s,store.space(s.id))
  const refreshed=preview([rows[1]])
  assert.ok(commit([items[1]])[0].error)
  assert.ok(commit(refreshed)[0].project)
  assert.equal(store.spaces().length,3)
  assert.deepEqual((await api('Clear')).rows,[])
  assert.equal(store.spaces().length,3)
  assert.ok((await run('choose',{paths:[a,b,c]})).rows.every(r=>r.existing))
})

test('资料 · 无 README 时只接受明确的项目说明，跳过工具指令、代码示例、超限清单和凭据',async t=>{
  const {run,dir,preview}=setup(t)
  const files=dir('no-readme',{
    'AGENTS.md':'职责：检查代码\n项目职责：根据门店营业时间计算配送时段\n~~~\n项目关键词：无关示例',
    'CLAUDE.md':'请按照团队约定完成任务。\n项目关键词：门店、配送、营业时间',
  })
  const empty=dir('no-business',{
    'AGENTS.md':'你是代码审查者。\n职责：整理文件\n关键词：示例\n~~~\n项目简介：虚构示例',
    'package.json':JSON.stringify({description:'超限',data:'x'.repeat(16384)}),
    'CLAUDE.md':'项目简介：api_key=PRIVATE_SENTINEL',
  })
  const {rows}=await run('choose',{paths:[files,empty]})
  const [suggestion,blank]=preview(rows)
  assert.equal(suggestion.summary,'根据门店营业时间计算配送时段')
  assert.equal(suggestion.keywords,'门店，配送，营业时间')
  assert.deepEqual([blank.summary,blank.keywords],['',''])
  assert.doesNotMatch(JSON.stringify([suggestion,blank]),/PRIVATE_SENTINEL|示例|代码审查者/)
})

test('批量 · 100 个同名目录一次提交，独立 ID，重放保持原有资料',async t=>{
  const {dir,store,run,preview,commit}=setup(t)
  const paths=Array.from({length:100},(_,i)=>dir('路径 '+i+'/同名工程'))
  const {rows}=await run('choose',{paths})
  assert.equal(rows.length,100)
  assert.ok(rows.every(r=>r.notes.includes('同名，核对路径')))
  const items=preview(rows)
  assert.throws(()=>commit([...items,items[0]]),/100/)
  assert.equal(store.spaces().length,0)
  const projects=commit(items).map(r=>r.project)
  assert.deepEqual(projects.map(s=>s.root),paths)
  assert.equal(new Set(projects.map(s=>s.id)).size,100)
  assert.ok(commit(items.map(p=>({...p,label:'新的名称'}))).every(r=>r.existing))
  assert.ok(store.spaces().every(s=>s.label==='同名工程' && s.mode==='plan' && !s.personal))
  assert.equal(store.spaces().length,100)
})

test('批量 · 重新指向的别名、替换目录、失效或撤回的预览都不能登记',async t=>{
  const {run,api,dir,store,preview,commit,root}=setup(t)
  const a=dir('a'),b=dir('b'),alias=join(root,'alias')
  symlinkSync(a,alias)
  const {rows}=await run('choose',{paths:[alias,b]})
  const items=preview(rows)
  rmSync(alias)
  symlinkSync(b,alias)
  renameSync(b,b+'-old')
  dir('b')
  assert.ok(commit(items).every(r=>r.error && r.retryDirectory))
  const checked=await run('retry',{id:rows[0].id})
  assert.equal(checked.rows.length,1)
  const replacement=checked.rows.find(r=>r.alias===alias)
  assert.equal(replacement.root,b)
  assert.notEqual(replacement.id,rows[0].id)
  assert.deepEqual(replacement.sources,['retry'])
  assert.ok(commit([items[0]])[0].error)
  assert.ok(preview([replacement])[0].token)
  const moved=join(root,'新位置')
  renameSync(b,moved)
  const again=(await run('choose',{paths:[moved]})).rows
  assert.equal(again.length,1)
  assert.notEqual(again[0].id,replacement.id)
  assert.equal(again[0].aliases,0)
  assert.equal(preview(again)[0].root,moved)
  assert.equal(store.spaces().length,0)
  await api('Clear')
  const fresh=preview((await run('choose',{paths:[a]})).rows)
  const real=Date.now
  try {
    Date.now=()=>real()+901000
    assert.match(commit(fresh)[0].error,/过期/)
  } finally {Date.now=real}
  await api('Remove',{source:'choose'})
  assert.ok(commit(fresh)[0].error)
  assert.equal(store.spaces().length,0)
})

test('发现 F · 既有权限、关键词、知识、草稿及原生会话绑定不随重试、清除或重复导入改变',async t=>{
  const {root,store,local,note,run,api,preview,commit}=setup(t)
  writeFileSync(join(root,'pi'),'#!/bin/sh\nexit 22\n',{mode:0o700})
  const s=local('old',{agent:'pi',summary:'定制',mode:'work',personal:true,keywords:'保留',output:'auto'})
  note(s.id,'记住已有的处理流程')
  const job=submit(store,{space:s.id,agent:'pi',prompt:'待确认'})
  const session=newSession(store,{space:s.id,agent:'pi',title:'已有会话'})
  store.run('UPDATE managed_sessions SET native_id=? WHERE id=?','synthetic-pi-session',session.id)
  const collect=()=>[store.space(s.id),store.job(job.id),store.many('SELECT * FROM notes'),store.one('SELECT * FROM managed_sessions WHERE id=?',session.id)]
  const before=collect()
  const {rows}=await run('choose',{paths:[s.root]})
  assert.equal(rows[0].existing,s.id)
  assert.equal(preview(rows)[0].existing.id,s.id)
  assert.ok(commit([{id:rows[0].id,token:'forged',label:'错误'}])[0].error)
  await run('retry',{id:rows[0].id})
  await api('Clear')
  assert.deepEqual(collect(),before)
  assert.equal(store.one('PRAGMA user_version').user_version,8)
})

test('发现 · 后台查找可取消、清除、重入和超时，忽略旧请求，受限于 400 项',async t=>{
  const {store,dir,api,root,open}=setup(t)
  const scan=dir('projects')
  for (let i=0;i<410;i++) dir('projects/p'+i,{'go.mod':''})
  const {operation}=api('Start',{type:'scan',path:scan})
  assert.throws(()=>api('Start',{type:'scan',path:scan}),/等待/)
  api('Cancel',{operation})
  const canceled=await until(()=>{const s=api('Status',{operation});return !s.active && s})
  assert.equal(canceled.canceled,true)
  assert.deepEqual((await api('Clear')).rows,[])
  assert.throws(()=>api('Status',{operation}),/结束/)
  const op=api('Start',{type:'scan',path:scan})
  const session=open()
  assert.throws(()=>api('Status',{operation:op.operation}),/关闭/)
  assert.deepEqual(session.rows,[])
  const summary=discoverFiles({roots:[],scan},()=>{})
  assert.ok(summary.truncated)
  assert.equal(summary.visited,limits.candidates+1)
  const result=await discoverInWorker({kind:'discovery',roots:[],scan},new AbortController().signal,()=>{},0)
  assert.equal(result.issue,'timeout')
  assert.doesNotMatch(JSON.stringify(snapshot(store)),/projects\/p\d+/)
  assert.ok(!readdirSync(join(root,'private')).some(name=>/discovery/.test(name)))
  store.demo=true
  assert.throws(()=>open(),/本机/)
  store.demo=false
  process.env.SUPER_POKEMON_WORKER='1'
  assert.throws(()=>open(),/本机/)
})
