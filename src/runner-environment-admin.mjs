// Local node operations. These verbs are never accepted by the SSH bridge.
// Keep node inventory separate from the controller's filtered RPC view.
import { check } from './common.mjs'
import { uuid } from './targets.mjs'
import { RunnerStore } from './runner-store.mjs'
import { environmentRow, results } from './environment-ledger.mjs'
import { orphans } from './environments.mjs'
import { ruleFor } from './runner-environment-policy.mjs'
import { inspectEnvironment,recoverEnvironment,collectEnvironment,cleanupEnvironment } from './environment-provider.mjs'

export async function adminEnvironments(home,verb,args) {
  const db=new RunnerStore(home)
  try {
    const {node,instance}=db.policy
    const list=id=>{
      const e=environmentRow(db,id)
      const {phase,agent,space,physical,plan,resources,created,used,bytes,cleanup,current_run}=e
      const artifacts=results(db,id)
      return {id,phase,agent,space,physical,mode:plan.mode,owner:plan.owner,created,used,bytes,cleanup,
        work:resources.work,containerId:resources.containerId,retained:!!e.retained,
        sessionId:resources.sessionId,currentRun:current_run,artifacts:artifacts.length,discarded:!!resources.discarded,pending:resources.discarded?0:artifacts.filter(a=>!a.accepted).length}
    }
    if (verb==='environments' && !args.length) return db.tx(()=>({node,instance,
      environments:db.all('SELECT id FROM environments ORDER BY updated DESC').map(({id})=>{
        try {return list(id)} catch {return {id,phase:'unknown',invalid:true}}
      })}))
    if (verb==='orphans' && !args.length) return {node,instance,issues:await orphans(db)}
    const [op,id,...flags]=args
    check(verb==='env' && uuid(id),'请指定完整的环境 UUID')
    const e=db.tx(()=>environmentRow(db,id))
    if (op==='show' && !flags.length) return db.tx(()=>({node,instance,...list(id),plan:e.plan,resources:e.resources,
      artifacts:results(db,id),operations:db.all('SELECT * FROM environment_operations WHERE environment=? ORDER BY rowid DESC LIMIT 100',id)}))
    ruleFor(db,e)
    if (op==='inspect' && !flags.length) return {id,...await inspectEnvironment(db,id,{measure:true})}
    if (op==='recover' && !flags.length) {
      await recoverEnvironment(db,id)
      return db.tx(()=>list(id))
    }
    if (op==='collect' && !flags.length) return await collectEnvironment(db,id,{manual:true})
    if (op==='cleanup') {
      const [scope,ownerKey,owner,confirmKey,confirm]=flags
      check(['copy','profile','container'].includes(scope) && ownerKey==='--controller-idle' && owner===e.plan.owner &&
        (confirmKey==='--dry-run' && flags.length===4 || confirmKey==='--confirm' && flags.length===5),
      '请在原控制端确认无待发送任务，再指定回收范围、--controller-idle 原控制端 UUID 与 --dry-run 或 --confirm 指纹')
      check(!e.resources.sessionId,'会话副本必须由原控制端归档后按节点授权回收')
      return await cleanupEnvironment(db,id,{scope,dryRun:confirmKey==='--dry-run',confirm})
    }
    throw new Error('仅支持 show、inspect、collect、recover 和 cleanup')
  } finally {db.close()}
}
