import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, until } from './fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { localHeaders } from '../src/discovery-local-headers.mjs'

function setup(t) {
  const {root,store}=fixture(t)
  const old={...process.env}
  t.after(()=>{
    for (const key of ['HOME','PATH','CLAUDE_CONFIG_DIR','SPM_CLAUDE_SDK']) {
      if (old[key]===undefined) delete process.env[key]
      else process.env[key]=old[key]
    }
  })
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.SPM_CLAUDE_SDK
  Object.assign(process.env,{HOME:root,PATH:root+':/usr/bin:/bin'})
  const marker=join(root,'invoked'),bin=join(root,'claude')
  writeFileSync(bin,'#!/bin/sh\ntouch "$HOME/invoked"\nexit 42\n',{mode:0o700})
  const project=join(root,'研发 - 项目 1'),folder=join(root,'.claude/projects')
  mkdirSync(project)
  const {sources,session}=perform(store,'discoveryOpen')
  const source=sources.find(s=>s.id==='claude')
  assert.equal(source.path,bin)
  assert.equal(source.location,folder)
  assert.ok(source.stamp && !source.usesSdk && !existsSync(folder))
  const api=(name,input)=>perform(store,'discovery'+name,{session,...input})
  const read=async (selection=source)=>{
    const {operation}=api('Start',{type:'history',confirm:true,sources:[selection]})
    return until(()=>{const s=api('Status',{operation});return !s.active && s})
  }
  return {store,root,marker,folder,project,source,api,read}
}

// Match the order in a real 2.1.282 session. In particular the untrusted
// message comes before cwd, and the lossy folder name is not a path.
function session(folder,cwd,{id=randomUUID(),extra={},before='',after='\n',name='-encoded'}={}) {
  const dir=join(folder,name),file=join(dir,id+'.jsonl')
  mkdirSync(dir,{recursive:true})
  const data={parentUuid:null,isSidechain:false,type:'user',
    message:{role:'user',content:'PRIVATE-TEXT',cwd:'/PRIVATE-INNER'},uuid:randomUUID(),
    timestamp:'2026-12-01T12:00:00Z',cwd,sessionId:id,version:'2.1.282',...extra}
  writeFileSync(file,before+JSON.stringify(data)+after)
  return {file,id}
}

test('Claude Code · 仅安装 CLI 也可选，勾选后读取主会话，去重且不执行工具或传出正文',async t=>{
  const {store,marker,folder,project,source,read,api}=setup(t)
  assert.throws(()=>api('Start',{type:'history',sources:[source]}),/允许/)
  assert.equal((await read()).results[0].issue,'absent')
  const id=randomUUID()
  const before=[{type:'queue-operation',operation:'enqueue',sessionId:id,content:'PRIVATE-QUEUE'},
    {type:'file-history-snapshot',snapshot:{cwd:'/PRIVATE-NESTED'}},
    {type:'queue-operation',operation:'dequeue',sessionId:id}].map(v=>JSON.stringify(v)+'\n').join('')
  const {file}=session(folder,project,{id,before,after:'\nnot another record\n'})
  session(folder,project,{id,name:'-copied'})
  session(folder,project,{extra:{type:'assistant'},after:''})
  const watch=()=>[statSync(file,{bigint:true}).mtimeNs,readFileSync(file)]
  const original=watch()
  const result=await read({...source,location:project,sdk:marker})
  assert.deepEqual(result.rows.map(r=>[r.root,r.count,r.sources]),[[project,2,['claude:external']]])
  assert.ok(result.rows[0].at && !result.skipped)
  assert.equal(result.records,2)
  assert.equal((await read()).rows[0].count,2)
  assert.deepEqual(watch(),original)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|sessionId|"key"|message/)
  assert.ok(!JSON.stringify(result).includes(id))
  assert.doesNotMatch(JSON.stringify(snapshot(store)),/研发 - 项目|PRIVATE-/)
  assert.equal(store.spaces().length,0)
  assert.equal(existsSync(marker),false)
  assert.deepEqual((await api('Remove',{source:source.instance})).rows,[])
})

test('Claude Code · 换资料目录后须重新选择，拒绝链接和伪造的 SDK',async t=>{
  const {root,marker,folder,project,source,read,api}=setup(t)
  session(folder,project)
  process.env.CLAUDE_CONFIG_DIR=join(root,'另一个 profile')
  assert.equal((await read()).results[0].issue,'changed')
  const refresh=()=>api('Refresh').sources.find(s=>s.id==='claude')
  const next=refresh()
  assert.notEqual(next.stamp,source.stamp)
  assert.equal(next.location,join(process.env.CLAUDE_CONFIG_DIR,'projects'))
  session(next.location,project)
  assert.equal((await read(next)).rows[0].root,project)
  process.env.CLAUDE_CONFIG_DIR=join(root,'alias')
  symlinkSync(join(root,'.claude'),process.env.CLAUDE_CONFIG_DIR)
  assert.equal((await read(refresh())).results[0].issue,'scope')
  delete process.env.CLAUDE_CONFIG_DIR
  process.env.SPM_CLAUDE_SDK=join(root,'untrusted.mjs')
  assert.equal(refresh().stamp,undefined)
  writeFileSync(process.env.SPM_CLAUDE_SDK,'throw new Error("PRIVATE")')
  if (process.platform==='darwin') {
    const sdk=refresh()
    assert.ok(sdk.usesSdk && !JSON.stringify(sdk).includes('untrusted.mjs'))
    assert.equal((await read(sdk)).results[0].issue,'sdk')
  }
  assert.equal(existsSync(marker),false)
})

test('Claude Code · 跳过非主会话、嵌套字段、损坏记录、超限前缀和软硬链接',async t=>{
  const {root,project,folder,read}=setup(t)
  for (const extra of [{isSidechain:true},{sessionId:randomUUID()},{type:'summary'},{cwd:undefined},
    {cwd:'../other'},{cwd:'/bad/../path'},{cwd:'/with\nnewline'}]) session(folder,project,{extra})
  session(folder,project,{before:'{not json}\n'})
  session(folder,project,{before:'{}\n'.repeat(32)})
  session(folder,project,{extra:{message:{content:'x'.repeat(65536)}}})
  const hard=session(folder,project)
  linkSync(hard.file,join(root,'hard'))
  const external=session(root,project)
  symlinkSync(external.file,join(folder,'-encoded',external.id+'.jsonl'))
  symlinkSync(join(root,'-encoded'),join(folder,'-alias'))
  session(folder,project,{name:'-encoded/'+randomUUID()+'/subagents'})
  session(folder,project,{id:'agent-'+randomUUID()})
  const result=await read()
  assert.equal(result.records,0)
  assert.equal(result.skipped,11)
  assert.deepEqual(result.rows,[])
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
})

test('Claude Code · 优先覆盖不同项目，跨缓冲区的中文路径仍可读，严格限制文件数量',t=>{
  const {project,folder,root}=setup(t)
  const projects=[project,join(root,'第二个项目')]
  for (const [index,cwd] of projects.entries()) {
    for (let i=0;i<302;i++)
      session(folder,cwd,{name:'-project-'+index,extra:{message:{content:'示例'.repeat(450)}}})
  }
  const found=[]
  const report=localHeaders('claude',folder,false,row=>{
    found.push(row.cwd)
    assert.deepEqual(Object.keys(row).sort(),['at','cwd','key'])
  })
  assert.equal(found.length,300)
  assert.deepEqual(new Set(found.slice(0,2)),new Set(projects))
  assert.deepEqual(report,{skipped:0,truncated:true})
})
