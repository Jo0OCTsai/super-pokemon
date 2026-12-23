import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'

export const isolation = `(version 1)
(allow default)
(deny network-outbound network-inbound)
(deny file-read* (subpath "/opt/homebrew") (subpath "/usr/local") (subpath "/Applications") (subpath "/Library/Developer/CommandLineTools"))
(deny process-exec (literal "/usr/bin/git") (literal "/usr/bin/xcrun") (literal "/usr/bin/swiftc") (literal "/usr/bin/clang") (literal "/usr/bin/node"))`

export function verifyOnboarding(bundle,tools=false) {
  const base=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-first-')))
  const resources=bundle?join(bundle,'Contents/Resources'):root
  const runtime=bundle?join(bundle,'Contents/MacOS/spm-runtime'):process.execPath
  const binary=bundle?join(bundle,'Contents/MacOS/SuperPokemon'):buildNative()
  const screens=resolve(process.env.SPM_UI_SCREEN_DIR || join(root,'.build','screens'))
  try {
    // Use the signed helper and unmodified backend. Stage only the web files
    // beside the UI driver. No test script is installed in an actual app.
    cpSync(join(resources,'web'),join(base,'web'),{recursive:true})
    mkdirSync(join(base,'scripts'))
    mkdirSync(screens,{recursive:true})
    copyFileSync(join(root,tools?'scripts/ui-tools.js':'scripts/ui-onboarding.js'),join(base,'scripts/ui-suite.js'))
    if (tools) copyFileSync(join(root,'test/fixtures/tool.cjs'),join(base,'tool.cjs'))
    writeFileSync(join(base,'host'),'#!/bin/sh\nexec "$SPM_BINARY" --bridge "$HOME/web" --show --test "$SPM_SCREENS"\n',{mode:0o700})
    const result=spawnSync('/usr/bin/sandbox-exec',['-p',isolation,runtime,join(root,'scripts/smoke-onboarding.mjs'),'--child',resources],
      {cwd:base,stdio:'inherit',timeout:150000,env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',HOME:base,CFFIXED_USER_HOME:base,TMPDIR:base,
        SPM_BINARY:binary,SPM_SCREENS:screens,SUPER_POKEMON_HOME:join(base,'profile')}})
    assert.equal(result.status,0,result.error?.message || '离线引导测试失败')
  } finally { rmSync(base,{recursive:true,force:true}) }
}

async function child(resources) {
  const base=process.env.HOME
  assert.match(base,/\/super-pokemon-first-[a-zA-Z0-9]{6}$/)
  assert.equal(base,process.cwd())
  assert.equal(process.env.SUPER_POKEMON_HOME,join(base,'profile'))
  assert.equal(process.env.TMPDIR,base)
  const load=name=>import(pathToFileURL(join(resources,'src',name+'.mjs')))
  const {Store}=await load('store')
  const {startDaemon}=await load('daemon')
  const {which}=await load('common')
  const {searchPath,bundledRuntime}=await load('runtime')
  const {availability}=await load('harness')
  if (resources.includes('.app/Contents/Resources')) {
    assert.equal(bundledRuntime,true)
    process.env.PATH=searchPath()
    assert.ok(!process.env.PATH.split(':').includes(dirname(process.execPath)))
  }
  assert.equal(which('node'),undefined)
  assert.equal(which('git'),undefined)
  const sample=join(base,'我的项目')
  mkdirSync(sample)
  const original='# 城市天气\n\n记录天气来源与更新时间。'
  writeFileSync(join(sample,'README.md'),original)
  const testDir=process.env.SPM_SCREENS
  const binary=join(base,'host')
  const store=new Store()
  try {
    assert.ok(Object.values(availability(store)).every(tool=>!tool.path))
    if (existsSync(join(base,'tool.cjs'))) {
      const {perform}=await load('app')
      const {stamp}=perform(store,'inspectProject',{path:sample})
      const project=perform(store,'addProject',{path:sample,stamp})
      const input={space:project.id,prompt:'检查天气'}
      perform(store,'projectDraft',{...input,stamp:perform(store,'projectPreview',input).stamp})
      writeFileSync(join(base,'fixture'),JSON.stringify({project:sample,login:true}))
      writeFileSync(join(base,'codex'),'#!/bin/sh\nexec "'+process.execPath+'" "$HOME/tool.cjs" "$@"\n',{mode:0o700})
      process.env.PATH=base+':'+process.env.PATH
      const app=startDaemon(store,{binary,show:true,testDir,pollMs:80})
      assert.equal(await app.done,0,'接入已有程序后恢复第一份任务')
      assert.equal(store.job(1).status,'succeeded')
      assert.equal(JSON.parse(store.job(1).plan).tool.instance,'codex:external')
      const calls=readFileSync(join(base,'calls'),'utf8').split('\n')
      assert.deepEqual(calls.filter(m=>['probe','task'].includes(m)),['probe','task'])
      assert.equal(readFileSync(join(sample,'README.md'),'utf8'),original)
      console.log('✓ AI 工具安装确认、模拟官方授权、独立验证、恢复 M1 草稿、明确确认后执行')
      return
    }
    const app=startDaemon(store,{binary,show:true,testDir,pollMs:80})
    assert.equal(await app.done,0,'空白资料库中的首次体验')
    assert.equal(store.spaces().length,1)
    assert.equal(store.spaces()[0].root,sample)
    assert.equal(store.job(1).status,'proposed')
    assert.equal(store.job(1).agent,null)
    assert.equal(store.job(1).plan,null)
    assert.equal(store.job(1).prompt,'请看看这个项目有哪些工作还没完成。')
    assert.deepEqual(readdirSync(sample),['README.md'])
    assert.equal(readFileSync(join(sample,'README.md'),'utf8'),original)
    for(const table of ['notes','plans','execution_records','execution_runs','managed_sessions','session_requests','missions'])
      assert.equal(store.one('SELECT count(*) n FROM '+table).n,0)
    assert.ok(!readdirSync(base).some(n=>n.startsWith('super-pokemon-practice-')))
    assert.equal(existsSync(join(base,'Library/LaunchAgents/super-pokemon.plist')),false)
    for(const key of ['permission','complete']) {
      const pet=JSON.parse(readFileSync(join(testDir,'pet-m1-'+key+'.json'),'utf8'))
      assert.equal(pet.text,key==='permission'?'练习 · 请核对改动':'离线练习完成啦！')
      assert.equal(pet.clipped,false)
    }
    console.log('✓ 无外部 Node、Git、Agent 或网络的首次引导、示例依据、拒绝与批准、文件差异、桌宠提醒、重复练习和真实草稿')
  } finally { store.close() }
  const reopened=new Store()
  try {
    writeFileSync(join(base,'codex'),'#!/bin/sh\ntouch "$HOME/unexpected"\nexit 42\n',{mode:0o700})
    process.env.PATH=base+':'+process.env.PATH
    const app=startDaemon(reopened,{binary,show:true,testDir,pollMs:80})
    assert.equal(await app.done,0,'恢复已保存的草稿')
    assert.equal(existsSync(join(base,'unexpected')),false)
    assert.equal(reopened.job(1).status,'proposed')
    assert.equal(reopened.job(1).agent,null)
    assert.equal(reopened.job(2).status,'proposed')
    assert.equal(reopened.job(2).agent,'codex')
    assert.equal(reopened.one('SELECT count(*) n FROM execution_records').n,0)
    assert.ok(!readdirSync(base).some(n=>n.startsWith('super-pokemon-practice-')))
    console.log('✓ 重新打开后直达工作台，检测到程序但未启动，草稿和旧权限保留')
  } finally { reopened.close() }
}

if (process.argv[1] && resolve(process.argv[1])===join(root,'scripts/smoke-onboarding.mjs')) {
  if(process.argv[2]==='--child') await child(process.argv[3])
  else if(process.argv[2]==='--tools') verifyOnboarding(process.argv[3] && resolve(process.argv[3]),true)
  else verifyOnboarding(process.argv[2] && resolve(process.argv[2]))
}
