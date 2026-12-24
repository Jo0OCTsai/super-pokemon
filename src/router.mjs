import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { matchProjects } from './project-match.mjs'
import { matchingKnowledge } from './memory.mjs'
export { terms, overlap } from './project-match.mjs'
import { contains, foldedPath, registeredRoot } from './common.mjs'

export function findSpace(store, cwd) {
  if (!cwd || typeof cwd !== 'string' || !isAbsolute(cwd)) return
  let real
  try { real = realpathSync.native(cwd) } catch { return }
  const folded = foldedPath(real)
  const matches = []
  for (const space of store.spaces()) {
    if (space.kind !== 'local' || !contains(foldedPath(space.root),folded)) continue
    const root = registeredRoot(space.root)
    if (root && contains(root,real)) matches.push({ root, space })
  }
  matches.sort((a,b) => b.root.length - a.root.length)
  // Ambiguous legacy duplicates cannot choose the session's private context.
  if (matches[0] && matches[0].root !== matches[1]?.root) return matches[0].space
}

// Batch mode excludes history, knowledge, cwd and internal IDs. External
// proposals cannot query the user's project knowledge through routing.
export function assessRules(store, text, cwd = null, projects = null, local = true) {
  const spaces=store.spaces().filter(s=>!projects || projects.has(s.id))
  return matchProjects(text,spaces,{
    batch:!!projects, here:!projects && findSpace(store,cwd)?.id, agents:store.agents,
    history:id=>store.many("SELECT id,prompt,agent FROM jobs WHERE space=? AND status='succeeded' AND feedback='useful' ORDER BY id DESC LIMIT 25",id),
    knowledge:(id,query)=>local && matchingKnowledge(store,id,query),
  })
}

export function suggest(store, text, cwd = null) {
  return assessRules(store, text, cwd).route
}

// Only the backend produces these decisions. Keep the suggestion separate from
// the user's actual selection, even when both arrive in the same UI request.
export function initialRoute(store, { space, agent, prompt, cwd, parent, origin }) {
  if (!space) return assessRules(store,prompt,cwd,null,!origin || origin==='manual').route
  const target = store.requireSpace(space)
  return {
    kind: parent ? 'retry' : 'direct', space, agent: agent || target.agent,
    reason: parent ? '沿用任务 #' + parent + ' 的执行目标' : agent ? '指定工作区和 Agent' : '指定工作区，使用默认 Agent',
  }
}
export function routeReason(route, space, agent, decision) {
  if (decision) return decision.summary
  if (!route) return '已确认执行目标'
  if (!route.space) return space ? '已手动选择工作区' : route.reason
  if (space !== route.space) return agent !== route.agent ? '已手动更改工作区和 Agent' : '已手动更改工作区'
  return agent !== route.agent ? '已手动更改 Agent' : route.reason
}
export function routeRecord(store, job) {
  const row = store.one('SELECT * FROM job_routes WHERE job=?', job.id)
  if (!row) return null
  const { followup, instance, task, withdrawn, ...recommendation } = JSON.parse(row.recommendation)
  return {
    recommendation, ...(task?{task}:{}), ...(withdrawn?{withdrawn}:{}), ...(followup ? {followup} : {}), ...(instance?{instance}:{}),
    initial: { space:row.initial_space, agent:row.initial_agent },
    selected: { space:job.space, agent:job.agent },
    promptEdited: Boolean(row.prompt_edited), reviews:row.reviews,
  }
}
