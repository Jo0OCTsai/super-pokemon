import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { check, root } from '../src/common.mjs'

// Pinned independently of the build machine's Node installation. Update from
// https://nodejs.org/en/blog/release/v24.24.0 and verify both Apple signatures.
const version = '24.24.0'
const pins = {
  arm64: {
    archive: 'b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960',
    executable: '83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37',
  },
  x64: {
    archive: '9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862',
    executable: '2e7ddcf69ddc3c213d7bf1e9d01cfa979e8b2d55473968f74c3f2f8d7de987b1',
  },
}
const license = '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b'
const team = 'HX7739G8FX'
const run = (bin, args, options = {}) => execFileSync(bin, args, { encoding:'utf8', timeout:30000, ...options })
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')

export function runtimeSource(arch = process.arch) {
  check(Object.hasOwn(pins,arch),'没有此架构的独立运行时')
  const name = 'node-v'+version+'-darwin-'+arch
  return { version, arch, name, url:'https://nodejs.org/dist/v'+version+'/'+name+'.tar.xz',
    ...pins[arch], license, team, minOS:'13.5' }
}

export function verifyPinned(file, digest) {
  check(lstatSync(file).isFile() && sha256(file) === digest,'内置运行时 SHA-256 校验失败，请重新获取官方归档')
}

function unpack(source, stage, archive) {
  const cacheDir = join(root,'.build','runtime')
  const file = source.name+'.tar.xz'
  const cache = join(cacheDir,file)
  const local = join(stage,file)
  if (archive || existsSync(cache)) copyFileSync(archive ? resolve(archive) : cache, local)
  else {
    console.log('下载固定版本运行时 '+source.url)
    run('/usr/bin/curl',['-q','--proto','=https','--fail','--silent','--show-error','--retry','2',
      '--max-time','150','--output',local,source.url],{ timeout:470000 })
  }
  // Validate the private copy before parsing even a single archive member.
  verifyPinned(local,source.archive)
  run('/usr/bin/tar',['-xf',local,'-C',stage,'--strip-components=1',source.name+'/bin/node',source.name+'/LICENSE'])
  const bin = join(stage,'bin/node')
  verifyPinned(bin,source.executable)
  verifyPinned(join(stage,'LICENSE'),source.license)
  run('/usr/bin/codesign',['--verify','--strict','-R=anchor apple generic and identifier "node" and certificate leaf[subject.OU] = "'+team+'"',bin])
  check(run('/usr/bin/lipo',['-archs',bin]).trim()===(source.arch==='arm64'?'arm64':'x86_64'),'运行时架构不匹配')
  check(run('/usr/bin/vtool',['-show-build',bin]).includes('minos '+source.minOS+'\n'),'请核对运行时最低系统版本')
  const links = run('/usr/bin/otool',['-L',bin]).trimEnd().split('\n').slice(1)
  check(links.length && links.every(line=>/^\s+\/(System\/Library\/|usr\/lib\/)/.test(line)),'运行时依赖非系统动态库')
  if (!archive && !existsSync(cache)) {
    mkdirSync(cacheDir,{recursive:true})
    check(lstatSync(cacheDir).isDirectory(),'运行时缓存必须是普通目录')
    renameSync(local,cache)
  }
  return bin
}

// Sign leaf code first. Do not inherit Node's upstream debug or library
// validation exceptions, and never use --deep for signing.
export function signCode(path, identifier, entitlements) {
  const identity = process.env.SPM_SIGN_IDENTITY || '-'
  check(identity==='-' || /^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(identity),'请使用 Developer ID Application 证书全名')
  run('/usr/bin/codesign',['--force','--sign',identity,identity==='-'?'--timestamp=none':'--timestamp',
    '--options','runtime',...(identifier?['--identifier',identifier]:[]),
    ...(entitlements?['--entitlements',entitlements]:[]),path],{timeout:90000})
  run('/usr/bin/codesign',['--verify','--strict','--deep',path])
}

export function probeRuntime(bin, source = runtimeSource()) {
  const result = run(bin,['-e',`
    const db = new (require('node:sqlite').DatabaseSync)(':memory:')
    db.exec('CREATE TABLE test(value TEXT); BEGIN')
    if (!db.isTransaction) throw new Error('SQLite transaction support')
    db.prepare('INSERT INTO test VALUES (?)').run('超级精灵')
    db.exec('COMMIT')
    const {value,sqlite} = db.prepare('SELECT value,sqlite_version() AS sqlite FROM test').get()
    db.close()
    const { Worker } = require('node:worker_threads')
    new Worker("require('node:worker_threads').parentPort.postMessage(1)",{eval:true})
      .on('message', n => console.log(JSON.stringify({node:process.versions.node,arch:process.arch,value,sqlite,n})))
  `],{env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}})
  const info = JSON.parse(result)
  check(info.node===source.version && info.arch===source.arch && info.value==='超级精灵' && info.sqlite && info.n===1,
    '运行时版本、SQLite 或工作线程自检失败')
  return info.sqlite
}

export function bundleRuntime(contents, stage) {
  const source = runtimeSource()
  const original = unpack(source,stage,process.env.SPM_NODE_ARCHIVE)
  const bin = join(contents,'MacOS/spm-runtime')
  const resources = join(contents,'Resources')
  copyFileSync(original,bin)
  copyFileSync(join(stage,'LICENSE'),join(resources,'Node-LICENSE.txt'))
  const entitlements = join(stage,'runtime.plist')
  writeFileSync(entitlements,`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>
`)
  signCode(bin,'super-pokemon.runtime',entitlements)
  const sqlite = probeRuntime(bin,source)
  const manifest = { ...source, sqlite, bundledSha256:sha256(bin) }
  writeFileSync(join(resources,'runtime.json'),JSON.stringify(manifest,null,2)+'\n')
  console.log('✓ Node.js '+source.version+' '+source.arch+' · SQLite '+sqlite+' · 官方签名、许可、动态库与工作线程')
  return manifest
}
