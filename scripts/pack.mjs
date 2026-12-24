import { mkdirSync, existsSync, mkdtempSync, cpSync, copyFileSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { root, check } from '../src/common.mjs'
import { sessionClientVersion } from '../src/session-spec.mjs'
import { missionGuides, missionResources, onboardingGuides, onboardingResources, releaseDirectory } from './release-files.mjs'
import { bundleRuntime, signCode } from './bundle-runtime.mjs'
import { buildIcon } from './icons.mjs'
import { prepareKitLinks,checkManualLinks } from './manual-links.mjs'
import { buildNative } from './build-native.mjs'

const meta=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
check(/^\d+\.\d+\.\d+$/.test(meta.version),'请核对发行版本号')
const dist=releaseDirectory(meta.version)
const build=join(root,'.build','m2b')
for(const dir of [join(root,'dist'),dist,build]) {
  mkdirSync(dir,{recursive:true})
  check(lstatSync(dir).isDirectory(),'构建目录必须是普通目录')
}
const stage=mkdtempSync(join(build,'package-'))
const run=(bin,args,cwd=root)=>execFileSync(bin,args,{cwd,encoding:'utf8',timeout:90000})
const checksum=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
try {
  check(meta.version===sessionClientVersion,'Agent 握手版本与包版本不一致')
  checkManualLinks(root)
  const content=join(stage,'source')
  mkdirSync(content)
  const manifest=JSON.parse(run('npm',['pack','--ignore-scripts','--dry-run','--json']))[0]
  for(const file of manifest.files) cpSync(join(root,file.path),join(content,file.path))
  const helper='native/SuperPokemon-'+process.platform+'-'+process.arch
  // Compile once in this private stage. A stale or modified cached desktop
  // helper must never become the executable that gets packaged and signed.
  const buildDir=join(stage,'native-helper')
  const native=process.platform==='darwin' && buildNative(buildDir)
  if (process.platform==='darwin') {
    copyFileSync(native,join(content,helper))
    signCode(join(content,helper),'super-pokemon.helper')
  }
  const pack=JSON.parse(run('npm',['pack','--ignore-scripts','--json','--pack-destination',stage],content))[0]
  rmSync(content,{recursive:true})
  if (process.platform==='darwin') check(pack.files.some(f=>f.path===helper && (f.mode&0o111)),'插件预编译组件不可执行')
  const archive=pack.filename
  check(archive===meta.name+'-'+meta.version+'.tgz','压缩包名称无效')
  check(pack.files.every(f=>!/(^|\/)(node_modules|\.build|\.env|\.git|dist|state.sqlite|test)(\/|$)/.test(f.path)),'包中包含构建数据')
  check(!pack.files.some(f=>/(^|\/)(spm-runtime|node|Node-LICENSE.txt|runtime.json)$/.test(f.path)),'插件不应捆绑应用运行时')
  for (const name of [...missionResources,...missionGuides,...onboardingResources,...onboardingGuides,'scripts/build-native.mjs','native/SuperPokemon.swift','src/plugin.mjs',
    'src/targets.mjs','src/transport.mjs','src/process.mjs','web/targets.js',
    'bin/spm-runner.mjs','src/runner-client.mjs','src/runner-contract.mjs','src/runner-wire.mjs',
    'src/runner-service.mjs','src/runner-store.mjs','src/runner-runtime.mjs','src/runner-worker.mjs',
    'src/runner-sync.mjs','docs/runner.md','examples/runner-policy.json','src/runner-sessions.mjs','src/runner-checks.mjs',
    'src/sessions.mjs','src/session-schema.mjs','src/session-worker.mjs','src/session-spec.mjs','src/session-wire.mjs',
    'src/session-driver.mjs','src/session-interaction.mjs','src/session-permissions.mjs','src/session-ledger.mjs',
    'src/session-codex.mjs','src/session-acp.mjs','src/session-cli.mjs','src/session-demo.mjs',
    'web/sessions.js','web/sessions.css','docs/sessions.md','docs/approvals.md',
    'src/environments.mjs','src/environment-schema.mjs','src/environment-cli.mjs','src/environment-demo.mjs',
    'src/environment-fs.mjs','src/environment-paths.mjs','src/environment-ledger.mjs','src/environment-worker.mjs','src/environment-policy.mjs',
    'src/environment-provider.mjs','src/worktrees.mjs','src/artifact-store.mjs','src/managed-docker.mjs',
    'src/runner-environment-admin.mjs','src/runner-environment-service.mjs','src/runner-environment-client.mjs',
    'src/runner-environment-policy.mjs','web/environments.js','web/environments.css','web/environment-choice.js','web/artifacts.js',
    'docs/environments.md','docs/artifacts.md','docs/environment-design.md','docs/verification-0.9.0.md','docs/screens/env-native-review.png',
    'examples/environment-config.json','examples/runner-environments.json',
    'src/harness.mjs','src/protocol.mjs','src/agent-events.mjs','src/activity.mjs','web/timeline.js',
    'src/monitor.mjs','src/records.mjs','src/semantic.mjs','src/bubbles.mjs','web/bubbles.js','web/pet.js','web/pet.html',
    'web/routing.js','web/monitor.js','web/monitor.css','web/pikatail-256.png',
    'web/pikachu/idle.png','web/pikachu/idle.gif','locale/zh.json','cordis.patch.yml'])
    check(pack.files.some(f=>f.path===name),'缺少 '+name)
  const files=[archive]
  if(process.platform==='darwin') {
    const bundle=join(stage,'super-pokemon.app','Contents')
    const res=join(bundle,'Resources')
    const exe=join(bundle,'MacOS')
    mkdirSync(res,{recursive:true})
    mkdirSync(exe,{recursive:true})
    copyFileSync(native,join(exe,'SuperPokemon'))
    copyFileSync(buildIcon(buildDir),join(res,'SuperPokemon.icns'))
    const runtime=bundleRuntime(bundle,buildDir)
    rmSync(buildDir,{recursive:true,force:true})
    for (const file of pack.files) {
      if (file.path===helper) continue
      if (!/^(bin|src|native|web|scripts)\//.test(file.path) && file.path!=='package.json') continue
      cpSync(join(root,file.path),join(res,file.path))
    }
    const plist=join(bundle,'Info.plist')
    const props={
      CFBundleName:'Super Pokémon',CFBundleDisplayName:'Super Pokémon',CFBundleIdentifier:'super-pokemon',
      CFBundlePackageType:'APPL',CFBundleInfoDictionaryVersion:'6.0',CFBundleExecutable:'SuperPokemon',
      CFBundleVersion:meta.version,CFBundleShortVersionString:meta.version,CFBundleIconFile:'SuperPokemon',
      SPMMilestone:'M2B',
      CFBundleDevelopmentRegion:'zh_CN',NSPrincipalClass:'NSApplication',LSMinimumSystemVersion:runtime.minOS,
      SPMRuntimeSHA256:runtime.bundledSha256,SPMRuntimeVersion:runtime.version,
    }
    writeFileSync(plist,[
      '<?xml version="1.0" encoding="UTF-8"?>','<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      ...Object.entries(props).map(([k,v])=>'<key>'+k+'</key><string>'+v+'</string>'),
      '<key>LSUIElement</key><true/>','<key>NSHighResolutionCapable</key><true/>','</dict></plist>','',
    ].join('\n'))
    const app=join(stage,'super-pokemon.app')
    run('/usr/bin/plutil',['-lint',plist])
    signCode(app)
    run(join(exe,'SuperPokemon'),['--check-runtime'])
    const zip='super-pokemon-'+meta.version+'-macOS-'+process.arch+'.zip'
    const command='安装到 dsh Desktop.command'
    writeFileSync(join(stage,command),readFileSync(join(root,'scripts/desktop.command'),'utf8').replace('__SUPER_POKEMON_ARCHIVE__',archive),{mode:0o755})
    const demo='启动演示.command'
    writeFileSync(join(stage,demo),'#!/bin/zsh -f\nset -eu\ncd -- "$(dirname -- "$0")"\nexec "./super-pokemon.app/Contents/MacOS/SuperPokemon" --demo\n',{mode:0o755})
    const kit=join(stage,'kit')
    mkdirSync(kit)
    for (const name of [archive,command,demo,'super-pokemon.app']) cpSync(join(stage,name),join(kit,name),{recursive:true})
    for (const name of ['docs','examples']) cpSync(join(root,name),join(kit,name),{recursive:true,filter:p=>!p.endsWith('.DS_Store')})
    for (const name of ['CHANGELOG.md','README.md']) copyFileSync(join(root,name),join(kit,name))
    copyFileSync(join(res,'Node-LICENSE.txt'),join(kit,'Node-LICENSE.txt'))
    copyFileSync(join(root,'scripts/quick-start.md'),join(kit,'开始使用.md'))
    prepareKitLinks(kit)
    checkManualLinks(kit,true)
    // Mark Unicode entry names explicitly and omit per-file AppleDouble metadata.
    execFileSync('/usr/bin/tar',['--format=zip','--options','zip:hdrcharset=UTF-8',
      '--no-mac-metadata','--no-xattrs','--no-acls','-cf',join(stage,zip),'--',...readdirSync(kit).sort()],
    {cwd:kit,timeout:90000,env:{...process.env,COPYFILE_DISABLE:'1',LC_ALL:'en_US.UTF-8'}})
    rmSync(kit,{recursive:true})
    files.push(zip,command,demo)
  }
  writeFileSync(join(stage,'SHA256SUMS'),files.map(name=>checksum(join(stage,name))+'  '+name+'\n').join(''))
  for(const name of readdirSync(stage)) {
    const dest=join(dist,name)
    const src=join(stage,name)
    if(existsSync(dest) && lstatSync(dest).isDirectory()) {
      const info=join(dest,'Contents/Info.plist')
      check(name==='super-pokemon.app' && existsSync(info) && readFileSync(info,'utf8').includes('<key>CFBundleIdentifier</key><string>super-pokemon</string>'),'已有其他同名文件夹，请选择不同输出目录')
      const old=join(stage,'previous.app')
      renameSync(dest,old)
      try { renameSync(src,dest) } catch (e) { renameSync(old,dest);throw e }
    } else renameSync(src,dest)
    console.log('✓ '+dest)
  }
} finally { rmSync(stage,{recursive:true,force:true}) }
