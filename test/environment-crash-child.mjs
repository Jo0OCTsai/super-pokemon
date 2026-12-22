// This fixture runs exclusively against a fresh, private test store. It
// deliberately leaves a durable intent without recording a completion.
import { join } from 'node:path'
import { renameSync } from 'node:fs'
import { Store } from '../src/store.mjs'
import { environmentRow,operation,updateEnvironment } from '../src/environment-ledger.mjs'
import { managedPaths,resourceLock,git } from '../src/environment-fs.mjs'
import { diskInput } from '../src/environment-provider.mjs'
import { createCopy,removeCopy } from '../src/worktrees.mjs'
import { collectFiles } from '../src/artifact-store.mjs'

const [home,id,action,token]=process.argv.slice(2)
const db=new Store(home)
if (!db.get('environmentCrashTest') || !db.home.endsWith('/private')) throw new Error('仅限临时夹具')
resourceLock(db.home,'operation:'+id)
const e=environmentRow(db,id)
const input=diskInput(db,e)
if (action==='prepare') {
  updateEnvironment(db,id,{phase:'preparing'})
  createCopy(input)
} else if (action==='collect') {
  const intent=operation(db,id,'collect',token)
  updateEnvironment(db,id,{phase:'collecting'})
  collectFiles({...input,artifactId:intent.id,runId:null})
} else {
  const {work,parent}=managedPaths(home,id,e.plan)
  db.tx(()=>{
    operation(db,id,'cleanup',token,'pending','copy',{scope:'copy',discard:false,identity:e.physical})
    updateEnvironment(db,id,{phase:'cleaning',cleanup:'cleaning'})
  })
  if (action==='unlock') git(e.plan.source.root,['worktree','unlock','--',work])
  else if (action==='move') renameSync(work,join(parent,'.removing-'+id))
  else if (action==='delete') removeCopy(input)
  else throw new Error('意外步骤')
}
process.kill(process.pid,'SIGKILL')
