import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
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

export function terms(text) {
  const words = new Set()
  // Keep each script boundary even in mixed terms such as "API分页" or "缓存TTL".
  const normalized = String(text).normalize('NFKC').toLowerCase().replace(/(\p{Script=Han}+)/gu, ' $1 ')
  for (const s of normalized.match(/[\p{L}\p{N}_-]+/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(s)) {
      for (let i = 0; i < s.length - 1; i++) words.add(s.slice(i, i + 2))
    } else if (s.length > 1) words.add(s)
  }
  return words
}
export function overlap(a, b) {
  let score = 0
  for (const t of a) if (b.has(t)) score++
  return score
}

// A weak match is a suggestion only. Automatic routing never grants permission to run.
export function assessRules(store, text, cwd = null, projects = null) {
  const here = findSpace(store, cwd)
  const query = terms(text)
  const lower = text.toLowerCase()
  const scored = store.spaces().filter(s=>!projects || projects.has(s.id)).map(s => {
    const names = [...new Set([...(projects?[]:[s.id]), s.label, ...s.keywords.split(/[\s,，、]+/u)])]
    const match = names.find(word => word.length >= 2 && (/[\u3400-\u9fff]/u.test(word) ?
      lower.includes(word.toLowerCase()) : query.has(word.toLowerCase())))
    // The discovery handoff scores only confirmed project information.
    const best = !projects && store.many("SELECT prompt,agent FROM jobs WHERE space=? AND feedback='useful' ORDER BY id DESC LIMIT 25", s.id)
      .map(row => ({ ...row, points: overlap(query, terms(row.prompt)) })).sort((a, b) => b.points - a.points)[0]
    const learned = best && best.points >= 2
    const topic = overlap(query, terms(s.summary))
    const factors = [
      [match && '命中关键词「' + match + '」', 12],
      [here?.id === s.id && '当前会话目录', 7],
      [topic > 0 && '概况匹配', Math.min(topic,4)],
      [learned && '已认可的相似任务', 5],
    ].filter(([reason])=>reason)
    const history = learned && store.agents.includes(best.agent)
    return { space:s.id, score:factors.reduce((n,[,points])=>n+points,0),
      agent:history ? best.agent : s.agent, agentSource:history ? 'history' : 'workspace',
      reason:factors.map(([why,points])=>why+' +'+points).join(' · ') }
  }).sort((a, b) => b.score - a.score)
  const best = scored[0]
  const margin = best ? best.score - (scored[1]?.score ?? 0) : null
  if (best?.score >= 2 && margin > 0) return { route:{ kind:'rules', code:'match', ...best, margin }, scored }
  const code = !best ? 'empty' : best.score < 2 ? 'weak' : 'tie'
  const reason = { empty:'先添加工作区', weak:'匹配分不足，请指定工作区', tie:'最高分并列，请指定工作区' }[code]
  return { route:{ kind:'rules', code, space:null, agent:null, score:best?.score ?? null, margin, reason }, scored }
}

export function suggest(store, text, cwd = null) {
  return assessRules(store, text, cwd).route
}

// Only the backend produces these decisions. Keep the suggestion separate from
// the user's actual selection, even when both arrive in the same UI request.
export function initialRoute(store, { space, agent, prompt, cwd, parent }) {
  if (!space) return suggest(store, prompt, cwd)
  const target = store.requireSpace(space)
  return {
    kind: parent ? 'retry' : 'direct', space, agent: agent || target.agent,
    reason: parent ? '沿用任务 #' + parent + ' 的执行目标' : agent ? '指定工作区和 Agent' : '指定工作区，使用默认 Agent',
  }
}
export function routeReason(route, space, agent) {
  if (!route) return '已确认执行目标'
  if (!route.space) return space ? '已手动选择工作区' : route.reason
  if (space !== route.space) return agent !== route.agent ? '已手动更改工作区和 Agent' : '已手动更改工作区'
  return agent !== route.agent ? '已手动更改 Agent' : route.reason
}
export function routeRecord(store, job) {
  const row = store.one('SELECT * FROM job_routes WHERE job=?', job.id)
  if (!row) return null
  const { followup, instance, ...recommendation } = JSON.parse(row.recommendation)
  return {
    recommendation, ...(followup ? {followup} : {}), ...(instance?{instance}:{}),
    initial: { space:row.initial_space, agent:row.initial_agent },
    selected: { space:job.space, agent:job.agent },
    promptEdited: Boolean(row.prompt_edited), reviews:row.reviews,
  }
}
