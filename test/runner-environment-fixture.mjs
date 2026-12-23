import { join,dirname } from 'node:path'
import { writeFileSync } from 'node:fs'
import { privateSSH } from './ssh/fixture.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { setupNode,startListener } from './runner-fixture.mjs'
import { installHarness } from './session-harness.mjs'
import { git } from './environment-fixture.mjs'
import { until } from './fixture.mjs'
import { which } from '../src/common.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { perform } from '../src/app.mjs'
import { RunnerStore } from '../src/runner-store.mjs'

export async function setupRunnerEnvironment(t,{structured=false,script,configure,ssh=false,name,baseline}={}) {
  const f=setupNode({structured,name,script:script || "appendFileSync('result.py','hello\\n');appendFileSync('report.txt','4 passed');console.log('done')"})
  const root=f.space.root
  f.env.PATH=f.base+':'+dirname(which('git'))+':/usr/bin:/bin'
  f.space.mode=f.rule.mode='work'
  if (structured) { installHarness(f.base); f.rule.sessions=true }
  if (baseline) git(f.base,'clone','--no-hardlinks',baseline,root)
  else {
    writeFileSync(join(root,'file.txt'),'committed\n')
    git(root,'init','-q','-b','main')
    git(root,'add','file.txt')
    git(root,'commit','-qm','initial')
  }
  writeFileSync(join(root,'file.txt'),'uncommitted')
  writeFileSync(join(root,'private.txt'),'private')
  f.policy.environments={root:join(f.base,'work'),max:4,days:12,reports:['report.txt']}
  Object.assign(f.rule,{copies:['worktree','copy'],direct:false,transfer:true,cleanup:true,discard:false})
  if (ssh) {
    const peer=privateSSH(f.base)
    f.space.ssh=peer.target
    f.rpc=(space,message,options)=>runnerRpc(space,message,{...options,spawnChild:peer.spawnChild})
    console.log('· 使用临时密钥、独立 known_hosts 和管道内的私有 OpenSSH 测试端')
  }
  configure?.(f)
  f.write()
  const store=new Store(join(f.base,'controller'))
  saveConfig(store,{agents:f.agents,timeoutSeconds:30})
  saveSpace(store,f.space)
  const node=new RunnerStore(f.home)
  const messages=[]
  const rpc=async(space,msg,opts)=>{messages.push(msg);return f.rpc(space,msg,opts)}
  store.environmentRpc=rpc
  const api=(action,data={})=>perform(store,action,data)
  let service,daemon
  const listen=async()=>service=await startListener(f)
  const start=(options={})=>daemon=startDaemon(store,{headless:true,pollMs:55,runnerRpc:rpc,...options})
  t.after(async()=>{
    await daemon?.close()
    try {
      for (const r of node.all("SELECT * FROM runs WHERE finished IS NULL AND phase<>'unknown'")) {
        try {
          node.page({runId:r.id,ticket:r.ticket,fingerprint:r.fingerprint,after:0,cancel:true,
            ...(r.session_id?{since:{revision:0,seal:null}}:{})})
          await until(()=>node.one('SELECT finished FROM runs WHERE id=?',r.id)?.finished,4500)
        } catch { /* explicitly damaged fixture */ }
      }
    } finally { await service?.close();node.close();store.close();f.close() }
  })
  await listen()
  const options={space:'remote',agent:f.space.agent,mode:'worktree',reports:['report.txt']}
  const preview=(opts={})=>api('environmentPreview',{...options,...opts})
  const create=async(opts={})=>api('environmentCreate',{...options,...opts,stamp:(await preview(opts)).stamp})
  const task=(id,prompt='run')=>{
    const data={space:'remote',agent:f.space.agent,environment:id,prompt}
    return api('dispatch',{...data,stamp:api('context',data).stamp})
  }
  const wait=async n=>{
    try { return await until(()=>api('artifacts').length>=n && api('artifacts')[0],18000) }
    catch (err) {
      console.error(store.many('SELECT status,error,reason FROM jobs'),api('environments'),node.all('SELECT phase,error FROM environments'))
      throw err
    }
  }
  const cleanup=async id=>{
    const data={id,dryRun:true}
    const plan=await api('environmentCleanup',data)
    return api('environmentCleanup',{id,confirm:plan.stamp})
  }
  return {...f,root,store,node,api,listen,start,task,create,preview,wait,cleanup,messages,rpc,
    shutdown:signal=>service.close(signal),pause:()=>daemon.close()}
}
