import { realpathSync, lstatSync, openSync, closeSync, fstatSync, readSync, constants } from 'node:fs'
import { projectMarkers } from './project-files.mjs'
import { basename, join, isAbsolute } from 'node:path'
import { destination, cliVersion } from './targets.mjs'
import { blockingJob } from './scheduler.mjs'
import { initializePolicy } from './harness-policy.mjs'
import { bound, folder, check, line, clean, redact, contains, now, foldedPath, registeredRoot } from './common.mjs'

const known = ['AGENTS.md', 'README.md', 'README.zh.md', 'CLAUDE.md', 'MEMORY.md', 'CONTRIBUTING.md',
  'docs/index.md', 'docs/README.md', 'docs/architecture.md', 'docs/decisions/README.md', '.github/copilot-instructions.md']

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
  return readHead(root,ref,bytes)
}
export function packageHead(root) {
  return readHead(root,'package.json',16384,true)
}
function readHead(root, ref, bytes, manifest=false, strict=manifest) {
  let fd
  try {
    const path = manifest ? join(root,ref) : documentPath(root, ref)
    const original = lstatSync(path, { bigint:true })
    const inBounds=()=>strict?realpathSync(path)===path:contains(root,realpathSync(path))
    if (!original.isFile() || (strict && original.nlink!==1n) || (manifest && original.size>BigInt(bytes)) || !inBounds()) return ''
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd, { bigint:true })
    if (!opened.isFile() || original.dev !== opened.dev || original.ino !== opened.ino ||
      (strict && opened.nlink!==1n) || !inBounds()) return ''
    const buf = Buffer.alloc(bytes)
    const length = readSync(fd, buf, 0, bytes, 0)
    const data = buf.toString('utf8', 0, length)
    if (data.includes('\0')) return ''
    return clean(redact(data), bytes)
  } catch { return '' }
  finally { if (fd !== undefined) closeSync(fd) }
}

export function inspectLocal(path, docs, discovery=false) {
  const root = folder(path)
  const refs = known.filter(ref => {
    if (discovery && ref==='MEMORY.md') return false
    const value=readHead(root,ref,docs && ref.startsWith('README')?2048:400,false,discovery)
    if (value && docs) docs[ref]=value
    return Boolean(value)
  })
  const {markers:found,type,gitFile}=projectMarkers(root)
  const readme = refs.find(ref => ref.startsWith('README'))
  const heading = readme && (docs?.[readme] || excerpt(root, readme, 2048)).split('\n')
    .map(s => s.replace(/^#+\s*/, '').trim())
    .find(s => s.length > 1 && !/^[<![\-`]/.test(s))
  return { root, label: line(basename(root), 60), refs,
    summary: line(heading || (found.length ? '项目标记 ' + found.join('、') : ''), 300),
    policy: refs.length || found.length ? 'hybrid' : 'vault', markers: found, type, gitFile }
}

// A direct registration must never turn a managed mount, a profile or the
// database directory into a second path around its lifecycle and policies.
export function protectedSpaceRoots(store,place={kind:'local',ssh:''}) {
  return spaceBoundaries(store)(place)
}

// Take one snapshot for a synchronous batch such as a Docker listing.
// A later connection or registration must always get a fresh snapshot.
export function spaceBoundaries(store) {
  const rows=store.many(`SELECT e.id,e.plan,e.resources,s.ssh FROM environments e JOIN spaces s ON s.id=e.space`)
    .map(row=>({...row,plan:JSON.parse(row.plan)}))
  return place=>{
    const roots=new Set()
    if (place.kind==='local') {
      roots.add(store.home)
      roots.add(store.config.workingCopyRoot || store.home+'-work')
    }
    for (const row of rows) {
      if (place.ssh!==row.ssh && (!place.runnerId || place.runnerId!==row.plan.instance)) continue
      if (place.container) {
        const {containerId:id}=row.parsed??=JSON.parse(row.resources)
        check(place.container!=='spm-'+row.id && (!id || (place.containerId!==id && !id.startsWith(place.container))),
          '托管容器不能再次登记为直接执行目标')
      } else roots.add(row.plan.storage.root)
    }
    return [...roots]
  }
}

export function separateSpace(store,place) {
  if (store.demo) return
  const root=foldedPath(place.root)
  for (const path of protectedSpaceRoots(store,place)) check(typeof path==='string' && !contains(foldedPath(path),root) && !contains(root,foldedPath(path)),
    '工作区不可与工作台数据目录或受管副本目录重叠')
}

// The direct target keeps its single verified Agent. Additional pins are
// consulted only by the explicitly selected environment code path.
function agentPins(store,place,primary,value={}) {
  check(value && typeof value==='object','请为副本填写 Agent 与精确版本')
  const pairs=Array.isArray(value)?value.map(s=>typeof s==='string'?s.split('@'):[]):Object.entries(value)
  check(pairs.length<=24 && (!pairs.length || (place.runner && !place.container)),
    '仅 Runner 来源宿主可指定至多 24 个独立环境 Agent')
  const pins={}
  for (const pair of pairs) {
    const [name,v]=pair
    check(pair.length===2 && store.agents.includes(name) && name!==primary && !(name in pins) &&
      cliVersion(v) && redact(v)===v,'每行请填写一个不同于默认 Agent 的名称和精确版本，例如 pi@0.87.0')
    pins[name]=v
  }
  return JSON.stringify(pins)
}

export function saveSpace(store, input, edit = false, inspected) {
  const id = bound('工作区 ID', input.id)
  const before = store.space(id)
  check(edit ? before : !before, edit ? '未找到工作区' : '工作区 ID 已存在')
  const place = destination(input, before)
  const { kind, ssh, container, containerId, resource, root:path, runner = '', runnerId = '', agentVersion = '' } = place
  if (!before) separateSpace(store,kind==='local'?{...place,root:realpathSync.native(folder(path))}:place)
  const scan = kind === 'local' ? (before || input.policy === 'vault' ?
    { root:folder(path), label:line(basename(path),60), refs:[] } :
    inspected?.root===path ? inspected : inspectLocal(path)) : null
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
  const pins=agentPins(store,place,agent,input.environmentAgents ?? before?.environmentAgents)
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
      separateSpace(store,{...place,root})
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
    store.run('UPDATE spaces SET environmentAgents=? WHERE id=?',pins,id)
    if (!edit) initializePolicy(store,{id,...place})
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
