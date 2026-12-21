import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { fixture } from './fixture.mjs'
import { Store, acquire } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveConfig } from '../src/settings.mjs'

test('全新目录多客户端同时初始化，配置、WAL、外键和升级后的保护规则都已就绪', async t=>{
  const {root}=fixture(t)
  const rounds=8, clients=6
  const gate=new SharedArrayBuffer(rounds*4)
  const code=`
    import { workerData, parentPort } from 'node:worker_threads'
    import { Store } from '${new URL('../src/store.mjs',import.meta.url)}'
    import assert from 'node:assert/strict'
    const {root,rounds,clients}=workerData
    const gate=new Int32Array(workerData.gate)
    for(let i=0;i<rounds;i++) {
      if(Atomics.add(gate,i,1)===clients-1) Atomics.notify(gate,i)
      for(let n=Atomics.load(gate,i);n<clients;n=Atomics.load(gate,i))
        assert.notEqual(Atomics.wait(gate,i,n,5000),'timed-out')
      const store=new Store(root+'/client-'+i)
      try {
        assert.equal(store.config.parallel,2)
        assert.equal(store.one('PRAGMA user_version').user_version,3)
        assert.equal(store.one('PRAGMA journal_mode').journal_mode,'wal')
        assert.equal(store.one('PRAGMA synchronous').synchronous,2)
        assert.equal(store.one('PRAGMA foreign_keys').foreign_keys,1)
        assert.ok(store.one("SELECT 1 FROM sqlite_schema WHERE name='require_dispatch_release'"))
      } finally {store.close()}
    }
    parentPort.postMessage('done')
  `
  const workers=Array.from({length:clients},()=>new Worker(new URL('data:text/javascript,'+encodeURIComponent(code)),
    {workerData:{root,rounds,clients,gate}}))
  t.after(()=>Promise.all(workers.map(w=>w.terminate())))
  await Promise.all(workers.map(w=>once(w,'message')))
  for(let i=0;i<rounds;i++) {
    const dir=join(root,'client-'+i)
    assert.ok(!readdirSync(dir).some(name=>name.endsWith('.tmp')))
    if(process.platform!=='win32') assert.equal(statSync(join(dir,'config.json')).mode & 0o777,0o600)
  }
})

test('拒绝更高版本时保留原日志模式和结构，不创建升级锁', t=>{
  const {root}=fixture(t)
  const home=join(root,'future')
  mkdirSync(home,{mode:0o700})
  const path=join(home,'state.sqlite')
  const future=new DatabaseSync(path)
  future.exec('PRAGMA journal_mode=DELETE; PRAGMA user_version=8; CREATE TABLE future (id INTEGER)')
  future.close()
  assert.throws(()=>new Store(home),/更高版本/)
  const db=new DatabaseSync(path)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,8)
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'delete')
    assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all().map(r=>r.name),['future'])
    assert.equal(existsSync(join(home,'daemon.lock')),false)
  } finally {db.close()}
})

test('数据库和后台锁拒绝指向私有目录以外的悬空链接', {skip:process.platform==='win32'}, t=>{
  const {root}=fixture(t)
  for (const file of ['state.sqlite','daemon.lock']) {
    const home=join(root,'test-'+file), outside=join(root,file)
    mkdirSync(home,{mode:0o700})
    symlinkSync(outside,join(home,file))
    const open=()=>file==='state.sqlite'?new Store(home):acquire({home})
    assert.throws(open,/普通文件/)
    assert.equal(existsSync(outside),false)
  }
})

test('启动恢复时遇到其他客户端写锁，失败后另一个后台能立刻取得进程锁', async t=>{
  const {store,home}=fixture(t)
  const other=new Store(home)
  try {
    store.db.exec('PRAGMA busy_timeout=5')
    other.tx(()=>assert.throws(()=>startDaemon(store,{headless:true}),/locked/))
    const daemon=startDaemon(other,{headless:true})
    assert.ok(daemon)
    try { assert.equal(startDaemon(store,{headless:true}),null) }
    finally { assert.equal(await daemon.close(),0) }
  } finally {other.close()}
})

test('同步与退出前重读笔记库位置，不把新资料同步到已取消使用的旧目录',async t=>{
  const {store,home,root,local}=fixture(t)
  const other=new Store(home)
  const daemon=startDaemon(store,{headless:true,pollMs:60000})
  const vault1=join(root,'vault1'), vault2=join(root,'vault2')
  const overview=(vault,id)=>join(vault,'SuperPokemon','工作区',id,'概览.md')
  try {
    for (const path of [vault1,vault2]) mkdirSync(path)
    saveConfig(other,{vault:vault1})
    local('first')
    daemon.tick(true)
    assert.ok(existsSync(overview(vault1,'first')))
    assert.ok(!existsSync(overview(join(home,'vault'),'first')))
    saveConfig(other,{vault:vault2})
    local('second')
  } finally {
    other.close()
    assert.equal(await daemon.close(),0)
  }
  assert.ok(existsSync(overview(vault2,'second')))
  assert.ok(!existsSync(overview(vault1,'second')))
})
