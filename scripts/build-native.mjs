import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root, check } from '../src/common.mjs'

export function buildNative(directory = process.env.SPM_BUILD_DIR || join(root, '.build','m2b','native')) {
  check(process.platform === 'darwin', '浮窗支持 macOS；其他系统可用 start --headless')
  const source = join(root, 'native', 'SuperPokemon.swift')
  const platform = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx13.0'
  const stamp = createHash('sha256').update(readFileSync(source)).update(platform).digest('hex').slice(0, 12)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const target = join(directory, 'SuperPokemon-' + stamp)
  if (existsSync(target)) return target
  const tmp = target + '.' + process.pid
  const res = spawnSync('/usr/bin/swiftc', ['-swift-version', '5', '-target', platform, '-O', '-module-cache-path', join(directory, 'modules'),
    '-framework', 'AppKit', '-framework', 'WebKit', source, '-o', tmp], { stdio: 'inherit' })
  check(res.status === 0, '请检查 Xcode Command Line Tools 和 swiftc')
  renameSync(tmp, target)
  return target
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(buildNative())
}
