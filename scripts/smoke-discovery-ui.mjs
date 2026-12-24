import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { isolation } from './smoke-onboarding.mjs'
import { samples } from './discovery-samples.mjs'

async function verify(bundle,mode) {
  const manual=mode!=='history',decline=mode==='decline'
  const resources=bundle?join(bundle,'Contents/Resources'):root
  const runtime=bundle?join(bundle,'Contents/MacOS/spm-runtime'):process.execPath
  const binary=bundle?join(bundle,'Contents/MacOS/SuperPokemon'):buildNative()
  const screens=resolve(process.env.SPM_UI_SCREEN_DIR || join(root,'.build','m2b','screens'))
  const f=samples()
  try {
    const {base,projects,env}=f
    const scanned=f.make('开发目录')
    if (manual) {
      env.PATH='/usr/bin:/bin'
      if (decline) {
        // A visible sentinel CLI. An accidental invocation would fail.
        writeFileSync(join(base,'codex'),'#!/bin/sh\ntouch "$HOME/unexpected"\nexit 42\n',{mode:0o700})
        env.PATH=base+':'+env.PATH
      } else {
        for (let i=0;i<100;i++) f.make('开发目录/示例 '+i,{'go.mod':''})
        for (let i=0;i<1600;i++) f.make('开发目录/普通文件夹/空目录 '+i)
        f.make('开发目录/node_modules/无关',{'package.json':'{}'})
      }
    } else {
      await f.codex()
      if (f.paths.pi) await f.pi()
      if (f.paths.dsh) await f.dsh()
      if (f.paths.claude && env.SPM_CLAUDE_SDK) f.claude()
    }
    cpSync(join(resources,'web'),join(base,'web'),{recursive:true})
    mkdirSync(screens,{recursive:true})
    const data={manual,decline,projects,scanned,missing:join(base,'尚未挂载'),home:base}
    f.make('scripts',{'ui-suite.js':'const fixture='+JSON.stringify(data)+';\n'+readFileSync(join(root,'scripts/ui-discovery.js'),'utf8')})
    writeFileSync(join(base,'host'),'#!/bin/sh\nexec "$SPM_BINARY" --bridge "$HOME/web" --show --test "$SPM_SCREENS"\n',{mode:0o700})
    // Only the empty machine uses an outer sandbox. Real adapters must
    // create their own per-source macOS sandbox; nesting would fail closed.
    const cmd=[runtime,join(root,'scripts/smoke-discovery-ui.mjs'),'--child',resources,mode]
    const [bin,...args]=manual?['/usr/bin/sandbox-exec','-p',isolation,...cmd]:cmd
    const res=spawnSync(bin,args,{cwd:base,stdio:'inherit',timeout:100000,
      env:{...env,SPM_BINARY:binary,SPM_SCREENS:screens}})
    assert.equal(res.status,0,res.error?.message || '发现项目界面回归失败')
  } finally {f.close()}
}
async function child(resources,mode) {
  const manual=mode!=='history'
  const base=process.cwd()
  assert.match(base,/^\/private\/tmp\/spm-[a-zA-Z0-9]{6}$/)
  assert.equal(process.env.HOME,base)
  assert.equal(process.env.SUPER_POKEMON_HOME,join(base,'store'))
  const load=name=>import(pathToFileURL(join(resources,'src',name+'.mjs')))
  const {Store}=await load('store')
  const {startDaemon}=await load('daemon')
  const {availability}=await load('harness')
  const store=new Store()
  try {
    if (mode==='manual') assert.ok(Object.values(availability(store)).every(t=>!t.path))
    if (mode==='decline') assert.equal(availability(store).codex.path,join(base,'codex'))
    const app=startDaemon(store,{show:true,binary:join(base,'host'),testDir:process.env.SPM_SCREENS,pollMs:80,
      runner:async()=>assert.fail('不得执行任何任务')})
    assert.equal(await app.done,0,'工作台测试脚本失败')
    assert.equal(store.spaces().length,3)
    assert.ok(store.spaces().every(s=>s.mode==='plan' && !s.personal && s.root.startsWith(base+'/')))
    assert.equal(store.job(1).status,'proposed')
    assert.equal(store.job(1).agent,manual?null:'codex')
    assert.equal(store.job(1).plan,null)
    assert.ok(!readdirSync(base).includes('unexpected'))
    for (const table of ['notes','execution_records','execution_runs','managed_sessions','session_requests','plans'])
      assert.equal(store.one('SELECT count(*) n FROM '+table).n,0)
    for (const file of readdirSync(store.home).filter(f=>f.startsWith('state.sqlite')))
      assert.ok(!readFileSync(join(store.home,file)).includes('MUST-STAY-PRIVATE'))
    console.log(mode==='decline'?'✓ 已检测到程序但拒绝读取历史，从空库手动接入、预览、保存草稿':
      manual?'✓ 无工具手动接入、取消、原生粘贴板拖入、批量恢复、无工具草稿':'✓ 真实工具记录、批量登记、推荐与改选、预览、转工作台待确认')
  } finally {store.close()}
}
if (process.argv[2]==='--child') await child(process.argv[3],process.argv[4])
else {
  const bundle=process.argv[2] && resolve(process.argv[2])
  if (!process.env.SPM_ONLY_HISTORY) {
    await verify(bundle,'manual')
    await verify(bundle,'decline')
  }
  if (!process.env.SPM_ONLY_MANUAL) await verify(bundle,'history')
}
