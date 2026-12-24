import { readFileSync } from 'node:fs'
const contract=JSON.parse(readFileSync(new URL('./order.json',import.meta.url),'utf8'))

// Pure local contract, no server or network access.
export function parseOrder(method,target) {
  const url=new URL(target,'https://example.invalid')
  if (method!==contract.method || url.pathname!==contract.path) return {status:404}
  const keys=url.searchParams.getAll(contract.field)
  if (keys.length!==1 || !keys[0].trim()) return {status:400}
  return {status:200,orderId:keys[0]}
}
