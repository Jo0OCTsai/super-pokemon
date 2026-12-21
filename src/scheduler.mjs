import { foldedPath, registeredRoot } from './common.mjs'
import { approvedDestination, destination } from './targets.mjs'

const nested = (a,b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')

function sameDirectoryTree(a, b) {
  const sameEnvironment = a.ssh === b.ssh && (a.container === b.container ||
    a.aliases?.has(b.container) ||
    (a.containerId && (a.containerId === b.containerId || a.containerId === b.container)) ||
    (b.containerId && b.containerId === a.container))
  if (!sameEnvironment) return false
  if (nested(a.root,b.root)) return true
  // Older registrations retain the typed case. Consult only the local
  // filesystem, and only for a possible spelling alias. Separate case-
  // sensitive checkouts must remain independent.
  if (a.ssh || a.container || !nested(foldedPath(a.root),foldedPath(b.root))) return false
  const left=registeredRoot(a.root), right=registeredRoot(b.root)
  return !left || !right || nested(left,right) // keep the lock while a volume is offline
}

// A binding learned in /tools also identifies the same container in /work.
// Resolve all known names on each node before comparing paths or mounts.
function link(groups, left, right) {
  let a = groups.get(left) ?? new Set([left])
  let b = groups.get(right) ?? new Set([right])
  if (a === b) return
  if (b.size > a.size) [a,b] = [b,a]
  for (const key of b) {
    a.add(key)
    groups.set(key, a)
  }
  groups.set(left, a)
  groups.set(right, a)
}

// Nested, explicitly mapped mounts can expose the same files through two
// otherwise unrelated aliases. An unmapped common parent is not a link.
function resourceGroups(mapped) {
  const groups = new Map()
  for (let i=0; i<mapped.length; i++) {
    for (let j=0; j<i; j++) {
      const a = mapped[i], b = mapped[j]
      if (a.resource !== b.resource && sameDirectoryTree(a,b)) link(groups, a.resource, b.resource)
    }
  }
  return groups
}

// Without subpath translation across mounts lock the whole resource.
export function resourceIndex(store, candidate) {
  const spaces = store.many('SELECT id,ssh,container,containerId,root,resource FROM spaces')
  const busy = store.many(`SELECT j.id,j.space,j.status,j.plan,d.container_id AS actual
    FROM jobs j LEFT JOIN job_dispatch d ON d.job=j.id
    WHERE j.status IN ('running','unverified') ORDER BY j.id`)
  const original = new Map()
  for (const job of busy) {
    const place = approvedDestination(job.plan)
    if (place) {
      if (job.actual) place.containerId = job.actual
      original.set(job.id, place)
    }
  }
  const nodes = new Map()
  const locations = [...spaces, ...original.values()]
  for (const s of candidate ? [...locations, candidate] : locations) {
    if (!s.containerId) continue
    if (!nodes.has(s.ssh)) nodes.set(s.ssh, new Map())
    link(nodes.get(s.ssh), s.container, s.containerId)
  }
  const aliases = s => nodes.get(s.ssh)?.get(s.container)
  const mapped = locations.filter(s=>s.resource).map(s=>({ ...s, aliases:aliases(s) }))
  const groups = resourceGroups(mapped)
  const entries = new Map()
  function describe(space) {
    const resources = new Set()
    function include(name) {
      if (!name || resources.has(name)) return
      resources.add(name)
      for (const other of groups.get(name) || []) resources.add(other)
    }
    include(space.resource)
    for (const m of mapped) if (sameDirectoryTree(m,space)) include(m.resource)
    return { ...space, aliases:aliases(space), resources }
  }
  for (const s of spaces) entries.set(s.id, describe(s))
  const reservations = new Map()
  for (const [id,place] of original) reservations.set(id, describe(place))
  // Retain the original reservation even if the registration has changed.
  const occupied = (space, job) => conflict(space, entries.get(job.space)) ||
    (reservations.has(job.id) && conflict(space,reservations.get(job.id)))
  return { entries, describe, busy, occupied, reservations }
}

function conflict(a, b) {
  if (sameDirectoryTree(a,b)) return { code:'directory' }
  if (a.resource && a.resource === b.resource) return { code:'resource', resource:a.resource }
  for (const name of a.resources || []) if (b.resources?.has(name)) return { code:'resource', resource:name }
}

export function overlaps(a, b) {
  return !!conflict(a.ssh == null ? destination(a) : a, b.ssh == null ? destination(b) : b)
}

export function blockingJob(store, space, { unverifiedOnly = false, except } = {}) {
  const { busy, describe, occupied } = resourceIndex(store, space)
  const next = describe(space)
  return busy.find(job => job.id !== except && (!unverifiedOnly || job.status === 'unverified') &&
    (job.space === space.id || occupied(next, job)))
}

// Queue order is established inside the claim transaction.
export function nextAvailable(store) {
  const { entries, busy, occupied } = resourceIndex(store)
  const queued = store.many("SELECT id,space FROM jobs WHERE status='queued' ORDER BY updated,id")
  return queued.find(job => !busy.some(b => occupied(entries.get(job.space), b)))
}

// A directory may be blocked by several sibling jobs. Report every real
// holder, even when the global limit would also prevent a claim.
export function waitingReasons(item, load, index) {
  const reasons = []
  if (!load.online) reasons.push({ code:'offline', text:'后台离线，等待重新启动' })
  if (load.blocked) reasons.push({ code:'config', text:'配置异常，已停止分发' })
  if (load.paused) reasons.push({ code:'paused', text:'分发已暂停' })
  for (const active of [...load.running, ...load.unverified]) {
    if (active.kind !== item.kind) continue
    if (item.kind === 'plan') {
      reasons.push({ code:'planner', text:'等待分工 #' + active.id + ' 结束', plan:active.id })
    } else {
      const match = index.occupied(index.entries.get(item.space), active)
      if (!match) continue
      const where = match.resource ? '共享资源 ' + match.resource : active.space === item.space ? '同一目录' : '重叠目录'
      const pending = active.status === 'unverified'
      reasons.push({ ...match, code:pending ? 'unverified' : match.code, job:active.id,
        text:'任务 #' + active.id + (pending ? ' 待核实，仍占用' : ' 正占用') + where })
    }
  }
  if (load.limit != null && load.running.length >= load.limit) reasons.push({ code:'capacity', text:'并发名额已满' })
  if (!reasons.length) reasons.push({ code:'waiting', text:'等待后台调度' })
  return reasons
}
