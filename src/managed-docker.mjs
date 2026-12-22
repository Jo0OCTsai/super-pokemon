// Policy-selected Docker CLI verbs only. Never use a name as a deletion or
// execution handle. An owned cidfile plus the two persisted identities allow
// recovery after losing docker create's stdout.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { chmodSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, privateDir, which } from './common.mjs'
import { unixEndpoint } from './transport.mjs'
import { childEnvironment } from './process.mjs'
import { environmentRow, operation, quickCheck, updateEnvironment, write } from './environment-ledger.mjs'
import { archiveRoot, identity, managedPaths, readSafe, resourceLock, stamp } from './environment-fs.mjs'
import { ensureIdle } from './environment-provider.mjs'
import { templates } from './environment-policy.mjs'
import { contract, digest } from './runner-contract.mjs'
import { probeTarget, supervisedSpec } from './runner-runtime.mjs'

const execute=promisify(execFile)
const hex=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value)
const format='{{json .Id}}\n{{json .Image}}\n{{json .Config.User}}\n{{json .Config.WorkingDir}}\n'+
  '{{json .Config.Labels}}\n{{json .State}}\n{{json .HostConfig}}\n{{json .Mounts}}\n{{json .NetworkSettings.Networks}}\n'+
  '{{json .Path}}\n{{json .Args}}\n{{json .Created}}'
const tmpfs='rw,noexec,nosuid,nodev,size=134217728,mode=1777'
const idle=['-c','exec sleep 90000']
async function docker(endpoint,args,reason='Docker 调用失败，请核对本机引擎、镜像及权限') {
  const bin=check(which('docker'),'没有找到 Docker CLI')
  const env=childEnvironment({runtime:'docker',env:endpoint?{DOCKER_HOST:endpoint,DOCKER_CONTEXT:''}:{}})
  try {
    const {stdout}=await execute(bin,endpoint?['--host',unixEndpoint(endpoint),...args]:args,
      {env,shell:false,timeout:15000,maxBuffer:256*1024,killSignal:'SIGKILL'})
    return stdout.trimEnd()
  } catch { throw new Error(reason) }
}
async function engineInfo() {
  const endpoint=unixEndpoint(!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST ||
    await docker(null,['context','inspect','--format','{{.Endpoints.docker.Host}}']))
  const info=await docker(endpoint,['info','--format','{{.ID}} {{.OSType}} {{.CgroupVersion}} {{.MemoryLimit}} {{.PidsLimit}} '+
    '{{.CPUCfsPeriod}} {{.CPUCfsQuota}} {{.SwapLimit}} {{json .SecurityOptions}}'])
  const match=info.match(/^([A-Za-z0-9:-]{12,128}) linux 2 true true true true true (.+)$/)
  check(match,'需要支持 cgroup v2、CPU、内存、交换和 PID 限额的 Linux Docker 引擎')
  const security=JSON.parse(match[2])
  check(security.some(v=>v==='name=seccomp,profile=builtin' || v==='name=seccomp,profile=default'),
    '需要 Docker 默认 seccomp 安全配置，未放宽策略')
  return {endpoint,id:match[1],rootless:security.includes('name=rootless')}
}
// This read-only inventory is advisory. Filtered labels never grant a
// stop, remove, mount or adoption capability, even if exactly one matches.
export async function containerInventory(instance) {
  const engine=await engineInfo()
  const ids=await docker(engine.endpoint,['ps','--all','--no-trunc','--filter','label=io.super-pokemon.instance='+instance,
    '--filter','label=io.super-pokemon.environment','--format','{{.ID}}'])
  const list=ids?ids.split('\n'):[]
  check(list.every(hex),'容器清单不完整，请核实引擎')
  return {engine,list}
}
export async function confirmNoContainer(id,proof) {
  const engine=await engineInfo()
  check(stamp(engine)===proof,'Docker 引擎身份已变化')
  const existing=await docker(engine.endpoint,['ps','--all','--no-trunc','--filter','label=io.super-pokemon.environment='+id,
    '--format','{{.ID}}'])
  check(!existing,'存在带有相同环境标识的容器，请由管理员核实')
}
export async function checkEngine(template) {
  const engine=await engineInfo()
  const image=await docker(engine.endpoint,['image','inspect','--format','{{.Id}} {{.Os}} {{json (index .Config "Volumes")}}',template.image],
    '节点没有准备好此镜像，未尝试下载')
  check(image===template.imageId+' linux null' || image===template.imageId+' linux {}',
    '镜像身份变化、不是 Linux 镜像或声明了额外卷，拒绝创建')
  check(template.credentials.every(name=>process.env[name]?.length>=8 && process.env[name].length<=4096 && !/[\r\n]/.test(process.env[name])),'节点缺少模板指定的模型凭据引用')
  return engine
}
export function checkTemplate(db,e) {
  const current=templates(db.policy?.environments?.templates ?? db.config?.environmentTemplates)
    .find(t=>t.id===e.plan.template.id)
  check(current && stamp(current)===stamp(e.plan.template),'容器模板已变化，请重新核实原授权')
}
export function checkProfile(db,e) {
  const {profile,parent,storage}=managedPaths(db.home,e.id,e.plan)
  check(identity(storage)===e.resources.storageId && identity(parent)===e.resources.parentId &&
    privateDir(parent)===parent && privateDir(storage)===storage &&
    identity(profile)===e.resources.profileId,'容器的专用 HOME 身份已变化')
  return profile
}
const cidFile=(db,e)=>join(archiveRoot(db.home,e.id),'container.id')
function cid(db,e) {
  const value=readSafe(cidFile(db,e),128).toString('ascii').trim()
  check(hex(value),'未取得完整容器 ID，不能按名称或标签接管')
  return value
}
const labels=(e,receipt)=>({'io.super-pokemon.environment':e.id,'io.super-pokemon.owner':receipt,
  'io.super-pokemon.instance':e.instance,'io.super-pokemon.policy':e.intent})
const mounts=(e,t,profile)=>[
  {source:e.resources.work,dest:t.workdir,rw:e.plan.agentMode==='work'},
  {source:profile,dest:'/home/agent',rw:true},
]
export function createArgs(e,profile,receipt,file) {
  const t=e.plan.template
  return ['create','--pull=never','--name','spm-'+e.id,'--cidfile',file,
    ...Object.entries(labels(e,receipt)).flatMap(([k,v])=>['--label',k+'='+v]),
    '--read-only','--init','--cap-drop=ALL','--security-opt=no-new-privileges','--network='+t.network,
    '--ipc=private','--cgroupns=private','--user='+t.uid+':'+t.gid,'--cpus='+t.cpus,'--memory='+t.memoryMiB+'m',
    '--memory-swap='+t.memoryMiB+'m','--pids-limit='+t.pids,'--restart=no','--log-driver=none','--no-healthcheck',
    '--tmpfs','/tmp:'+tmpfs,'--env','HOME=/home/agent','--env','SUPER_POKEMON_WORKER=1','--workdir',t.workdir,
    ...mounts(e,t,profile).flatMap(m=>['--mount','type=bind,src='+m.source+',dst='+m.dest+
      ',bind-recursive=disabled'+(m.rw?'':',readonly')]),'--entrypoint','/bin/sh',t.imageId,...idle]
}

// Do not record Config.Env, raw inspection results or Docker stderr.
export function validateInspection(raw,e,profile,receipt,id) {
  const t=e.plan.template
  const [actual,image,user,cwd,tags,state,h,volumes,networks,program,args,created]=raw.split('\n').map(s=>JSON.parse(s))
  check(hex(id) && actual===id && image===t.imageId && user===t.uid+':'+t.gid && cwd===t.workdir &&
    Object.entries(labels(e,receipt)).every(([k,v])=>tags?.[k]===v) && program==='/bin/sh' && stamp(args)===stamp(idle) &&
    !Number.isNaN(Date.parse(created)),'完整容器 ID、创建者、镜像、目录或用户不符')
  check(h.ReadonlyRootfs && h.Init && !h.Privileged && !h.CapAdd?.length && h.CapDrop?.length===1 &&
    h.CapDrop[0]==='ALL' && h.SecurityOpt?.length===1 && /^no-new-privileges(?:=true)?$/.test(h.SecurityOpt[0]) &&
    h.PidMode==='' && h.IpcMode==='private' && h.CgroupnsMode==='private' && !h.UTSMode &&
    !h.Devices?.length && !h.DeviceRequests?.length && !h.DeviceCgroupRules?.length && !h.VolumesFrom?.length &&
    !h.Binds?.length && !h.PublishAllPorts && !Object.keys(h.PortBindings || {}).length &&
    h.RestartPolicy?.Name==='no' && h.LogConfig?.Type==='none' &&
    h.NetworkMode===t.network && Object.keys(networks || {}).every(k=>k===t.network) &&
    h.PidsLimit===t.pids && h.NanoCpus===Math.round(t.cpus*1e9) && h.Memory===t.memoryMiB*1048576 &&
    h.MemorySwap===h.Memory && Object.keys(h.Tmpfs || {}).length===1 && h.Tmpfs['/tmp']===tmpfs,
    '容器的权限、网络或资源上限不符合模板')
  const approved=mounts(e,t,profile)
  check(h.Mounts?.length===2 && approved.every(m=>h.Mounts.some(v=>v.Type==='bind' && v.Target===m.dest &&
    v.Source===m.source && !v.ReadOnly===m.rw && v.BindOptions?.NonRecursive===true)) &&
    volumes.length===2 && approved.every(m=>volumes.some(v=>v.Type==='bind' && v.Source===m.source &&
      v.Destination===m.dest && v.RW===m.rw && ['rprivate','private'].includes(v.Propagation))),
    '实际挂载与受管副本不符，拒绝启动或删除')
  check(['created','running','exited'].includes(state.Status) && (!!state.Running===(state.Status==='running')) &&
    !state.Dead && !state.Paused && !state.Restarting,'容器状态异常，需核实')
  const signature=stamp([actual,image,created,user,cwd,receipt,approved])
  check(!e.resources.containerSeal || e.resources.containerSeal===signature,'容器身份与登记不一致')
  return {id,running:!!state.Running,started:state.StartedAt,status:state.Status,created,signature}
}
export async function inspectManaged(db,e,{recover=false}={}) {
  quickCheck(db.home,e)
  const profile=checkProfile(db,e)
  const receipt=db.one("SELECT * FROM environment_operations WHERE environment=? AND kind='docker_create' AND token=?",e.id,e.intent)
  check(receipt && e.instance===e.plan.instance && (recover || e.resources.containerSeal),'缺少创建登记，拒绝管理容器')
  const id=cid(db,e)
  check((e.resources.containerId===id || (recover && !e.resources.containerId)) && !e.resources.removed,'容器 ID 与登记不符')
  const engine=await engineInfo()
  check(stamp(engine)===stamp(e.plan.engine),'Docker 引擎身份已变化')
  const raw=await docker(engine.endpoint,['container','inspect','--format',format,id],'无法核实登记的完整容器 ID，请检查引擎和容器是否仍存在')
  const info=validateInspection(raw,e,profile,receipt.id,id)
  if (!recover) check(info.started===e.resources.started && info.running===!!e.resources.running,
    '容器在外部停止或重启，请先核实原环境')
  return info
}
function recordState(db,e,info,changes={}) {
  return updateEnvironment(db,e.id,{resources:{...e.resources,containerId:info.id,containerSeal:info.signature,
    containerCreated:info.created,started:info.started,running:info.running},...changes})
}
async function verifyLimits(db,e) {
  const t=e.plan.template
  // BusyBox test -w checks POSIX mode bits and can be true even on a
  // read-only bind. Cross-check the kernel mount flags against HostConfig.
  const probe=`set -eu
test "$(id -u)" = "$1" && test "$(pwd -P)" = "$2" || exit 1
test "$HOME" = /home/agent && test -w "$HOME" && test -r . || exit 1
mountMode() {
  while read -r mount parent device root target flags rest; do
    if [ "$target" = "$1" ]; then
      case ",$flags," in *",$2,"*) return 0 ;; *) return 1 ;; esac
    fi
  done </proc/self/mountinfo
  return 1
}
mountMode / ro
mountMode /home/agent rw
mountMode /tmp rw
mountMode /tmp noexec
mountMode /tmp nosuid
mountMode /tmp nodev
if [ "$3" = work ]; then mountMode "$2" rw; test -w .; else mountMode "$2" ro; fi
test ! -e /var/run/docker.sock
test ! -e /run/docker.sock
cd /sys/fs/cgroup
cat cpu.max memory.max pids.max
grep -E "^(CapEff|NoNewPrivs|Seccomp):" /proc/self/status`
  const output=await docker(e.plan.engine.endpoint,['exec',e.resources.containerId,'/bin/sh','-c',probe,'spm',
    String(t.uid),t.workdir,e.plan.agentMode],'不能核对容器内 UID、挂载权限或 cgroup 限额，请检查镜像和宿主 UID 映射')
  const [cpu,memory,pids]=output.split('\n')
  const [quota,period]=cpu.split(' ').map(Number)
  check(quota>0 && period>0 && quota/period===t.cpus && Number(memory)===t.memoryMiB*1048576 && Number(pids)===t.pids &&
    /^CapEff:\s+0+$/m.test(output) && /^NoNewPrivs:\s+1$/m.test(output) && /^Seccomp:\s+2$/m.test(output),
    '容器内实际资源限制或内核安全设置未生效')
}
export async function createManaged(db,e) {
  checkTemplate(db,e)
  quickCheck(db.home,e)
  e=updateEnvironment(db,e.id,{phase:'checking_image'})
  check(stamp(await checkEngine(e.plan.template))===stamp(e.plan.engine),'Docker 引擎身份变化，未创建')
  const {profile}=managedPaths(db.home,e.id,e.plan)
  mkdirSync(profile,{mode:0o700})
  if (e.plan.template.bindAccess==='private-parent') chmodSync(profile,0o707)
  const file=cidFile(db,e)
  const receipt=write(db,()=>{
    e=updateEnvironment(db,e.id,{phase:'creating_container',resources:{...e.resources,profileId:identity(profile)}})
    return operation(db,e.id,'docker_create',e.intent)
  })
  const id=await docker(e.plan.engine.endpoint,createArgs(e,profile,receipt.id,file),
    '容器创建未取得成功回执，请核实资源，禁止重复创建')
  check(hex(id) && id===cid(db,e),'容器创建回执与 CID 文件不符')
  const info=await inspectManaged(db,e,{recover:true})
  check(info.status==='created','新容器已被外部启动')
  e=write(db,()=>{
    operation(db,e.id,'docker_create',e.intent,'done')
    return recordState(db,e,info)
  })
  // Verify safety inside the actual runtime before it can receive any input.
  try { e=await startManaged(db,e,{preflight:true}) }
  finally {
    const current=environmentRow(db,e.id)
    if (current.resources.running) await stopManaged(db,current)
  }
}
export async function startManaged(db,e,{preflight=false}={}) {
  checkTemplate(db,e)
  const before=await inspectManaged(db,e)
  check(!before.running,'容器仍在运行，必须先核实之前的执行')
  check(stamp(await checkEngine(e.plan.template))===stamp(e.plan.engine),'镜像或执行端变化')
  const token=randomUUID()
  write(db,()=>{
    operation(db,e.id,'docker_start',token)
    updateEnvironment(db,e.id,{phase:'starting'})
  })
  const id=e.resources.containerId
  check((await docker(e.plan.engine.endpoint,['start',id]))===id,'容器启动没有可靠回执')
  const info=await inspectManaged(db,e,{recover:true})
  check(info.running,'容器未启动')
  e=write(db,()=>{
    operation(db,e.id,'docker_start',token,'done')
    return recordState(db,e,info,{phase:'starting'})
  })
  await verifyLimits(db,e)
  // A creation preflight checks the runtime only. The actual binary and
  // transport protocol are probed on each authorized launch.
  return preflight?e:updateEnvironment(db,e.id,{phase:'checking_agent'})
}
export async function stopManaged(db,e) {
  const before=await inspectManaged(db,e)
  if (!before.running) return e
  const id=e.resources.containerId
  write(db,()=>{
    operation(db,e.id,'docker_stop',before.started)
    updateEnvironment(db,e.id,{phase:'stopping'})
  })
  check((await docker(e.plan.engine.endpoint,['stop','--timeout','4',id]))===id,'未确认容器已停止')
  const info=await inspectManaged(db,e,{recover:true})
  check(!info.running && info.started===before.started,'容器停止证据不符')
  return write(db,()=>{
    operation(db,e.id,'docker_stop',before.started,'done')
    return recordState(db,e,info,{phase:e.current_run?'collecting':'stopped'})
  })
}
export async function stopIdle(db,e) {
  const release=resourceLock(db.home,'operation:'+e.id)
  try {
    e=environmentRow(db,e.id)
    ensureIdle(db,e,{allowSession:true})
    check(!e.current_run && e.plan.mode==='docker','当前没有可停止的空闲托管容器')
    if (e.plan.simulated) return {stopped:true}
    await stopManaged(db,e)
    return {id:e.id,stopped:true}
  } finally {release()}
}
export async function recoverManaged(db,e) {
  check(!e.current_run || e.phase!=='running','执行仍未停止')
  let info
  try { info=await inspectManaged(db,e,{recover:true}) }
  catch (error) {
    // An inspect failure is not proof of deletion. Require the original
    // ownership chain, a second observation from the same engine and a
    // stopped run before allowing access to the surviving bind sources.
    if (!e.resources.containerSeal || !e.resources.containerId) throw error
    quickCheck(db.home,e)
    checkProfile(db,e)
    check(db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='docker_create' AND token=? AND status='done'",
      e.id,e.intent),'没有完整的容器登记回执，拒绝推断外部删除')
    if (!(await reconcileContainerRemoval(db,e)).removed) throw error
    return write(db,()=>{
      const current=environmentRow(db,e.id)
      check(current.revision===e.revision,'容器核实期间环境已变化')
      ensureIdle(db,current,{allowSession:true,allowQueue:true})
      quickCheck(db.home,current)
      const reason='原引擎已无登记的容器。保留独立副本与历史，禁止重建续跑。'
      operation(db,e.id,'container_missing',e.resources.containerId,'done',reason)
      updateEnvironment(db,e.id,{resources:{...e.resources,externalRemoval:true,removed:true,running:false}})
    })
  }
  const starting=db.one("SELECT token FROM environment_operations WHERE environment=? AND kind='docker_start' AND status='pending' ORDER BY rowid DESC LIMIT 1",e.id)
  // Do not signal an externally restarted container. A lost start response
  // is only reconciled if the original start intent is still outstanding.
  check(!info.running || (e.resources.running && info.started===e.resources.started) || (starting && !e.resources.running),
    '原容器已在外部重启，请先人工核实并停止')
  const previous=e.resources.started
  e=recordState(db,e,info)
  operation(db,e.id,'docker_create',e.intent,'done')
  if (starting) operation(db,e.id,'docker_start',starting.token,
    info.started!==previous?'done':'failed','已核对原容器启动时间')
  if (!info.running && previous && info.started===previous &&
    db.one("SELECT 1 FROM environment_operations WHERE environment=? AND kind='docker_stop' AND token=?",e.id,previous))
    operation(db,e.id,'docker_stop',previous,'done','已复核停止')
  if (info.running) await stopManaged(db,e)
}
export async function reconcileContainerRemoval(db,e) {
  const id=cid(db,e)
  check(id===e.resources.containerId && e.resources.containerSeal,'容器回执不完整，请保留现场')
  const engine=await engineInfo()
  check(stamp(engine)===stamp(e.plan.engine),'Docker 引擎身份已变化')
  const match=await docker(engine.endpoint,['ps','--all','--no-trunc','--filter','id='+id,'--format','{{.ID}}'])
  if (!match) return {removed:true}
  check(match===id,'无法确认原容器是否存在')
  const info=await inspectManaged(db,e)
  check(!info.running,'原容器已被重新启动，不能确认回收')
  return {removed:false}
}

export async function removeManaged(db,e) {
  const info=await inspectManaged(db,e)
  ensureIdle(db,e)
  check(!info.running && info.id===e.resources.containerId && e.cleanup==='cleaning','不允许删除运行中或未登记的容器')
  check((await docker(e.plan.engine.endpoint,['rm',info.id]))===info.id,'容器删除未取得可靠回执，需核实')
}

// This object is private to the node. It is never serialized in the
// controller request, job plan, process command line or event stream.
export function managedRuntime(db,e) {
  checkTemplate(db,e)
  const {resources:r,plan:p}=e
  return {
    root:p.template.workdir,endpoint:p.engine.endpoint,credentials:p.template.credentials,
    binding:stamp([e.id,e.intent,e.physical,r.profileId,r.containerSeal]),
    inspect:async()=>{
      const current=environmentRow(db,e.id)
      check(current.intent===e.intent && current.resources.started===r.started &&
        current.current_run===e.current_run && current.cleanup==='none','容器启动身份或任务发生变化')
      return inspectManaged(db,current)
    },
  }
}

export async function managedLaunch(db,job,space,input,signal,session,dialog) {
  const e=environmentRow(db,job.environment)
  const {template}=e.plan
  check(!db.policy && !space.runner && e.current_run===job.runId && space.intent===e.intent &&
    space.containerId===e.resources.containerId,'未核实本机托管执行身份')
  const target=contract(db.config,{...space,agentVersion:template.agents[job.agent]},job.agent)
  const rule={...target,uid:template.uid,sessions:!!session}
  const policy={targets:[rule],agents:db.config.agents,permitEnvironment:e.id,managed:managedRuntime(db,e)}
  const prepared=await probeTarget(policy,target,signal,db.home,session && {...session,adapter:digest(dialog)})
  const launch=supervisedSpec(target,prepared,input,{verifyGroup:true})
  return {launch,version:target.version,binding:prepared.sessionBinding}
}
