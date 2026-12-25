import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, until } from './fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { indexRows } from '../src/discovery-index.mjs'

function zcode(t) {
  const {root,store}=fixture(t)
  const old={...process.env}
  t.after(()=>{
    for (const key of ['HOME','PATH','ZCODE_SESSION_DB','ZCODE_SESSION_DB_PATH']) {
      if (old[key]===undefined) delete process.env[key]
      else process.env[key]=old[key]
    }
  })
  delete process.env.ZCODE_SESSION_DB
  delete process.env.ZCODE_SESSION_DB_PATH
  Object.assign(process.env,{HOME:root,PATH:root+':/usr/bin:/bin'})
  const bin=join(root,'zcode'),marker=join(root,'invoked')
  writeFileSync(bin,'#!/bin/sh\ntouch "$HOME/invoked"\nexit 42\n',{mode:0o700})
  const project=join(root,'开发 项目'),folder=join(root,'.zcode/cli/db'),file=join(folder,'db.sqlite')
  mkdirSync(project)
  const {sources,session}=perform(store,'discoveryOpen')
  const source=sources.find(s=>s.id==='zcode')
  assert.equal(source.path,bin)
  assert.equal(source.location,file)
  assert.ok(source.stamp && !existsSync(folder))
  const api=(name,input)=>perform(store,'discovery'+name,{session,...input})
  const read=async()=>{
    const {operation}=api('Start',{type:'history',confirm:true,sources:[{...source,location:project}]})
    return until(()=>{const s=api('Status',{operation});return !s.active && s})
  }
  mkdirSync(folder,{recursive:true})
  return {bin,root,store,project,file,folder,source,api,read,marker}
}

function create(file) {
  const db=new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE session (id TEXT PRIMARY KEY,directory TEXT,time_updated INTEGER,'+
    'workspace_id TEXT,parent_id TEXT,task_type TEXT,time_deleted INTEGER,time_archived INTEGER,title TEXT);'+
    'CREATE TABLE session_purge (session_id TEXT PRIMARY KEY); CREATE TABLE message (data TEXT);'+
    "INSERT INTO message VALUES ('PRIVATE-TRANSCRIPT')")
  const add=(id,path,workspace=null,parent=null,type='interactive',deleted=null,archived=null)=>
    db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?)').run('sess_PRIVATE-'+id,path,1700000000000+id,
      workspace,parent,type,deleted,archived,'PRIVATE-TITLE')
  return {db,add}
}

test('ZCode · 明确同意后只读索引，去掉子会话、删除和归档，远端线索不当成本地目录',async t=>{
  const {store,project,file,source,api,read,marker}=zcode(t)
  assert.throws(()=>api('Start',{type:'history',sources:[source]}),/允许/)
  const {db,add}=create(file)
  try {
    add(1,project)
    add(2,project,null,null,'fork')
    add(3,project,null,'parent')
    add(4,project,null,null,'subagent_child')
    add(5,project,null,null,'interactive',3)
    add(6,project,null,null,'interactive',null,4)
    add(7,project)
    db.exec("INSERT INTO session_purge VALUES ('sess_PRIVATE-7')")
    add(8,project,'remote:ssh:fixture.invalid:2222:dev:'+project)
    add(9,project,'remote:docker:demo:'+project)
    add(10,project,'remote:server:id:'+project)
    add(11,project,'remote:docker:demo:/other')
    add(12,'/bad/../root')
    add(13,project,'remote:ssh:-bad:22:user:'+project)
    const before=[file,file+'-wal'].map(f=>readFileSync(f))
    const result=await read()
    assert.deepEqual([file,file+'-wal'].map(f=>readFileSync(f)),before)
    assert.deepEqual(result.rows.map(r=>[r.root,r.count,r.at,r.sources]),[[project,2,1700000000002,['zcode:external']]])
    assert.equal(result.skipped,4)
    assert.deepEqual(result.hints,[{source:source.instance,container:'demo',paths:[project]},
      {source:source.instance,ssh:'dev@fixture.invalid',port:2222,paths:[project]}])
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|sess_|"key"/)
    assert.doesNotMatch(JSON.stringify(snapshot(store)),/开发 项目|fixture.invalid|PRIVATE-/)
    assert.equal((await read()).rows[0].count,2)
    assert.equal(store.spaces().length,0)
    assert.equal(existsSync(marker),false)
    const removed=await api('Remove',{source:source.instance})
    assert.deepEqual([removed.hints,removed.rows],[[],[]])
  } finally {db.close()}
})

test('ZCode · 空 WAL 不改动共享内存时间，指定的索引路径变化须重新授权',async t=>{
  const {root,file,project,source,read,api}=zcode(t)
  assert.equal((await read()).results[0].issue,'absent')
  const {db,add}=create(file)
  try {
    add(1,project)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const watch=()=>['','-wal','-shm'].map(s=>statSync(file+s,{bigint:true}).mtimeNs)
    const before=watch()
    assert.equal((await read()).rows[0].count,1)
    assert.deepEqual(watch(),before)
  } finally {db.close()}
  const path=join(root,'索引 #1.sqlite')
  renameSync(file,path)
  process.env.ZCODE_SESSION_DB_PATH='~/索引 #1.sqlite'
  assert.equal((await read()).results[0].issue,'changed')
  const refreshed=api('Refresh')
  assert.equal(refreshed.rows.length,0)
  const next=refreshed.sources.find(s=>s.id==='zcode')
  assert.equal(next.location,path)
  assert.notEqual(next.stamp,source.stamp)
  const {operation}=api('Start',{type:'history',confirm:true,sources:[next]})
  const result=await until(()=>{const s=api('Status',{operation});return !s.active && s})
  assert.equal(result.rows[0].root,project)
  process.env.ZCODE_SESSION_DB=file
  assert.equal(api('Refresh').sources.find(s=>s.id==='zcode').stamp,undefined)
})

test('ZCode · 关闭的 WAL 库不创建配套文件，限制 300 条，替换安装和自定义命令不隐式授权',async t=>{
  const {project,folder,file,api,read,bin,store}=zcode(t)
  const {db,add}=create(file)
  for(let i=0;i<301;i++) add(i,project)
  db.close()
  const before=readFileSync(file)
  const result=await read()
  assert.equal(result.truncated,true)
  assert.equal(result.rows[0].count,300)
  assert.deepEqual(readdirSync(folder),['db.sqlite'])
  assert.deepEqual(readFileSync(file),before)
  renameSync(bin,bin+'.old')
  writeFileSync(bin,'#!/bin/sh\nexit 1\n',{mode:0o700})
  assert.equal((await read()).results[0].issue,'changed')
  store.config.agents.zcode={bin,args:[]}
  const refreshed=api('Refresh')
  assert.equal(refreshed.rows.length,0)
  assert.equal(refreshed.sources.find(s=>s.id==='zcode').stamp,undefined)
})

test('ZCode · 拒绝软硬链接、异常配套文件和视图，不回传 SQLite 诊断',async t=>{
  const {file,read}=zcode(t)
  const {db}=create(file)
  db.close()
  renameSync(file,file+'.old')
  symlinkSync(file+'.old',file)
  assert.equal((await read()).results[0].issue,'index')
  linkSync(file+'.old',file+'.other')
  assert.throws(()=>indexRows('zcode',file+'.other'),/index/)
  const fake=file+'.fake'
  const view=new DatabaseSync(fake)
  view.exec("CREATE VIEW session AS SELECT 'a' AS id, '/bogus' AS directory, 42 AS time_updated")
  view.close()
  assert.throws(()=>indexRows('zcode',fake),/index/)
  symlinkSync(file+'.old',fake+'-wal')
  assert.throws(()=>indexRows('zcode',fake),/index/)
})

test('ZCode · 同一主机的目录线索按每次可核对的 100 项分批，不自动查询主机',async t=>{
  const {file,read,api,store}=zcode(t)
  const {db,add}=create(file)
  try {
    for (let i=0;i<204;i++) {
      const path='/srv/work/repo-'+i
      add(i,path,'remote:ssh:dev-box:22:user:'+path)
    }
  } finally {db.close()}
  const {hints,rows}=await read()
  assert.equal(rows.length,0)
  assert.deepEqual(hints.map(h=>h.paths.length),[100,100,4])
  assert.equal(new Set(hints.flatMap(h=>h.paths)).size,204)
  assert.ok(hints.every(h=>h.ssh==='user@dev-box' && h.port===22))
  assert.equal((await api('Clear')).hints.length,0)
  assert.equal(store.spaces().length,0)
})
