import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeSource, verifyPinned, bundleRuntime, probeRuntime } from '../scripts/bundle-runtime.mjs'
import { desktopRuntime, searchPath } from '../src/runtime.mjs'
import { fixture } from './fixture.mjs'

test('运行时 · 固定来源、归档、原始文件、许可证与签名团队，未覆盖架构拒绝打包',()=>{
  for (const arch of ['arm64','x64']) {
    const source=runtimeSource(arch)
    assert.equal(source.url,'https://nodejs.org/dist/v'+source.version+'/node-v'+source.version+'-darwin-'+arch+'.tar.xz')
    for(const field of ['archive','executable','license']) assert.match(source[field],/^[a-f0-9]{64}$/)
    assert.equal(source.team,'HX7739G8FX')
    assert.equal(source.minOS,'13.5')
  }
  assert.notEqual(runtimeSource('x64').archive,runtimeSource('arm64').archive)
  assert.throws(()=>runtimeSource('ia32'),/架构/)
})

test('运行时 · 归档在解压和执行前必须通过固定 SHA-256 校验',t=>{
  const {root}=fixture(t)
  const file=join(root,'wrong.tar.xz'),link=join(root,'alias'),stage=join(root,'stage')
  writeFileSync(file,'wrong')
  symlinkSync(file,link)
  const digest=createHash('sha256').update('wrong').digest('hex')
  verifyPinned(file,digest)
  assert.throws(()=>verifyPinned(link,digest),/SHA-256/)
  assert.throws(()=>verifyPinned(file,runtimeSource().archive),/SHA-256/)
  const before=process.env.SPM_NODE_ARCHIVE
  process.env.SPM_NODE_ARCHIVE=file
  mkdirSync(stage)
  try {
    assert.throws(()=>bundleRuntime(join(root,'Contents'),stage),/SHA-256/)
    assert.ok(!existsSync(join(stage,'bin')))
    assert.ok(!existsSync(join(root,'Contents')))
  } finally {
    if(before===undefined) delete process.env.SPM_NODE_ARCHIVE
    else process.env.SPM_NODE_ARCHIVE=before
  }
})

test('运行时 · 源码与插件继续使用自己的 Node，清理宿主选项，SQLite 和工作线程真实可用',t=>{
  const {root}=fixture(t)
  const target=desktopRuntime(root)
  assert.equal(target.bin,process.execPath)
  assert.equal(target.env.SUPER_POKEMON_HOME,root)
  assert.equal(target.env.NODE_OPTIONS,undefined)
  assert.equal(target.env.ELECTRON_RUN_AS_NODE,undefined)
  assert.ok(!searchPath({PATH:'bad:./:relative'}).split(':').some(path=>!path.startsWith('/')))
  assert.match(probeRuntime(target.bin,{version:process.versions.node,arch:process.arch}),/^3\./)
})

test('运行时 · 从访达启动也能找到安装在用户目录的 Docker CLI',{skip:process.platform!=='darwin'},t=>{
  const {root}=fixture(t)
  const before=process.env.HOME
  t.after(()=>{process.env.HOME=before})
  process.env.HOME=root
  const bin=join(root,'.docker','bin')
  mkdirSync(bin,{recursive:true})
  const dirs=searchPath({PATH:'/usr/bin:/bin'}).split(':')
  assert.ok(dirs.includes(bin))
  assert.ok(dirs.indexOf(bin)>dirs.indexOf('/usr/bin'))
})
