import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { contains } from './common.mjs'

export function findSpace(store, cwd) {
  if (!cwd || typeof cwd !== 'string' || !isAbsolute(cwd)) return
  let real
  try { real = realpathSync(cwd) } catch { return }
  return store.spaces().filter(s => s.kind === 'local' && contains(s.root, real))
    .sort((a, b) => b.root.length - a.root.length)[0]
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
export function suggest(store, text, cwd = null) {
  const here = findSpace(store, cwd)
  const query = terms(text)
  const lower = text.toLowerCase()
  const scored = store.spaces().map(s => {
    const names = [...new Set([s.id, s.label, ...s.keywords.split(/[\s,，、]+/u)])]
    const match = names.find(word => word.length >= 2 && (/[\u3400-\u9fff]/u.test(word) ?
      lower.includes(word.toLowerCase()) : query.has(word.toLowerCase())))
    const best = store.many("SELECT prompt,agent FROM jobs WHERE space=? AND feedback='useful' ORDER BY id DESC LIMIT 25", s.id)
      .map(row => ({ ...row, points: overlap(query, terms(row.prompt)) })).sort((a, b) => b.points - a.points)[0]
    const learned = best && best.points >= 2
    const topic = overlap(query, terms(s.summary))
    const score = (match ? 12 : 0) + (here?.id === s.id ? 7 : 0) + Math.min(topic, 4) + (learned ? 5 : 0)
    return { space: s.id, score, agent: learned && store.agents.includes(best.agent) ? best.agent : s.agent,
      reason: [match && '命中关键词「' + match + '」', here?.id === s.id && '当前会话目录',
        topic > 0 && '概况匹配', learned && '参考已认可的相似任务'].filter(Boolean).join(' · ') }
  }).sort((a, b) => b.score - a.score)
  if (scored[0]?.score >= 2 && scored[0].score > (scored[1]?.score ?? 0)) return { ...scored[0], margin: scored[0].score - (scored[1]?.score ?? 0) }
  return { space: null, agent: null, reason: scored.length ? '请指定工作区' : '先添加工作区' }
}
