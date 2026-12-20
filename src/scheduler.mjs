import { contains } from './common.mjs'

export function overlaps(a, b) {
  return a.kind === b.kind && a.target === b.target &&
    (contains(a.root, b.root) || contains(b.root, a.root))
}

// Queue order is established inside the claim transaction.
export function nextAvailable(queued, busy) {
  return queued.find(s => !busy.some(b => overlaps(b, s)))
}

// A directory may be blocked by several sibling jobs. Report every real
// holder, even when the global limit would also prevent a claim.
export function waitingReasons(item, load, spaces) {
  const reasons = []
  if (!load.online) reasons.push({ code:'offline', text:'后台离线，等待重新启动' })
  if (load.blocked) reasons.push({ code:'config', text:'配置异常，已停止分发' })
  if (load.paused) reasons.push({ code:'paused', text:'分发已暂停' })
  for (const active of load.running) {
    if (active.kind !== item.kind) continue
    if (item.kind === 'plan') {
      reasons.push({ code:'planner', text:'等待分工 #' + active.id + ' 结束', plan:active.id })
    } else if (overlaps(spaces.get(item.space), spaces.get(active.space))) {
      reasons.push({ code:'directory', text:'任务 #' + active.id + ' 正占用' +
        (active.space === item.space ? '同一目录' : '重叠目录'), job:active.id })
    }
  }
  if (load.limit != null && load.running.length >= load.limit) reasons.push({ code:'capacity', text:'并发名额已满' })
  if (!reasons.length) reasons.push({ code:'waiting', text:'等待后台调度' })
  return reasons
}
