import { existsSync, readFileSync, readdirSync, lstatSync, mkdirSync, writeFileSync, copyFileSync, constants } from 'node:fs'
import { join, basename, extname, isAbsolute } from 'node:path'
import { atomicWrite, check, folder, contains, line, configAt, routingOptions } from './common.mjs'
import { vault, syncVault } from './memory.mjs'

export const skinStates = ['idle', 'busy', 'waiting', 'success', 'error', 'sleep', 'happy']
export const defaultSkin = '皮卡丘'
const rotation = ['青柚', '杏仁', '星莓']
export const builtins = [defaultSkin, ...rotation]
export function currentSkin(store, hour = new Date().getHours()) {
  if (!store.get('skinCycle')) return store.get('skin',defaultSkin)
  return hour >= 20 || hour < 6 ? rotation[2] : hour >= 14 ? rotation[1] : rotation[0]
}
export function saveConfig(store, update, current = configAt(store.home)) {
  const merged = { ...current, ...update }
  atomicWrite(join(store.home, 'config.json'), JSON.stringify(merged, null, 2) + '\n')
  store.config = merged
}
export function setSemanticRouting(store, input) {
  const options = routingOptions(input)
  const current = store.demo ? store.config : configAt(store.home)
  if (options.enabled) {
    check(!Object.hasOwn(current.agents, options.agent), '请选择未被自定义程序覆盖的内置 Agent')
    for (const id of options.spaces) store.requireSpace(id)
  }
  if (store.demo) store.config.semanticRouting = options
  else saveConfig(store, { semanticRouting:options },current)
  return options
}
export function switchVault(store, path) {
  check(path, '请选择 Obsidian 库的根目录')
  const destination = folder(path)
  const old = vault(store)
  const target = join(destination, 'SuperPokemon')
  if (old === target) return
  check(!contains(old, target) && !contains(target, old), '请选择另一个库的根目录')
  check(!existsSync(target) || (lstatSync(target).isDirectory() && !readdirSync(target).length),
    '目标已有「SuperPokemon」文件夹和内容，为保留原笔记，请先选择空目录')
  syncVault(store)
  // Copy text only and leave the original vault intact. Regenerate owned indexes at the destination.
  function copy(src, dest, depth) {
    check(depth <= 5, '笔记目录嵌套过深')
    mkdirSync(dest, { recursive: true, mode: 0o700 })
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const next = join(src, entry.name)
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory()) copy(next, join(dest, entry.name), depth + 1)
      else if (entry.isFile() && entry.name.endsWith('.md') && !['概览.md', '工作区.md'].includes(entry.name)) {
        copyFileSync(next, join(dest, entry.name), constants.COPYFILE_EXCL)
      }
    }
  }
  copy(old, target, 0)
  saveConfig(store, { vault: destination })
  for (const s of store.spaces()) store.markDirty(s.id)
  syncVault(store)
}
export function setFeishu(store, input) {
  const enabled = !!input.enabled
  const parse = (value, prefix) => {
    const ids = String(value ?? '').split(/[,，\s]+/u).filter(Boolean)
    check(ids.length <= 200 && ids.every(id => id.startsWith(prefix) && /^[a-zA-Z0-9_-]{4,150}$/.test(id)),
      '请核对 ' + prefix + ' 开头的 ID')
    return [...new Set(ids)]
  }
  const users = parse(input.users, 'ou_')
  const chats = parse(input.chats, 'oc_')
  check(!enabled || users.length > 0, '启用前请先填写用户 open_id 白名单')
  saveConfig(store, { feishu: { enabled, users, chats } })
}

function skinHome(store) {
  const dir = join(store.home, 'skins')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  check(lstatSync(dir).isDirectory(), '皮肤目录无效')
  return dir
}
function imageBytes(path) {
  const info = lstatSync(path)
  check(info.isFile() && info.size <= 2_000_000 && info.size >= 10, '每张 PNG 或 GIF 需要在 2 MB 以内')
  const data = readFileSync(path)
  const png = data.length >= 33 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    data.toString('ascii',12,16) === 'IHDR'
  const gif = /^GIF8[79]a/u.test(data.toString('ascii', 0, 6))
  check(png || gif, '只支持 PNG、GIF 图片')
  const w = png ? data.readUInt32BE(16) : data.readUInt16LE(6)
  const h = png ? data.readUInt32BE(20) : data.readUInt16LE(8)
  check(w && h && w <= 2048 && h <= 2048, '图片边长不得超过 2048 像素')
  return { type: png ? 'png' : 'gif', data }
}
function images(dir) {
  const frames = {}
  let size = 0
  for (const state of skinStates) {
    for (const ext of ['png', 'gif']) {
      const file = join(dir, state + '.' + ext)
      if (!existsSync(file)) continue
      const frame = imageBytes(file)
      size += frame.data.length
      check(size <= 6_000_000, '单套皮肤不能超过 6 MB')
      frames[state] = frame
      break
    }
  }
  check(frames.idle, '缺少 idle.png 或 idle.gif')
  return frames
}
export function addSkin(store, path) {
  check(typeof path === 'string' && isAbsolute(path), '请选择图片或外观目录')
  const file = lstatSync(path).isFile()
  const name = line(basename(path, file ? extname(path) : ''), 32)
  check(/^[\p{L}\p{N}_ -]{1,32}$/u.test(name) && !builtins.includes(name), '请为外观使用不同的中英文名称，可含数字、空格和短横线')
  const frames = file ? {idle:imageBytes(path)} : images(folder(path))
  const dest = join(skinHome(store), name)
  check(!existsSync(dest), '已有同名外观')
  mkdirSync(dest, { mode: 0o700 })
  for (const [state, { type, data }] of Object.entries(frames)) {
    writeFileSync(join(dest, state + '.' + type), data, { flag: 'wx', mode: 0o600 })
  }
  store.set('skin', name)
  store.set('skinCycle',false)
  return name
}
export function skins(store) {
  return [...builtins, ...readdirSync(skinHome(store), { withFileTypes: true })
    .filter(row => row.isDirectory() && !builtins.includes(row.name) && /^[\p{L}\p{N}_ -]{1,32}$/u.test(row.name)).map(r => r.name)]
}
export function getSkin(store, name) {
  if (builtins.includes(name)) return null
  check(skins(store).includes(name), '未找到外观')
  return Object.fromEntries(Object.entries(images(join(skinHome(store), name)))
    .map(([state, file]) => [state, 'data:image/' + file.type + ';base64,' + file.data.toString('base64')]))
}
