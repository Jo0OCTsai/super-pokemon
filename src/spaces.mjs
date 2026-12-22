import { existsSync, realpathSync, lstatSync, openSync, closeSync, fstatSync, readSync, constants } from 'node:fs'
import { basename, join, isAbsolute } from 'node:path'
import { destination } from './targets.mjs'
import { blockingJob } from './scheduler.mjs'
import { bound, folder, check, line, clean, redact, contains, now, foldedPath, registeredRoot } from './common.mjs'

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
    const original = lstatSync(path, { bigint:true })
    if (!original.isFile() || !contains(root, realpathSync(path))) return ''
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd, { bigint:true })
    if (!opened.isFile() || original.dev !== opened.dev || original.ino !== opened.ino ||
      !contains(root, realpathSync(path))) return ''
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
  const place = destination(input, before)
  const { kind, ssh, container, containerId, resource, root:path, runner = '', runnerId = '', agentVersion = '' } = place
  const scan = kind === 'local' ? (before || input.policy === 'vault' ?
    { root:folder(path), label:line(basename(path),60), refs:[] } : inspectLocal(path)) : null
  const root = scan && !before ? realpathSync.native(scan.root) : scan?.root ?? path
  if (root !== path) destination({ root })
  if (before) check(before.root === root && before.ssh === ssh && before.container === container &&
    (!before.containerId || before.containerId === containerId) &&
    (!before.runner || (before.runner === runner && before.runnerId === runnerId)), '目标变更请新建工作区，避免把旧记忆交给新目标')

  const label = line(input.label ?? before?.label, 64) || scan?.label || id
  const policy = input.policy ?? before?.policy ?? scan?.policy ?? 'hybrid'
  check(['vault', 'hybrid'].includes(policy), '存储策略无效')
  const mode = input.mode ?? before?.mode ?? 'plan'
  check(['plan', 'work'].includes(mode), '权限模式无效')
  const output = input.output ?? before?.output ?? 'auto'
  check(['auto','text'].includes(output), '输出方式应为 auto 或 text')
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
    if (!edit) {
      const registered = store.one('SELECT id FROM spaces WHERE ssh=? AND container=? AND root=?',ssh,container,root)
      const alias = !registered && kind === 'local' && store.many("SELECT root FROM spaces WHERE ssh='' AND container=''")
        .some(s => foldedPath(s.root) === foldedPath(root) && registeredRoot(s.root) === root)
      check(!registered && !alias, '该目录已经登记，请在工作区列表中修改')
    }
    if (edit) {
      const current = store.requireSpace(id)
      check(current.touched === before.touched && current.containerId === before.containerId, '工作区已更新，请重新打开后再编辑')
      const holder = blockingJob(store, current) || blockingJob(store, { ...place, root, id })
      check(!holder, holder?.status === 'unverified' ? '任务 #' + holder.id + ' 待核实，暂不能修改相关工作区' :
        '该工作区有排队或运行中的任务占用相关目录，请稍后编辑')
      check(!store.one("SELECT id FROM jobs WHERE space=? AND status='queued'", id),
        '该工作区有排队中的任务，请稍后编辑')
    }
    store.run('INSERT INTO spaces(id,label,root,ssh,container,containerId,resource,agent,policy,mode,personal,summary,refs,keywords,touched,output,runner,runnerId,agentVersion) ' +
      'VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)' + (edit ? ' ON CONFLICT(id) DO UPDATE SET label=excluded.label,output=excluded.output,' +
      'runner=excluded.runner,runnerId=excluded.runnerId,agentVersion=excluded.agentVersion,' +
      'agent=excluded.agent, policy=excluded.policy, mode=excluded.mode, personal=excluded.personal,' +
      'containerId=excluded.containerId,resource=excluded.resource,' +
      'summary=excluded.summary,refs=excluded.refs,keywords=excluded.keywords,touched=excluded.touched' : ''),
      id, label, root, ssh, container, containerId, resource, agent, policy, mode, Number(personal), summary,
      JSON.stringify(refs), keywords, now(), output, runner, runnerId, agentVersion)
    // Renaming a workspace or editing its notes must not silently forget
    // which physical directory and executable the user last checked.
    if (edit && (before.agent!==agent || before.agentVersion!==agentVersion || before.mode!==mode ||
        before.output!==output || before.runner!==runner || before.containerId!==containerId))
      store.run('DELETE FROM runner_checks WHERE space=?',id)
    store.markDirty(id)
    return store.space(id)
  })
}

export { findSpace, terms, overlap, suggest } from './router.mjs'
