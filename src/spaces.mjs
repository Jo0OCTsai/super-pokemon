import { existsSync, realpathSync, lstatSync, openSync, closeSync, fstatSync, readSync, constants } from 'node:fs'
import { basename, join, isAbsolute, posix } from 'node:path'
import { bound, folder, check, line, clean, redact, contains, now } from './common.mjs'

const known = ['AGENTS.md', 'README.md', 'README.zh.md', 'CLAUDE.md', 'MEMORY.md', 'CONTRIBUTING.md',
  'docs/index.md', 'docs/README.md', 'docs/architecture.md', 'docs/decisions/README.md', '.github/copilot-instructions.md']
const markers = ['.git', 'package.json', 'go.mod', 'pyproject.toml', 'Cargo.toml', 'pom.xml', 'Package.swift']

export function documentPath(root, ref) {
  check(typeof ref === 'string' && ref.length <= 400 && !isAbsolute(ref) &&
    !ref.split('/').some(part => ['..', '.', ''].includes(part)) &&
    !/[\x00-\x1f\\]/.test(ref) && /\.(md|mdx|txt|rst)$/i.test(ref), '引用仅支持工作区内的相对文档路径')
  const full = join(root, ref)
  check(contains(root, full), '引用超出工作区')
  return full
}

// Read only the head of a regular, in-bounds file. Skip missing files and symlinks.
export function excerpt(root, ref, bytes = 12288) {
  let fd
  try {
    const path = documentPath(root, ref)
    if (!lstatSync(path).isFile() || !contains(root, realpathSync(path))) return ''
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return ''
    const buf = Buffer.alloc(bytes)
    const length = readSync(fd, buf, 0, bytes, 0)
    const data = buf.toString('utf8', 0, length)
    if (data.includes('\0')) return ''
    return clean(redact(data), bytes)
  } catch { return '' }
  finally { if (fd !== undefined) closeSync(fd) }
}

export function inspectLocal(path) {
  const root = folder(path)
  const refs = known.filter(ref => Boolean(excerpt(root, ref, 400)))
  const found = markers.filter(marker => existsSync(join(root, marker)))
  const readme = refs.find(ref => ref.startsWith('README'))
  const heading = readme && excerpt(root, readme, 2048).split('\n')
    .map(s => s.replace(/^#+\s*/, '').trim())
    .find(s => s.length > 1 && !/^[<![\-`]/.test(s))
  return { root, label: line(basename(root), 60), refs,
    summary: line(heading || (found.length ? '项目标记 ' + found.join('、') : ''), 300),
    policy: refs.length || found.length ? 'hybrid' : 'vault', markers: found }
}

export function saveSpace(store, input, edit = false) {
  const id = bound('工作区 ID', input.id)
  const before = store.space(id)
  check(edit ? before : !before, edit ? '未找到工作区' : '工作区 ID 已存在')
  const kind = input.kind ?? before?.kind ?? 'local'
  check(['local', 'ssh', 'docker'].includes(kind), '工作区类型无效')
  const path = input.root ?? before?.root
  check(typeof path === 'string' && path.length <= 2048 && path.startsWith('/') && !/[\x00-\x1f]/.test(path), '请输入目标环境中的绝对路径')
  const scan = kind === 'local' ? (before || input.policy === 'vault' ?
    { root:folder(path), label:line(basename(path),60), refs:[] } : inspectLocal(path)) : null
  const root = scan?.root ?? posix.normalize(path).replace(/\/$/, '')
  check(root && root !== '/', '请指定具体工作目录')
  const target = kind === 'local' ? '' : (input.target ?? before?.target)
  if (kind === 'ssh') check(typeof target === 'string' && /^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]{0,200}$/.test(target), '请使用 SSH 配置别名或 user@host')
  if (kind === 'docker') check(typeof target === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(target), '容器名无效')
  if (before) check(before.root === root && before.target === target && before.kind === kind,
    '目标变更请新建工作区，避免把旧记忆交给新目标')

  const label = line(input.label ?? before?.label, 64) || scan?.label || id
  const policy = input.policy ?? before?.policy ?? scan?.policy ?? 'hybrid'
  check(['vault', 'hybrid'].includes(policy), '存储策略无效')
  const mode = input.mode ?? before?.mode ?? 'plan'
  check(['plan', 'work'].includes(mode), '权限模式无效')
  const agent = input.agent ?? before?.agent ?? 'codex'
  check(store.agents.includes(agent), '未知的 Agent')
  const personal = input.personal ?? before?.personal ?? false
  check(typeof personal === 'boolean', '个人上下文开关无效')
  const summary = clean(redact(input.summary ?? before?.summary ?? scan?.summary ?? ''), 800)
  const keywords = line(input.keywords ?? before?.keywords ?? '', 360)
  check(redact(label) === label && redact(keywords) === keywords, '请移除工作区名称或关键词中的凭据')
  const paths = input.refs ?? before?.refs ?? scan?.refs ?? ['AGENTS.md', 'README.md']
  check(Array.isArray(paths) && paths.length <= 24, '请提供至多 24 个文档引用')
  const refs = [...new Set(paths)]
  for (const ref of refs) documentPath(root, ref)

  return store.tx(() => {
    if (!edit) check(!store.one('SELECT id FROM spaces WHERE kind=? AND target=? AND root=?',kind,target,root),
      '该目录已经登记，请在工作区列表中修改')
    if (edit) check(!store.one("SELECT id FROM jobs WHERE space=? AND status IN ('queued','running')", id),
      '该工作区有排队或运行中的任务，请稍后编辑')
    store.run('INSERT INTO spaces(id,label,kind,root,target,agent,policy,mode,personal,summary,refs,keywords,touched) ' +
      'VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)' + (edit ? ' ON CONFLICT(id) DO UPDATE SET label=excluded.label,' +
      'agent=excluded.agent, policy=excluded.policy, mode=excluded.mode, personal=excluded.personal,' +
      'summary=excluded.summary,refs=excluded.refs,keywords=excluded.keywords,touched=excluded.touched' : ''),
      id, label, kind, root, target, agent, policy, mode, Number(personal), summary, JSON.stringify(refs), keywords, now())
    store.markDirty(id)
    return store.space(id)
  })
}

export { findSpace, terms, overlap, suggest } from './router.mjs'
