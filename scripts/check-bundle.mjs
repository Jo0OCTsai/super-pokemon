// Verify the *extracted* application, separately from the build-time checks.
// Destructive negative tests are confined to a throwaway copy.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeSource, verifyPinned } from './bundle-runtime.mjs'
import { isolation } from './smoke-onboarding.mjs'

export function verifyBundle(bundle,env) {
  const dir=mkdtempSync(join(env.HOME,'检查应用 '))
  const contents=join(bundle,'Contents')
  const runtime=join(contents,'MacOS/spm-runtime')
  const launcher=join(contents,'MacOS/SuperPokemon')
  const cli=join(contents,'Resources/bin/super-pokemon.mjs')
  const source=runtimeSource()
  const {sqlite,bundledSha256,...manifest}=JSON.parse(readFileSync(join(contents,'Resources/runtime.json'),'utf8'))
  assert.deepEqual(manifest,source)
  assert.match(sqlite,/^3\./)
  verifyPinned(runtime,bundledSha256)
  verifyPinned(join(contents,'Resources/Node-LICENSE.txt'),source.license)
  const run=(file,args,options={})=>execFileSync(file,args,{encoding:'utf8',env,cwd:dir,timeout:20000,
    stdio:['ignore','pipe','pipe'],...options})
  const get=key=>run('/usr/bin/plutil',['-extract',key,'raw',join(contents,'Info.plist')]).trim()
  assert.equal(get('SPMRuntimeSHA256'),bundledSha256)
  assert.equal(get('SPMRuntimeVersion'),source.version)
  assert.equal(get('SPMMilestone'),'M2B')
  assert.equal(get('LSMinimumSystemVersion'),source.minOS)
  run('/usr/bin/codesign',['--verify','--strict','--deep',bundle])
  for(const binary of [launcher,runtime]) {
    assert.ok(lstatSync(binary).isFile())
    const signature=spawnSync('/usr/bin/codesign',['-dv','--verbose=4',binary],{encoding:'utf8',env})
    assert.equal(signature.status,0)
    assert.match(signature.stderr,/flags=.*\bruntime\b/)
    const arch=run('/usr/bin/lipo',['-archs',binary]).trim()
    assert.equal(arch,process.arch==='arm64'?'arm64':'x86_64')
    const libraries=run('/usr/bin/otool',['-L',binary]).trimEnd().split('\n').slice(1)
    assert.ok(libraries.length && libraries.every(line=>/^\s+\/(System\/Library\/|usr\/lib\/)/.test(line)),libraries.join('\n'))
  }
  const entitlements=run('/usr/bin/codesign',['-d','--entitlements','-','--xml',runtime])
  assert.deepEqual(JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:entitlements,stdio:'pipe'})),
    {'com.apple.security.cs.allow-jit':true})
  const bare={...env,HOME:dir,CFFIXED_USER_HOME:dir,SUPER_POKEMON_HOME:join(dir,'profile'),PATH:'/usr/bin:/bin',TMPDIR:dir}
  const poison={...bare,NODE_OPTIONS:'--invalid-option-from-host',NODE_PATH:dir,ELECTRON_RUN_AS_NODE:'1'}
  const isolated=(file,args,env=bare)=>run('/usr/bin/sandbox-exec',['-p',isolation,file,...args],{env})
  assert.deepEqual(JSON.parse(isolated(launcher,['--check-runtime'],poison)),{node:source.version,sqlite,arch:process.arch})
  assert.equal(isolated(runtime,[cli,'--version']).trim(),get('CFBundleVersion'))
  const plist=isolated(runtime,[cli,'service','print'])
  const xml=JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:plist,stdio:'pipe'}))
  assert.deepEqual(xml.ProgramArguments,[runtime,cli,'start'])
  assert.ok(!xml.EnvironmentVariables.PATH.split(':').includes(join(contents,'MacOS')))
  const broken=join(dir,'损坏样本.app')
  cpSync(bundle,broken,{recursive:true})
  const copy=join(broken,'Contents/MacOS/spm-runtime')
  const check=()=>{
    const failure=spawnSync(join(broken,'Contents/MacOS/SuperPokemon'),['--check-runtime'],{env,cwd:dir,timeout:10000,encoding:'utf8'})
    assert.equal(failure.status,1,failure.stderr)
    assert.match(failure.stderr,/应用文件缺失或损坏/)
  }
  rmSync(copy)
  check()
  symlinkSync(runtime,copy)
  check()
  rmSync(copy)
  writeFileSync(copy,'#!/bin/sh\nexit 0\n',{mode:0o700})
  check()
  rmSync(dir,{recursive:true,force:true})
  console.log('✓ ZIP 内运行时、完整许可、签名、权限、系统动态库、SQLite、登录项预览与缺失/替换/链接拒绝')
  return runtime
}
