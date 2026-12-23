import { missionWait } from './mission-ledger.mjs'
import { check, foldedPath, registeredRoot, now } from './common.mjs'
import { approvedDestination, destination } from './targets.mjs'
import { environmentRow, copyLocation, usablePhases, lifecycleHolds } from './environment-ledger.mjs'
import { publicReport } from './runner-contract.mjs'

const nested = (a,b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')

function sameDirectoryTree(a, b) {
  const sameNode = a.ssh === b.ssh || (a.runnerId && a.runnerId===b.runnerId) || a.nodes?.has(b.ssh)
  const sameEnvironment = sameNode && (a.container === b.container ||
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
export function mappedResources(mapped,sameTree=sameDirectoryTree) {
  const groups = new Map()
  for (let i=0; i<mapped.length; i++) {
    for (let j=0; j<i; j++) {
      const a = mapped[i], b = mapped[j]
      if (a.resource !== b.resource && sameTree(a,b)) link(groups, a.resource, b.resource)
    }
  }
  return (space,previous=[])=>{
    const resources = new Set()
    function include(name) {
      if (!name || resources.has(name)) return
      resources.add(name)
      for (const other of groups.get(name) || []) resources.add(other)
    }
    include(space.resource)
    for (const name of previous) include(name)
    for (const m of mapped) if (sameTree(m,space)) include(m.resource)
    return resources
  }
}

// Without subpath translation across mounts lock the whole resource.
export function resourceIndex(store, candidate) {
  const spaces = store.many('SELECT id,ssh,container,containerId,root,resource,runner,runnerId,agentVersion,mode FROM spaces')
  const busy = store.many(`SELECT j.id,j.space,j.status,j.plan,j.environment,d.container_id AS actual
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
  const nodes = new Map(), hosts = new Map()
  const locations = [...spaces, ...original.values()]
  const known = candidate ? [...locations,candidate] : locations
  for (const s of known) if (s.runnerId) link(hosts,s.ssh,'runner:'+s.runnerId)
  const nodeKey = s => hosts.get(s.ssh) ?? s.ssh
  for (const s of known) {
    if (!s.containerId) continue
    const key = nodeKey(s)
    if (!nodes.has(key)) nodes.set(key, new Map())
    link(nodes.get(key), s.container, s.containerId)
  }
  const aliases = s => ({nodes:hosts.get(s.ssh),aliases:nodes.get(nodeKey(s))?.get(s.container)})
  const mapped = locations.filter(s=>s.resource).map(s=>({ ...s, ...aliases(s) }))
  const resources = mappedResources(mapped)
  const entries = new Map()
  function describe(space) {
    return { ...space, ...aliases(space), resources:resources(space) }
  }
  for (const s of spaces) entries.set(s.id, describe(s))
  const reservations = new Map()
  for (const [id,place] of original) reservations.set(id, describe(place))
  // Keep the source reservation against direct access. Only two proven,
  // separate copies can skip that comparison. Explicit resource mappings
  // and the actual physical paths still participate in the check.
  const copies=new Map()
  function forItem(item) {
    const source=entries.get(item.space)
    if (!item.environment) return source
    if (!copies.has(item.environment)) {
      try {
        const e=environmentRow(store,item.environment)
        if (e.space===source.id && e.physical && e.cleanup==='none') {
          const place=describe({...source,...copyLocation(e),agentVersion:e.plan.version})
          copies.set(item.environment,{...place,source,environment:e.id,physical:e.physical,instance:e.instance,phase:e.phase})
        }
      } catch { /* retain the entire source when a receipt cannot be verified */ }
    }
    return copies.get(item.environment) || source
  }
  const occupied = (space, job) => {
    const held=forItem(job)
    if (space.environment && held.environment) {
      if (space.environment===held.environment || (space.instance===held.instance && space.physical===held.physical))
        return {code:'directory'}
      for (const name of space.source.resources) if (held.source.resources.has(name)) return {code:'resource',resource:name}
      return conflict(space,held) || (reservations.has(job.id) && conflict(space,reservations.get(job.id)))
    }
    return conflict(space.source || space,held.source || held) || conflict(space,held) ||
      (reservations.has(job.id) && conflict(space,reservations.get(job.id)))
  }
  const heldJobs=new Set(busy.map(j=>j.environment))
  const holds=lifecycleHolds(store).filter(e=>!heldJobs.has(e.id))
  function copyWait(entry) {
    if (entry.environment && !usablePhases.includes(entry.phase) && !heldJobs.has(entry.environment))
      return {code:'environment',environment:entry.environment,text:entry.phase==='collecting'?
        '正在收集上一轮成果':'执行环境暂不可用，请核实原副本'}
    for (const hold of holds) {
      const source=entries.get(hold.space)
      if (!source) continue
      const current=entry.source || entry
      const shared=current.resources.intersection(source.resources).size>0
      if (!shared && ((entry.environment && hold.physical) || !conflict(current,source))) continue
      return {code:'environment',environment:hold.id,text:'环境 '+hold.id.slice(0,8)+
        (['unknown','cleanup_failed'].includes(hold.phase)?' 待核实':' 正在管理资源')+'，暂时占用'+(shared?'共享资源':'原目录')}
    }
  }
  // Until the first handshake only prepare one admission on this node.
  // The service enforces its limit independently across controllers.
  const limits = new Map(), waits = new Map(), running = new Map()
  if (spaces.some(s=>s.runnerId)) {
    for (const row of store.many('SELECT space,instance,retry,status,report FROM runner_checks ORDER BY confirmed')) {
      const place = entries.get(row.space)
      if (!place?.runnerId || place.runnerId!==row.instance) continue
      if (row.report) {
        try { limits.set(row.instance,publicReport(row.report,place).limit) }
        catch { continue } // Invalid observations never increase parallelism.
      }
      if (row.status==='capacity' && row.retry>now()) waits.set(row.space,row.retry)
    }
    for (const job of busy) {
      const id = (reservations.get(job.id) ?? entries.get(job.space))?.runnerId
      if (!id || job.status!=='running') continue
      running.set(id,(running.get(id) || 0)+1)
      // An independent copy may be the only permitted target on this
      // node. Its live handshake can prove capacity, never a binding for
      // another copy or for the source. The Runner checks its own quota.
      if (!job.environment) continue
      try {
        const place=forItem(job)
        if (place?.environment && place.runnerId===id) {
          const row=store.one("SELECT report FROM runner_runs WHERE job=? AND link='online'",job.id)
          if (row?.report) limits.set(id,publicReport(row.report,place).limit)
        }
      } catch { /* do not trust incomplete observations */ }
    }
  }
  function runnerWait(space) {
    const id = space.runnerId
    if (id && (waits.has(space.id) || (running.get(id) || 0)>=(limits.get(id) ?? 1)))
      return {code:'runner_capacity',text:'等待 Runner '+space.runner+' 的并发名额或工作目录'}
  }
  return { entries, describe, busy, occupied, reservations, runnerWait, forItem, copyWait, mission:item=>missionWait(store,item) }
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
  const { busy, describe, occupied, forItem } = resourceIndex(store, space)
  const next = space.environment ? forItem({space:space.id,environment:space.environment}) : describe(space)
  return busy.find(job => job.id !== except && (!unverifiedOnly || job.status === 'unverified') &&
    ((job.space === space.id && (!space.environment || !job.environment)) || occupied(next, job)))
}

// This check and the transition to requested/cleaning share a writer
// transaction. Direct jobs cannot slip between the check and reservation.
export function requireFreeSource(db,plan) {
  if (plan.simulated) return
  if (db.policy) return db.requireFreeSource(plan)
  const {entries,busy,occupied}=resourceIndex(db)
  const source=entries.get(plan.space)
  check(source && !busy.some(job=>!job.environment && occupied(source,job)),
    '原目录或共享资源有正在执行或待核实的任务，请先等待停止依据')
}

// Queue order is established inside the claim transaction.
export function nextAvailable(store) {
  const { busy, occupied, runnerWait, forItem, copyWait } = resourceIndex(store)
  const queued = store.many("SELECT id,space,environment FROM jobs WHERE status='queued' ORDER BY updated,id")
  return queued.find(job => {
    if (missionWait(store,job)) return false
    const place=forItem(job)
    return !copyWait(place) && !runnerWait(place) && !busy.some(b=>occupied(place,b))
  })
}

// A directory may be blocked by several sibling jobs. Report every real
// holder, even when the global limit would also prevent a claim.
export function waitingReasons(item, load, index) {
  const reasons = []
  if (!load.online) reasons.push({ code:'offline', text:'后台离线，等待重新启动' })
  if (load.blocked) reasons.push({ code:'config', text:'配置异常，已停止分发' })
  if (load.paused) reasons.push({ code:'paused', text:'分发已暂停' })
  const place=item.kind==='job' && index.forItem(item)
  const blocked=place && index.mission?.(item)
  if (blocked) reasons.push(blocked)
  const copy=place && index.copyWait(place)
  if (copy) reasons.push(copy)
  const runner = place && index.runnerWait(place)
  if (runner) reasons.push(runner)
  for (const active of [...load.running, ...load.unverified]) {
    if (active.kind !== item.kind) continue
    if (item.kind === 'plan') {
      reasons.push({ code:'planner', text:'等待分工 #' + active.id + ' 结束', plan:active.id })
    } else {
      const match = index.occupied(place, active)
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
