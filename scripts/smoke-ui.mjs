import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { seedDemo } from '../src/demo.mjs'

const testDir = join(root, '.build','screens')
const binary = buildNative()
mkdirSync(testDir, { recursive: true })
const fresh = new Store(mkdtempSync(join(tmpdir(),'sprout-empty-')))
try {
  fresh.demo=true
  const dir=join(fresh.home,'sample','first')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'AGENTS.md'),'按模块拆分验证，保留失败用例。')
  writeFileSync(join(dir,'README.md'),'# 溪流移动端\n\n移动端离线搜索和多端同步。')
  fresh.set('directoryHint',{path:dir,label:'first',until:Date.now()+600000})
  const initial=startDaemon(fresh,{binary,show:true,testDir,pollMs:250})
  assert.equal(await initial.done,0,'空白库首次启动测试')
} finally {
  fresh.close()
  rmSync(fresh.home,{recursive:true,force:true})
}
const home=mkdtempSync(join(tmpdir(),'sprout-ui-test-'))
const store=new Store(home)
try {
  seedDemo(store)
  const daemon=startDaemon(store,{binary,show:true,testDir,pollMs:250})
  process.exitCode=await daemon.done
  if (!process.exitCode) {
    const trace = name => JSON.parse(readFileSync(join(testDir,'pet-'+name+'.json'),'utf8'))
    assert.equal(trace('wait').bubble,'on')
    assert.equal(trace('wait').opacity,'1')
    assert.ok(trace('wait').rect.top >= 0)
    assert.equal(trace('busy').pose,'busy')
    assert.equal(trace('rest').pose,'sleep')
    console.log('✓ 已通过 AppKit 与 WKWebView 交互测试。快照目录 '+testDir)
  }
} finally {
  store.close()
  rmSync(home,{recursive:true,force:true})
}
