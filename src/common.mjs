import { existsSync, mkdirSync, realpathSync, statSync, chmodSync, renameSync, writeFileSync, readFileSync, lstatSync, accessSync, linkSync, unlinkSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, isAbsolute, relative, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const cli = join(root, 'bin/super-pokemon.mjs')
export const agentIds = ['codex', 'claude', 'pi', 'dsh', 'zcode', 'qoder']
export const defaultHome = () => resolve(process.env.SUPER_POKEMON_HOME || join(homedir(), '.super-pokemon'))
export const defaults = () => ({
  vault: '', parallel: 2, timeoutSeconds: 1200, agents: {},
  feishu: { enabled: false, users: [], chats: [] },
  semanticRouting: { enabled: false, agent: 'codex', spaces: [] },
})
export const now = () => Date.now()
export function check(value, message) {
  if (!value) throw new Error(message)
  return value
}

const stripControls = text => text.replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F\p{Bidi_Control}]/gu, '')
export function clean(text, max = 4000) {
  return typeof text === 'string' ? stripControls(text).trim().slice(0, max) : ''
}
export function line(text, max = 120) {
  return clean(text, max * 2).replace(/\s+/gu, ' ').slice(0, max)
}
// Register names, never values, of explicitly granted model credentials.
// Also catch a raw value when an Agent echoes it without a key prefix.
const protectedRefs=new Set()
export function protectReferences(names=[]) {
  for (const name of names) protectedRefs.add(name)
}
export function redactReferences(text) {
  for (const name of protectedRefs) {
    const value=process.env[name]
    if (value?.length>=8 && text.includes(value)) text=text.replaceAll(value,'[凭据已隐藏]')
  }
  return text
}
export function redact(input) {
  // Redact the same spelling that will remain after cleaning for display.
  return redactReferences(stripControls(String(input ?? '')))
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi, '[私钥已隐藏]')
    .replace(/(?:密码|口令|密钥|访问令牌|认证令牌|刷新令牌|会话令牌|授权码|认证凭据)["'”]?[ \t]*[:=：][^\n]*/g, '[认证信息已隐藏]')
    .replace(/\b(?:(?:set-)?cookie|(?:proxy-)?authorization)["']?[ \t]*[:=：][^\n]*/gi, '[认证信息已隐藏]')
    .replace(/(\b(?:[\w-]{1,128}[_-])?(?:api[ _-]?key|(?:(?:access|refresh|id|session|auth)[ _-]?)?token|password|(?:client[ _-]?)?secret|credentials?)[ \t]*(?:["'][ \t]*)?[:=：][ \t]*|--(?:api-key|password|access-token|token|cookie)[ \t]+)(?:"(?:[^"\\\n]|\\.)*(?:"|$)|'(?:[^'\\\n]|\\.)*(?:'|$)|(?:(?:Bearer|Basic)[ \t]+)?[^\s,}]+)/gim, '$1[已隐藏]')
    .replace(/(\b(?:https?|ssh|postgres(?:ql)?|redis|mysql|mongodb(?:\+srv)?):\/\/[^/\s@:]+:)[^\s/@]+@/gi, '$1[已隐藏]@')
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_\w{15,}|github_pat_\w{12,}|xox[bapr]-[\w-]{12,}|Bearer[ \t]+\S+|Basic[ \t]+[a-z0-9+/]{16,}={0,2}|eyJ[\w-]{5,512}\.[\w-]+\.[\w-]+|AKIA[A-Z0-9]{16})/gi, '[凭据已隐藏]')
}
export function privateDir(path) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 })
  const info = lstatSync(path)
  check(info.isDirectory() && (!process.getuid || info.uid === process.getuid()), '数据目录必须为当前用户拥有的普通目录')
  check((info.mode & 0o077) === 0 || process.platform === 'win32', '请为超级精灵指定独立的私有目录，权限为 700')
  return realpathSync(path)
}
export function atomicWrite(path, body) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 })
  try { renameSync(tmp, path) }
  catch (error) { try { unlinkSync(tmp) } catch { /* keep original error */ } throw error }
}
export function routingOptions({ enabled, agent, spaces }) {
  check(typeof enabled === 'boolean', '语义路由开关无效')
  check(agentIds.includes(agent), '语义路由只支持内置 Agent')
  check(Array.isArray(spaces) && spaces.length <= 12 && (!enabled || spaces.length) &&
    new Set(spaces).size === spaces.length, '启用语义路由时请选择 1 至 12 个不同的工作区')
  const ids = spaces.map(id=>bound('语义路由工作区 ID', id))
  // The model has to return the real ID, so a sensitive ID cannot be redacted.
  check(!enabled || ids.every(id=>redact(id)===id), '语义路由工作区 ID 疑似包含凭据，请移除该工作区的授权')
  return { enabled, agent, spaces:ids }
}
export function configAt(home) {
  const path = join(home, 'config.json')
  const initial = defaults()
  if (!existsSync(path)) {
    // Publish a complete file atomically without replacing a concurrent
    // client's configuration. Opening the final name with wx exposes an
    // empty file to other clients until the first write finishes.
    const temp = path + '.' + randomUUID() + '.tmp'
    writeFileSync(temp, JSON.stringify(initial, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    try { linkSync(temp, path) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    finally { unlinkSync(temp) }
  }
  check(lstatSync(path).isFile() && statSync(path).size <= 1024 * 1024, 'config.json 应为 1 MB 以内的普通文件')
  let raw
  try { raw = JSON.parse(readFileSync(path, 'utf8')) }
  catch { throw new Error('config.json 格式有误或不可读，请检查 JSON 语法和权限') }
  check(raw && typeof raw === 'object' && !Array.isArray(raw), 'config.json 顶层必须是对象')
  const config = { ...initial, ...raw, feishu: { ...initial.feishu, ...raw.feishu } }
  check(config.semanticRouting && typeof config.semanticRouting === 'object' && !Array.isArray(config.semanticRouting),
    'config.json 的语义路由配置 semanticRouting 应为对象')
  config.semanticRouting = routingOptions({ ...initial.semanticRouting, ...config.semanticRouting })
  for (const [key, min, max] of [['parallel', 1, 8], ['timeoutSeconds', 1, 86400]]) {
    check(Number.isInteger(config[key]) && config[key] >= min && config[key] <= max, 'config.json 的 ' + key + ' 超出范围')
  }
  check(typeof config.feishu.enabled === 'boolean', '飞书开关无效')
  for (const field of ['users', 'chats']) check(Array.isArray(config.feishu[field]) &&
    config.feishu[field].every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,150}$/.test(id)), '飞书白名单无效')
  if (config.feishu.enabled) check(config.feishu.users.length, '启用飞书前请填写 users 白名单')
  check(typeof config.vault === 'string' && (!config.vault || isAbsolute(config.vault)), 'vault 需为绝对路径')
  check(config.agents && typeof config.agents === 'object' && !Array.isArray(config.agents), 'agents 无效')
  for (const [id, agent] of Object.entries(config.agents)) {
    check(/^[a-z][a-z0-9_-]{0,24}$/.test(id) && !Object.hasOwn(Object.prototype,id) && validBin(agent?.bin), 'Agent 名称或可执行文件无效')
    check(Array.isArray(agent.args) && agent.args.every(arg => typeof arg === 'string' && !arg.includes('\0')), 'Agent args 必须是静态字符串数组')
    if (Object.hasOwn(agent,'acp')) {
      const {acp}=agent
      check(acp && typeof acp==='object' && typeof acp.version==='string' && acp.version.length<=64 &&
        Object.keys(acp).every(k=>['version','plan','work'].includes(k)) &&
        ['plan','work'].some(k=>Array.isArray(acp[k])) && ['plan','work'].every(k=>!Object.hasOwn(acp,k) ||
          Array.isArray(acp[k]) && acp[k].every(arg=>typeof arg==='string' && !arg.includes('\0'))),
        '自定义 ACP 需配置 version 和对应模式的固定参数')
    }
    check(!Object.hasOwn(agent,'passEnv') || Array.isArray(agent.passEnv) && agent.passEnv.every(k=>
      typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)), 'Agent passEnv 只能列出需要传给本机程序的环境变量名')
  }
  return config
}
export const validBin = bin => typeof bin === 'string' && /^(?:[a-zA-Z0-9_.-]+|\/[^\x00-\x1f]+)$/.test(bin) && !bin.startsWith('-')
export function which(bin) {
  if (!validBin(bin)) return
  for (const dir of isAbsolute(bin) ? [''] : (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
    const path = dir ? join(dir, bin) : bin
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch { /* try the next PATH entry */ }
  }
}
export const contains = (root, path) => {
  const sub = relative(root, path)
  return sub !== '..' && !sub.startsWith('../') && !sub.startsWith('..\\') && !isAbsolute(sub)
}
export const foldedPath = path => path.normalize('NFC').toLowerCase()

// v2 stored the caller's case on insensitive volumes. Resolve the recorded
// spelling, but never follow a registration that was replaced with a link.
export function registeredRoot(path) {
  try { if (realpathSync(path) === path) return realpathSync.native(path) }
  catch { /* missing or offline */ }
}
export function folder(path) {
  check(typeof path === 'string' && isAbsolute(path) && !/[\x00-\x1f]/.test(path), '请选择绝对路径')
  const real = realpathSync(path)
  check(statSync(real).isDirectory(), '工作区必须是目录')
  return real
}
export function bound(tag, id) {
  check(typeof id === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(id) && id !== 'personal', tag + ' 需以小写字母开头，仅含小写字母、数字、-、_，且不能是 personal')
  return id
}
export function mode600(path) { chmodSync(path, 0o600) }
