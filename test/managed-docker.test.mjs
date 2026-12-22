import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeFileSync, readFileSync } from 'node:fs'
import { fixture } from './fixture.mjs'
import { templates,choices } from '../src/environment-policy.mjs'
import { validateInspection, createArgs, checkEngine } from '../src/managed-docker.mjs'
import { supervisedSpec } from '../src/runner-runtime.mjs'
import { childEnvironment } from '../src/process.mjs'
import { redact } from '../src/common.mjs'
import { sensitiveContent } from '../src/environment-fs.mjs'

const imageId='sha256:'+'c'.repeat(64)
const template={id:'node',image:'dev/node:latest',imageId,uid:1234,agents:{codex:'0.179.0'}}
const cid='b'.repeat(64)
test('模板拒绝额外 Docker 参数、宿主目录、未固定的镜像、越权网络及未授权凭据',()=>{
  const [t]=templates([template])
  assert.equal(t.network,'none')
  assert.equal(t.autoCleanup,false)
  for (const patch of [
    {args:['--privileged']},{privileged:true},{bindAccess:'host'},{mounts:['/var/run/docker.sock']},
    {name:'bad\nname'},{imageId:'latest'},{image:'--help'},{uid:0},{gid:0},{network:'host'},
    {cpus:9},{pids:-1},{memoryMiB:0},{workdir:'/root'},{credentials:['OPENAI_API_KEY']},
    {network:'bridge',credentials:['HOME']},{network:'bridge',credentials:['SSH_AUTH_SOCK']},
    {reports:['../../key']},{reports:['.env']},{agents:{pi:'latest'}},{agents:{}},
  ]) assert.throws(()=>templates([{...template,...patch}]))
  const opts={mode:'docker',agent:'codex',template:'node'}
  assert.throws(()=>choices({...opts,autoCleanup:true},[t]))
  assert.throws(()=>choices({...opts,agent:'pi'},[t]))
  assert.throws(()=>choices({...opts,reports:['ok.xml']},[t],{reports:['other.xml']}))
})
function example() {
  const [t]=templates([template])
  const e={id:randomUUID(),instance:randomUUID(),intent:'a'.repeat(64),
    plan:{template:t,agentMode:'work'},resources:{work:'/managed/test/work'}}
  const profile='/managed/test/profile',receipt=randomUUID()
  const args=createArgs(e,profile,receipt,'/private/container.id')
  const labels=Object.fromEntries(args.flatMap((v,i)=>v==='--label'?[args[i+1].split('=')]:[]))
  const volumes=[{Type:'bind',Destination:t.workdir,Source:e.resources.work,RW:true,Propagation:'rprivate'},
    {Type:'bind',Destination:'/home/agent',Source:profile,RW:true,Propagation:'rprivate'}]
  const h={ReadonlyRootfs:true,Init:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges'],PidMode:'',
    CgroupnsMode:'private',IpcMode:'private',RestartPolicy:{Name:'no'},LogConfig:{Type:'none'},
    NetworkMode:t.network,PidsLimit:t.pids,NanoCpus:t.cpus*1e9,Memory:t.memoryMiB*1048576,MemorySwap:t.memoryMiB*1048576,
    Tmpfs:{'/tmp':args[args.indexOf('--tmpfs')+1].slice(5)},Mounts:volumes.map(v=>({Type:'bind',Target:v.Destination,
      Source:v.Source,ReadOnly:false,BindOptions:{NonRecursive:true}}))}
  const fields=[cid,t.imageId,'1234:1234',t.workdir,labels,{Status:'exited',Running:false,StartedAt:'boot1'},
    h,volumes,{none:{}},'/bin/sh',['-c','exec sleep 90000'],new Date().toISOString()]
  const inspect=(values=fields,id=cid,nonce=receipt)=>validateInspection(values.map(v=>JSON.stringify(v)).join('\n'),e,profile,nonce,id)
  return {args,inspect,fields,receipt,e}
}
test('完整容器 ID、回执、镜像、用户、资源限额、命名空间和两个挂载均须一致',()=>{
  const {args,inspect,fields,e}=example()
  assert.equal(inspect().id,cid)
  assert.ok(args.includes('--pull=never') && args.includes('--read-only') && args.includes('--network=none'))
  assert.ok(args.includes(imageId) && !args.includes(template.image))
  assert.throws(()=>inspect(fields,cid.slice(0,12)))
  assert.throws(()=>inspect(fields,cid,randomUUID()))
  for (const [i,v] of [[0,'a'.repeat(64)],[1,'sha256:'+'b'.repeat(64)],[2,'0:0'],[3,'/home'],[4,{}],
    [5,{Status:'paused',Running:false}],[7,[]],[8,{bridge:{}}],[9,'/other'],[10,['-c','other']]]) {
    const data=structuredClone(fields)
    data[i]=v
    assert.throws(()=>inspect(data))
  }
  for (const change of [{Privileged:true},{CapAdd:['SYS_ADMIN']},{SecurityOpt:['seccomp=unconfined']},
    {PidMode:'host'},{IpcMode:'host'},{NetworkMode:'host'},{ReadonlyRootfs:false},{Devices:[{}]},
    {Binds:['/var/run/docker.sock']},{Mounts:[]},{PidsLimit:-1},{Memory:0},{NanoCpus:0},{Tmpfs:{}}]) {
    const data=structuredClone(fields)
    Object.assign(data[6],change)
    assert.throws(()=>inspect(data))
  }
  const data=structuredClone(fields)
  data[7][0].Source='/Users/user'
  assert.throws(()=>inspect(data))
  e.resources.containerSeal='invalid'
  assert.throws(()=>inspect(),/身份/)
})
test('模型凭据仅在 exec 进程按名解析，值不出现在预检查、启动参数和回显内容中',()=>{
  const name='OPENAI_API_KEY',secret='fixture-'+randomUUID()
  const saved=process.env[name]
  try {
    process.env[name]=secret
    const target={root:'/workspace'}
    const runtime={box:{id:cid,endpoint:'unix:///tmp/test.sock'},spec:{args:[],protocol:'codex'},
      report:{uid:1234},directory:'1:2',program:'/bin/codex',binary:'1:2:3:4',managed:{credentials:[name]}}
    const spec=supervisedSpec(target,runtime,'test',{})
    assert.ok(spec.args.includes(name))
    assert.ok(!JSON.stringify(spec).includes(secret))
    assert.throws(()=>childEnvironment(spec,{}))
    const env=childEnvironment(spec,{[name]:secret,OTHER_SECRET:'other',SSH_AUTH_SOCK:'ssh'})
    assert.equal(env[name],secret)
    assert.equal(env.OTHER_SECRET,undefined)
    assert.equal(env.SSH_AUTH_SOCK,undefined)
    assert.ok(!redact('echo '+secret).includes(secret))
    assert.ok(sensitiveContent(Buffer.from(secret)))
    assert.ok(!createArgs(example().e,'/profile',randomUUID(),'/tmp/cid').join(' ').includes(name))
  } finally {
    if (saved==null) delete process.env[name]
    else process.env[name]=saved
  }
})
test('离线 Docker CLI 故障注入，镜像缺失、标签漂移、额外卷和服务中断均不拉取或运行',async t=>{
  const {root}=fixture(t)
  const prior=process.env.PATH
  const socket=process.env.DOCKER_HOST,context=process.env.DOCKER_CONTEXT
  const log=join(root,'calls')
  const [policy]=templates([template])
  try {
    process.env.PATH=root+':/usr/bin:/bin'
    delete process.env.DOCKER_CONTEXT
    process.env.DOCKER_HOST='unix:///tmp/spm-test.sock'
    for (const [fail,answer] of [['info',''],['image',''],['','sha256:'+'d'.repeat(64)+' linux null'],['',imageId+' linux {"/data":{}}']]) {
      const program='#!'+process.execPath+'\n'+
        'const op=process.argv[4]; require("fs").appendFileSync('+JSON.stringify(log)+',op+"\\n");'+
        'if(op==='+JSON.stringify(fail)+')process.exit(2);'+
        'console.log(op==="info"?'+JSON.stringify('mock-engine-0000 linux 2 true true true true true ["name=seccomp,profile=builtin"]')+
        ':'+JSON.stringify(answer)+')'
      writeFileSync(join(root,'docker'),program,{mode:0o700})
      await assert.rejects(checkEngine(policy),/Docker|镜像/)
    }
    const calls=readFileSync(log,'utf8').trim().split('\n')
    assert.deepEqual(calls,['info','info','image','info','image','info','image'])
  } finally {
    process.env.PATH=prior
    if (socket==null) delete process.env.DOCKER_HOST
    else process.env.DOCKER_HOST=socket
    if (context==null) delete process.env.DOCKER_CONTEXT
    else process.env.DOCKER_CONTEXT=context
  }
})
