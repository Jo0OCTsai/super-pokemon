// Rehearse both releases under a temporary HOME. Supply a cache of the two
// official archives named <version>.tgz. Production integrity checks still run.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../src/store.mjs'
import { perform } from '../src/app.mjs'
import { Workers } from '../src/execution.mjs'
import { newSession, sendMessage } from '../src/sessions.mjs'
import { toolsFor } from '../src/tools.mjs'
import { toolInstance, managedId, externalId } from '../src/tool-registry.mjs'
import { release, profilePath, supported, versions } from '../src/tool-install.mjs'

const policy='(version 1)(allow default)(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))(deny network-outbound network-inbound)(allow network-inbound network-outbound (local ip "localhost:*")(remote ip "localhost:*"))'
assert.ok(supported && process.argv[2],'请指定 Apple 芯片 Mac 上存放两个版本 .tgz 的缓存目录')
if (process.argv[2]!=='--child') {
  const base=realpathSync(mkdtempSync(join(tmpdir(),'spm-codex-test-')))
  try {
    const r=spawnSync('/usr/bin/sandbox-exec',['-p',policy,process.execPath,process.argv[1],'--child',realpathSync(process.argv[2])],
      {stdio:'inherit',timeout:180000,cwd:base,env:{HOME:base,CFFIXED_USER_HOME:base,TMPDIR:base,
        CODEX_HOME:join(base,'external'),PATH:base+':/usr/bin:/bin',LANG:'en_US.UTF-8',NO_PROXY:'127.0.0.1,localhost'}})
    assert.equal(r.status,0,r.error?.message)
  } finally { rmSync(base,{recursive:true,force:true}) }
} else {
  const home=process.cwd()
  assert.match(home,/\/spm-codex-test-[a-zA-Z0-9]{6}$/)
  assert.equal(home,process.env.HOME)
  const store=new Store(join(home,'中文 资料库'))
  const manager=toolsFor(store)
  const calls=[]
  const server=createServer(async(req,res)=>{
    let body=''
    for await (const chunk of req) body+=chunk
    // The current CLI tries a WebSocket upgrade before falling back to SSE.
    if (req.method==='GET') {res.writeHead(426);res.end();return}
    if (!req.url.endsWith('/responses')) {res.writeHead(404);res.end();return}
    calls.push(body.includes('Reply only with OK')?'probe':body.includes('检查天气')?'task':body.includes('下一轮')?'resume':
      body.includes('会话测试')?'session':'unexpected')
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    const stream=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
    const response={id:'resp_spm',object:'response',status:'in_progress',output:[],model:'gpt-5'}
    const item={id:'msg_spm',type:'message',role:'assistant',content:[{type:'output_text',text:'OK',annotations:[]}],status:'completed'}
    stream('response.created',{response})
    stream('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}})
    stream('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:'OK'})
    stream('response.output_item.done',{item,output_index:0})
    stream('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:2,output_tokens:1,total_tokens:3}}})
    res.end()
  })
  const run=async(action,version,instance=managedId)=>{
    manager.start({action,version,stamp:manager.status().stamp,instance,confirm:true})
    await manager.op.done
    assert.equal(manager.status().result.state,'done',action+' · '+manager.status().result.state)
    return toolInstance(store,instance)
  }
  globalThis.fetch=async url=>{
    const pin=versions.find(v=>release(v).url===url)
    assert.ok(pin)
    return {url,status:200,body:createReadStream(join(process.argv[3],pin+'.tgz'))}
  }
  const loginAndCancel=async instance=>{
    const check=()=>run('check',null,instance)
    const initial=await check()
    assert.equal(initial.state,'signedOut')
    assert.equal(initial.official,true)
    let opened=false
    const {operation}=manager.start({action:'login',instance,stamp:manager.status().stamp,confirm:true},url=>{
      opened=new URL(url).origin==='https://auth.openai.com'
    })
    const done=manager.op.done
    for(let n=0;n<200 && manager.op && !opened;n++) await delay(50)
    assert.ok(opened)
    manager.cancel(operation.id)
    await done
    assert.equal(manager.status().result.state,'loginCancelled')
    assert.equal((await check()).state,'signedOut')
    console.log('✓ '+instance+' · 官方账号接口、授权地址和取消，未打开浏览器')
  }
  try {
    const [next,previous]=versions
    assert.equal((await run('install',previous)).version,previous)
    assert.equal((await run('update',next)).version,next)
    assert.equal((await run('rollback')).version,previous)
    const latest=await run('rollback')
    assert.equal(latest.version,next)
    writeFileSync(latest.path,'corrupt')
    assert.equal(toolInstance(store,managedId).state,'damaged')
    const repaired=await run('repair',next)
    assert.equal(repaired.version,next)
    const bin=join(home,'codex')
    copyFileSync(repaired.path,bin)
    assert.equal(manager.status().tools.filter(t=>t.id==='codex' && t.detected).length,2)
    await loginAndCancel(managedId)
    assert.ok(!existsSync(join(profilePath(store),'auth.json')))
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const dir=process.env.CODEX_HOME
    mkdirSync(dir,{mode:0o700})
    const config=['cli_auth_credentials_store = "file"','model = "gpt-5"']
    writeFileSync(join(dir,'config.toml'),config.join('\n'))
    const check=()=>run('check',null,externalId)
    await loginAndCancel(externalId)
    writeFileSync(join(dir,'config.toml'),[...config,'openai_base_url = "http://127.0.0.1:'+server.address().port+'/v1"'].join('\n'))
    const login=spawnSync(bin,['login','--with-api-key'],{input:'sk-fixture-only-local\n',timeout:10000})
    assert.equal(login.status,0)
    assert.equal((await check()).state,'signedIn')
    assert.deepEqual(calls,[])
    assert.equal((await run('verify',null,externalId)).state,'localResponse')
    const path=join(home,'城市 天气')
    mkdirSync(path)
    const project=perform(store,'addProject',{path,stamp:perform(store,'inspectProject',{path}).stamp})
    const input={space:project.id,agent:'codex',instance:externalId,prompt:'检查天气'}
    const select=()=>perform(store,'context',{space:project.id,prompt:input.prompt,selection:'auto'})
    const both=select()
    assert.equal(both.instance,externalId)
    const inactive=both.advice.unavailable.find(c=>c.key===managedId)
    assert.equal(inactive.account,'signedOut')
    assert.notEqual(inactive.identity,both.agentInfo.identity)
    assert.notEqual(inactive.path,both.agentInfo.path)
    const policy=perform(store,'harnessPolicy',{space:project.id})
    const fixed=perform(store,'saveHarnessPolicy',{...policy,confirm:true,policy:{...policy.policy,mode:'fixed',preferred:managedId}})
    assert.equal(select().instance,managedId)
    assert.equal(select().blocked,true)
    assert.equal(select().advice.recommended,null)
    perform(store,'saveHarnessPolicy',{...fixed,confirm:true,policy:policy.policy})
    const draft=perform(store,'projectDraft',{...input,stamp:perform(store,'projectPreview',input).stamp})
    assert.deepEqual(calls,['probe'])
    const edits={...input,id:draft.id}
    perform(store,'dispatch',{...edits,stamp:perform(store,'context',edits).stamp})
    const drain=async()=>{
      const workers=new Workers(store)
      workers.tick()
      await Promise.all([...workers.active.values()].map(w=>w.task))
      await workers.close()
    }
    await drain()
    assert.equal(store.job(draft.id).status,'succeeded')
    assert.deepEqual(calls,['probe','task'])
    assert.equal(toolInstance(store,externalId).lastCheck.source,'task')
    assert.equal(toolInstance(store,externalId).execution,'localResponse')
    const session=newSession(store,{...input,text:'会话测试'})
    await drain()
    assert.equal(perform(store,'session',{id:session.id}).turns[0].status,'succeeded')
    sendMessage(store,{id:session.id,text:'下一轮'})
    await drain()
    assert.deepEqual(calls,['probe','task','session','resume'])
    assert.equal(toolInstance(store,externalId).lastCheck.source,'session')
    assert.equal(toolInstance(store,externalId).execution,'localResponse')
    assert.ok(toolInstance(store,externalId).lastCheck.features.includes('resume'))
    assert.equal(toolInstance(store,managedId).state,'signedOut')
    assert.ok(!existsSync(join(profilePath(store),'auth.json')))
    assert.equal((await run('uninstall')).detected,false)
    assert.ok(existsSync(bin) && existsSync(profilePath(store)))
    assert.equal(toolInstance(store,externalId).lastCheck.source,'session')
    assert.equal(select().instance,externalId)
    console.log('✓ 两个官方包经完整校验，升级、双向回退、损坏检测、修复与卸载，保留外部程序和独立资料')
    console.log('✓ 托管未登录与外部已登录共存，固定托管时暂停，外部实际执行和恢复未更新托管实例')
    console.log('✓ 真实 Codex 使用隔离测试凭据经本机回环完成探针、已确认任务和两轮会话。未验证云端模型')
  } finally {
    await manager.close()
    server.closeAllConnections()
    server.close()
    store.close()
  }
}
