import { readFileSync } from 'node:fs'
const contract=JSON.parse(readFileSync(new URL('./order.json',import.meta.url),'utf8'))

// Build the request locally without sending it.
export function orderRequest(id) {
  if (typeof id!=='string' || !id.trim()) throw Error('订单号不能为空')
  const query=new URLSearchParams({[contract.field]:id})
  return {method:contract.method,target:contract.path+'?'+query}
}
