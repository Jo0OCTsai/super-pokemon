import { mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { proposeNote, reviewNote } from '../src/memory.mjs'

export function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-unit-')))
  const home=join(root,'private')
  const store=new Store(home)
  t.after(()=>{
    store.close()
    rmSync(root,{recursive:true,force:true})
  })
  function local(id='api',opts={},files={}) {
    const path=opts.root || join(root,id)
    mkdirSync(path,{recursive:true})
    for (const [ref,body] of Object.entries(files)) writeFileSync(join(path,ref),body)
    return saveSpace(store,{id,root:path,...opts})
  }
  function note(scope,body,kind='memory') {
    const n=proposeNote(store,{scope,body,kind})
    return reviewNote(store,n.id,'save')
  }
  return {root,home,store,local,note}
}
export async function until(test,timeout=4500) {
  const start=Date.now()
  while (Date.now()-start<timeout) {
    const value=await test()
    if (value) return value
    await delay(25)
  }
  throw new Error('条件等待超时 '+String(test).slice(0,140))
}
