import { randomUUID } from 'node:crypto'
import { check } from './common.mjs'
import { identity, stamp } from './environment-fs.mjs'
import { trusted } from './environment-ledger.mjs'
import { disk } from './environment-worker.mjs'

const pending=new WeakMap()
function selection(db,id) {
  const space=db.requireSpace(id)
  check(!db.demo && space.kind==='local' && !space.runner,'只能核对已登记的本机普通项目')
  return {root:space.root,directory:identity(space.root),scope:stamp(space)}
}
export function previewGit(db,{space}) {
  trusted()
  const details=selection(db,space)
  const token=randomUUID(),expires=Date.now()+120000
  pending.set(db,{token,space,expires,...details})
  return {token,space,expires,root:details.root}
}
export async function inspectGit(db,{space,token,confirmed}) {
  trusted()
  const p=pending.get(db)
  check(p && p.space===space && p.token===token && p.expires>Date.now() && confirmed===true,
    '需要单个项目的有效一次性授权，请重新预览')
  pending.delete(db)
  const verify=()=>{
    const latest=selection(db,space)
    check(latest.scope===p.scope && latest.directory===p.directory,'项目资料或目录发生变化，请重新核对')
  }
  verify()
  const result=await disk('readProgressGit',{root:p.root,directory:p.directory})
  verify()
  return {space,...result}
}
