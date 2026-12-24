import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { seedDemo } from '../src/demo.mjs'
import { project,seedHistory } from '../test/environment-fixture.mjs'
import { saveConfig } from '../src/settings.mjs'

const binary=buildNative()
const testDir=process.env.SPM_UI_SCREEN_DIR || join(root,'.build','screens')
mkdirSync(testDir,{recursive:true})
const remote=process.argv.includes('--runner')
if (!remote && !process.argv.includes('--git')) {
  const store=new Store(mkdtempSync(join(tmpdir(),'spm-demo-ui-')))
  try {
    seedDemo(store)
    store.set('nickname','环境演示测试')
    const app=startDaemon(store,{binary,show:true,testDir,pollMs:90})
    assert.equal(await app.done,0,'演示环境与验收')
    assert.equal(store.one("SELECT count(*) n FROM environments WHERE cleanup='cleaned'").n,1)
    assert.equal(store.one('SELECT count(*) n FROM artifacts WHERE accepted IS NOT NULL').n,2)
    assert.equal(store.one("SELECT count(*) n FROM environment_operations WHERE kind='export' AND status='done'").n,1)
    assert.equal(store.one("SELECT count(*) n FROM managed_sessions WHERE environment IS NOT NULL").n,1)
    assert.equal(existsSync(store.home+'-work'),false)
    console.log('✓ 原生工作台 · 模拟并行、审批预览、会话环境、托管容器、累计与本轮变更、导出、保留、异常恢复、分项回收')
    await seedHistory(store,48)
    store.set('nickname','历史环境测试')
    const history=startDaemon(store,{binary,show:true,testDir,pollMs:90})
    assert.equal(await history.done,0,'分页读取更早的回收记录')
    console.log('✓ 原生工作台 · 回收历史分页，打开旧成果并返回')
  } finally {
    store.close()
    rmSync(store.home,{recursive:true,force:true})
  }
}
if (!remote && !process.argv.includes('--demo')) {
  let close
  const f=project({after:fn=>{close=fn}},{label:'后端 API'})
  const {store,source}=f
  try {
    store.set('nickname','真实副本测试')
    f.write('login.js','draft\n')
    f.write('notes.txt','untracked\n')
    const before=f.run('status','--porcelain')
    const code=`const fs=require('node:fs')
      process.stdin.resume()
      process.stdin.on('end',()=>{
        fs.renameSync('old.txt','目录 改名.txt')
        fs.unlinkSync('remove.txt')
        fs.writeFileSync('login.js','export const enabled = true\\n')
        fs.writeFileSync('tests.txt','2 passed\\n')
        fs.writeFileSync('binary.dat',Buffer.from([0,1,2,3]))
        for(let i=0;i<212;i++)
          fs.writeFileSync('验证项-'+String(i).padStart(3,'0')+'.md','检查记录 '+i+'\\n')
        fs.writeFileSync('用户输入及回调参数的校验结果与测试摘要'.repeat(3)+'.ts',
          ('<img src=x onerror="alert(0)">\\t'+('a'.repeat(220))+'\\n').repeat(1000))
        console.log('done')
      })`
    saveConfig(store,{agents:{sample:{bin:'node',args:['-e',code]},
      inspect:{bin:'node',args:['-e',"process.stdin.resume();process.stdin.on('end',()=>console.log('请核对已验收的检查记录。'))"]}}})
    const app=startDaemon(store,{binary,show:true,testDir,pollMs:90})
    assert.equal(await app.done,0,'真实 Git 工作副本')
    assert.equal(f.run('status','--porcelain'),before)
    assert.equal(readFileSync(join(source,'login.js'),'utf8'),'draft\n')
    assert.equal(readFileSync(join(source,'notes.txt'),'utf8'),'untracked\n')
    assert.equal(f.run('worktree','list','--porcelain').match(/^worktree /gm).length,1)
    assert.equal(store.one('SELECT count(*) n FROM artifacts WHERE accepted IS NOT NULL').n,1)
    console.log('✓ 原生工作台 · 真实临时 Git + 离线 Node 测试命令、保护原始修改、异常文件名、大型 Diff、二进制、跨页文件清单、最小窗口与手动回收')
  } finally { close() }
}
if (remote) {
  const {setupRunnerEnvironment}=await import('../test/runner-environment-fixture.mjs')
  let close
  const f=await setupRunnerEnvironment({after:fn=>{close=fn}},{ssh:true,configure({space,rule}) {
    Object.assign(space,{agent:'pi',agentVersion:'0.87.0',environmentAgents:{mock:rule.version}})
  }})
  const {store,node,root,messages}=f
  try {
    store.set('nickname','节点成果测试')
    const app=f.start({binary,headless:false,show:true,testDir,pollMs:90})
    assert.equal(await app.done,0,'节点成果工作台')
    const artifact=f.api('artifacts')[0]
    assert.ok(artifact.remote && artifact.accepted)
    assert.ok(node.one('SELECT accepted FROM artifacts WHERE id=?',artifact.id).accepted)
    assert.equal(node.one('SELECT cleanup FROM environments WHERE id=?',artifact.environment).cleanup,'cleaned')
    assert.ok(messages.some(m=>m.method==='transfer'))
    assert.equal(existsSync(join(store.home,'artifacts',artifact.environment)),false)
    assert.ok(readFileSync(join(store.home,'exports',artifact.id+'-cumulative.patch'),'utf8').includes('+hello'))
    assert.equal(readFileSync(join(root,'file.txt'),'utf8'),'uncommitted')
    assert.ok(!existsSync(join(root,'result.py')))
    console.log('✓ 原生工作台 · 私有 OpenSSH 与 Runner v3，按次读取、单独导出、远端验收、回收与再次授权')
  } finally { await close() }
}
