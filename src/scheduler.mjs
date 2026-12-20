import { contains } from './common.mjs'

// Queue order is established inside the claim transaction.
export function nextAvailable(queued, busy) {
  return queued.find(s => !busy.some(b => b.kind === s.kind && b.target === s.target &&
      (contains(b.root,s.root) || contains(s.root,b.root))))
}
