import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'

export const isolation = `(version 1)
(allow default)
(deny network-outbound network-inbound)
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))
(deny file-read* (subpath "/opt/homebrew") (subpath "/usr/local") (subpath "/Applications") (subpath "/Library/Developer/CommandLineTools"))
(deny process-exec (literal "/usr/bin/git") (literal "/usr/bin/xcrun") (literal "/usr/bin/swiftc") (literal "/usr/bin/clang") (literal "/usr/bin/node"))`

export function guideDriver(script) {
  return ['ui-guide-navigation.js',script].map(file=>readFileSync(join(root,'scripts',file),'utf8')).join('\n')
}

export function verifyOnboarding(bundle,tools=false,archive) {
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
    const driver=archive?'ui-managed-tool.js':tools?'ui-tools.js':'ui-onboarding.js'
    writeFileSync(join(base,'scripts/ui-suite.js'),guideDriver(driver))
    if (tools) copyFileSync(join(root,'test/fixtures/tool.cjs'),join(base,'tool.cjs'))
    writeFileSync(join(base,'host'),'#!/bin/sh\nexec "$SPM_BINARY" --bridge "$HOME/web" --show --test "$SPM_SCREENS"\n',{mode:0o700})
    const policy=archive?isolation+'\n(allow network-inbound network-outbound (local ip "localhost:*")(remote ip "localhost:*"))':isolation
    const result=spawnSync('/usr/bin/sandbox-exec',['-p',policy,runtime,join(root,'scripts/smoke-onboarding.mjs'),'--child',resources,
      ...(archive?[realpathSync(archive)]:[])],
      {cwd:base,stdio:'inherit',timeout:150000,env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',HOME:base,CFFIXED_USER_HOME:base,TMPDIR:base,
        SPM_BINARY:binary,SPM_SCREENS:screens,SUPER_POKEMON_HOME:join(base,'profile')}})
    assert.equal(result.status,0,result.error?.message || '离线引导测试失败')
  } finally { rmSync(base,{recursive:true,force:true}) }
}

async function child(resources,archive) {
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
    if (archive) {
      const {release,versions,installation,toolRoot}=await load('tool-install')
      const pin=release(versions[0])
      const originalPath=process.env.PATH
      let downloads=0
      globalThis.fetch=async(url,{signal})=>{
        assert.equal(url,pin.url)
        // Stop the first daemon during the transfer. The second must
        // require confirmation again and install the actual signed files.
        if (++downloads===1) {
          async function* partial() {
            const chunk=2*1024*1024
            yield* createReadStream(archive,{signal,end:chunk-1})
            await delay(1700,null,{signal})
            yield* createReadStream(archive,{signal,start:chunk,end:2*chunk-1})
            await delay(30000,null,{signal})
          }
          return {url,status:200,body:partial()}
        }
        return {url,status:200,body:createReadStream(archive,{signal})}
      }
      const run=async()=>assert.equal(await startDaemon(store,{binary,show:true,testDir,pollMs:80}).done,0)
      await run()
      assert.equal(downloads,1)
      assert.equal(store.get('tools.last').state,'interrupted')
      assert.ok(!installation(store).current)
      assert.deepEqual(readdirSync(toolRoot(store)),['profile'])
      await run()
      assert.equal(downloads,2)
      assert.equal(store.get('tools.last').action,'uninstall')
      assert.deepEqual(readdirSync(toolRoot(store)),['profile'])
      assert.equal(process.env.PATH,originalPath)
      assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
      for (const [phase,text] of [['installed','AI 工具已安装'],['waiting','请在浏览器登录']]) {
        const pet=JSON.parse(readFileSync(join(testDir,'pet-m2a-'+phase+'.json'),'utf8'))
        assert.equal(pet.text,text)
        assert.equal(pet.clipped,false)
      }
      console.log('✓ 无外部工具，从练习到托管安装，下载中退出后台、重启确认、官方授权取消、提醒和卸载')
      return
    }
    if (existsSync(join(base,'tool.cjs'))) {
      const {perform}=await load('app')
      assert.equal(perform(store,'toolStatus').supported,process.arch==='arm64')
      const {stamp}=perform(store,'inspectProject',{path:sample})
      const project=perform(store,'addProject',{path:sample,stamp})
      const input={space:project.id,prompt:'检查天气'}
      perform(store,'projectDraft',{...input,stamp:perform(store,'projectPreview',input).stamp})
      const reports=join(base,'旧版 报告')
      mkdirSync(reports)
      const {saveSpace}=await load('spaces')
      saveSpace(store,{id:'reports',root:reports,label:'仅文本',agent:'pi',output:'text'})
      writeFileSync(join(base,'fixture'),JSON.stringify({project:sample,login:true}))
      writeFileSync(join(base,'codex'),'#!/bin/sh\nexec "'+process.execPath+'" "$HOME/tool.cjs" "$@"\n',{mode:0o700})
      writeFileSync(join(base,'pi'),'#!/bin/sh\n[ "$1" = "--version" ] && echo 1.11.0\n',{mode:0o700})
      process.env.PATH=base+':'+process.env.PATH
      const app=startDaemon(store,{binary,show:true,testDir,pollMs:80})
      assert.equal(await app.done,0,'接入已有程序后恢复第一份任务')
      assert.equal(store.job(1).status,'succeeded')
      assert.equal(JSON.parse(store.job(1).plan).tool.instance,'codex:external')
      const calls=readFileSync(join(base,'calls'),'utf8').split('\n')
      assert.deepEqual(calls.filter(m=>['probe','task'].includes(m)),['probe','task'])
      assert.equal(readFileSync(join(sample,'README.md'),'utf8'),original)
      assert.equal(store.one('SELECT count(*) n FROM managed_sessions').n,0)
      console.log('✓ AI 工具安装可用性、模拟授权、分级验证、确认原草稿后执行，新会话更换项目不改派')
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
  if(process.argv[2]==='--child') await child(process.argv[3],process.argv[4])
  else if(process.argv[2]==='--managed') verifyOnboarding(process.argv[4] && resolve(process.argv[4]),false,resolve(process.argv[3]))
  else if(process.argv[2]==='--tools') verifyOnboarding(process.argv[3] && resolve(process.argv[3]),true)
  else verifyOnboarding(process.argv[2] && resolve(process.argv[2]))
}
