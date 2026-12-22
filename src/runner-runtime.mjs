// Only the node policy may select an executable. The controller sends a hash
// of its intended invocation and gets a refusal if the two adapters disagree.
import { randomUUID } from 'node:crypto'
import { accessSync, constants, statSync, realpathSync } from 'node:fs'
import { compatibleVersion, sessionSpec, resumeArgs, profileIdentity } from './session-spec.mjs'
import { adapter, directoryIdentity } from './harness.mjs'
import { contains, which, protectReferences } from './common.mjs'
import { runProcess } from './process.mjs'
import { unixEndpoint } from './transport.mjs'
import { contract, digest, record, requireRunner, RunnerError, validateTarget } from './runner-contract.mjs'

const env = {SUPER_POKEMON_WORKER:'1'}
const probe = (spec,signal,limit=4096) => runProcess({...spec,probe:true,probeLimit:limit,input:''},
  {agent:'Runner',signal,timeoutMs:5000})
const docker = (args,endpoint) => ({
  bin:which('docker') || 'docker',runtime:'docker',args:endpoint ? ['--host',endpoint,...args] : args,
  env:endpoint ? {DOCKER_HOST:endpoint,DOCKER_CONTEXT:''} : {},
})
const inside = (box,words,extra=env,refs=[]) => docker(['exec','-i',...refs.flatMap(key=>['--env',key]),
  ...Object.entries(extra).flatMap(([k,v])=>['--env',k+'='+v]),box.id,...words],box.endpoint)

// A local bind source may be a symlink. A VM-backed engine may instead
// report paths that exist only on the engine, so always check the raw path.
function physical(path) {
  try { return realpathSync.native(path) } catch { return path }
}
function safeMounts(mounts,socket,home) {
  const sockets = [socket,physical(socket),'/var/run/docker.sock','/run/docker.sock']
  const sensitive = p=>typeof p!=='string' || !p.startsWith('/') || p==='/' ||
    /^\/(?:root|home|Users)(?:\/[^/]+)?\/?$/.test(p) ||
    /(?:^|\/)(?:\.ssh|\.super-pokemon(?:-runner)?|docker\.sock|id_rsa|id_ed25519)(?:\/|$)/.test(p)
  const allowed = path=>!sensitive(path) && !sockets.some(s=>contains(path,s)) &&
    !(home && (contains(path,home) || contains(home,path)))
  return Array.isArray(mounts) && mounts.every(m=>record(m) && !sensitive(m.Destination) &&
    (m.Source==='' ? m.Type==='tmpfs' : allowed(m.Source) && allowed(physical(m.Source))))
}

// Inspect only the fields needed for admission. Never copy Config.Env,
// container labels, or mount sources to the controller or the event log.
async function inspectContainer(t,signal,home,managed) {
  if (managed) {
    // Managed binds include a dedicated, otherwise forbidden /home/agent.
    // Their stricter check compares every mount to the original receipt.
    const info=await managed.inspect()
    signal.throwIfAborted()
    requireRunner(info.running && info.id===t.containerId && managed.root===t.root,'container')
    return {id:info.id,endpoint:managed.endpoint,started:info.started,mounts:info.signature}
  }
  const endpoint = unixEndpoint(!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST || await probe(
    docker(['context','inspect','--format','{{.Endpoints.docker.Host}}']),signal))
  const fmt = '{{.Id}} {{.State.Running}} {{.State.StartedAt}} {{.HostConfig.Privileged}} {{json .HostConfig.PidMode}} {{json .Mounts}}'
  const info = await probe(docker(['container','inspect','--format',fmt,t.container],endpoint),signal,65536)
  const [,id,started,raw] = /^([a-f0-9]{64}) true (\S+) false "" (.+)$/.exec(info) || []
  requireRunner(id === t.containerId,'container')
  const mounts = JSON.parse(raw)
  requireRunner(safeMounts(mounts,endpoint.slice('unix://'.length),home),'container')
  return {id,endpoint,started,mounts:digest(mounts)}
}

// The service is also the final authority on user, mode, version, and
// whether a particular container or physical host directory is allowed.
export function authorize(policy,target,session) {
  const t = validateTarget(target)
  requireRunner(policy.permitEnvironment===t.environment,'policy')
  const rule = policy.targets.find(r=>record(r) && r.direct!==false && r.root===t.root && (r.container ?? '')===t.container &&
    (r.containerId ?? '')===t.containerId && r.agent===t.agent && r.version===t.version &&
    r.mode===t.mode && r.output===t.output)
  requireRunner(rule && (!t.container || (Number.isInteger(rule.uid) && rule.uid>0)),'policy')
  const agents = policy.agents ?? {}
  requireRunner(record(agents),'policy')
  const spec = adapter({agents},t.agent,{...t,kind:'ssh'})
  const expected = contract({agents},{...t,agentVersion:t.version},t.agent)
  requireRunner(t.command===expected.command && t.protocol===expected.protocol,'command')
  let dialog
  if (session) {
    requireRunner(rule.sessions===true && !spec.custom && t.output==='auto','sessions')
    dialog=sessionSpec({agents},t,t.agent)
    requireRunner(compatibleVersion(dialog,t.version) && session.adapter===digest(dialog),'command')
  }
  return {spec,dialog,uid:rule.uid ?? process.getuid(),resource:rule.resource ?? '',
    versionFlag:spec.custom ? agents[t.agent].versionFlag ?? '--version' : '--version'}
}

const shellPath = `
oldIFS=$IFS
IFS=:
set -f
safePath= sep=
for dir in $PATH; do
  case "$dir" in /*) safePath=$safePath$sep$dir; sep=: ;; esac
done
IFS=$oldIFS
set +f
[ -n "$safePath" ] || exit 1
export PATH="$safePath"
cd -P "$1" && [ "$(pwd -P)" = "$1" ] || exit 1
`
const checkBox = shellPath + `
test -r . && test -x . && { [ "$3" = plan ] || test -w .; } || exit 1
command -v setsid >/dev/null && command -v cat >/dev/null && [ -r /proc/self/stat ] || exit 1
bin=$(command -v "$2") || exit 1
case "$bin" in /*) ;; *) exit 1 ;; esac
[ -f "$bin" ] && [ -x "$bin" ] || exit 1
printf '%s\\n' "$(id -u)" "$(stat -c '%d:%i' .)" "$(stat -Lc '%d:%i:%s:%Y' "$bin")" "$bin"
`
function hostIdentity(bin) {
  const st = statSync(bin,{bigint:true})
  return [st.dev,st.ino,st.size,st.mtimeNs].join(':')
}
function checkHostAccess({root,mode}) {
  accessSync(root,constants.R_OK | constants.X_OK | (mode==='work' ? constants.W_OK : 0))
}

export async function probeTarget(policy,target,signal,home,session) {
  const {spec,dialog,uid,resource,versionFlag} = authorize(policy,target,session)
  const {container,root,agent} = target
  let box, actualUser, directory, binary, program
  try {
    if (container) {
      box = await inspectContainer(target,signal,home,policy.managed)
      const output = await probe(inside(box,['sh','-c',checkBox,'spm',root,spec.bin,target.mode]),signal)
      const lines = output.split('\n')
      requireRunner(lines.length===4 && /^\d+$/.test(lines[0]) && /^\d+:\d+$/.test(lines[1]) &&
        /^\d+:\d+:\d+:\d+$/.test(lines[2]) && lines[3].startsWith('/'),'directory')
      actualUser = Number(lines[0])
      ;[,directory,binary,program] = lines
    } else {
      directory = directoryIdentity(root)
      requireRunner(realpathSync.native(root)===root,'directory')
      requireRunner(!home || (!contains(root,home) && !contains(home,root)),'directory')
      checkHostAccess(target)
      actualUser = process.getuid()
      program = requireRunner(which(spec.bin),'version')
      binary = hostIdentity(realpathSync(program))
    }
    requireRunner(actualUser===uid,'directory')
  } catch (e) {
    if (e instanceof RunnerError) throw e
    throw new RunnerError(container ? 'container' : 'directory')
  }
  const execute = args => probe(box ?
    inside(box,['sh','-c',shellPath+'shift; exec "$@"','spm',root,program,...args],{...env,...spec.env}) :
    {bin:program,args,cwd:root,cwdIdentity:directory,env:{...env,...spec.env},runtime:spec.custom?'custom':agent},signal,65536)
  try {
    const version = (await execute([versionFlag])).match(/(?:^|[\s(])v?(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)(?=[\s)]|$)/m)?.[1]
    requireRunner(version === target.version,'version')
  } catch { throw new RunnerError('version') }
  if (dialog) {
    const flag={codex:'--listen',dsh:'--profile',pi:'--mode',claude:'--input-format'}[agent]
    try {
      const help=await execute(agent==='codex' ? ['app-server','--help'] : ['--help'])
      requireRunner(help.includes(flag),'command')
    } catch { throw new RunnerError('command') }
  } else if (!spec.custom) {
    try {
      const help = await execute(agent==='codex' ? ['exec','--help'] :
        agent==='dsh' ? ['--profile','headless','--help'] : ['--help'])
      for (const flag of spec.args.filter(s=>s.startsWith('-') && s!=='-')) {
        requireRunner(new RegExp('(?:^|[\\s,\\[])'+flag+'(?=[\\s,=\\]]|$)','m').test(help),'command')
      }
    } catch { throw new RunnerError('command') }
  }
  // The init PID, start time and VM device numbers change on controlled
  // boots. The approved image, private profile and copy may not change.
  const managed=policy.managed
  const binding = managed ? digest([managed.binding,uid,program,box.id,box.mounts,resource,target.command]) :
    digest([directory,uid,program,binary,box,resource,target.command])
  const report = {binding,uid,version:target.version,protocol:spec.protocol,mode:target.mode,
    containerId:target.containerId,capabilities:spec.capabilities}
  // Keep the inspected target binding comparable to a v1 probe. The
  // additional private binding pins the session profile and history roots.
  const sessionBinding=dialog && digest([binding,dialog,box ? box.id : profileIdentity()])
  const launch=dialog && session.sessionId ? {...dialog,args:resumeArgs(dialog,session)} : spec
  return {report,box,program,directory,binary,spec:launch,resource,home,sessionBinding,managed}
}

// An outer shell waits outside the setsid group. The inner leader publishes
// its PID and Linux start time before any input. Cancellation targets that
// exact incarnation only. Losing the client or its report is inconclusive.
const leader = shellPath + `
[ "$(id -u)" = "$2" ] && [ "$(stat -c '%d:%i' .)" = "$3" ] &&
  [ "$(stat -Lc '%d:%i:%s:%Y' "$7")" = "$4" ] || exit 121
gate=$5
input=$6
shift 6
identity=$(cat /proc/$$/stat) || exit 122
identify() {
  [ "$3" = "$$" ] && [ "$4" = "$$" ] || exit 122
  printf '\\n%s:ready:%s:%s\\n' "$gate" "$$" "\${20}" >&2
}
identify \${identity##*) }
IFS= read -r permit && [ "$permit" = "$gate" ] || exit 123
if [ "$input" = dialog ]; then exec "$@"; fi
unset spm_body
spm_body=$(cat) || exit 123
case "$spm_body" in
  *"$gate:end") spm_body=\${spm_body%"$gate:end"} ;;
  *) exit 123 ;;
esac
if [ "$input" = argv ]; then exec "$@" "$spm_body"; else printf '%s' "$spm_body" | "$@"; fi`
const waitGroup = `
gate=$1
shift
setsid "$@"
status=$?
printf '\\n%s:exit:%s\\n' "$gate" "$status" >&2
exit 0`
const signalGroup = `
pid=$1
birth=$2
identity=$(cat "/proc/$pid/stat") || exit 1
set -- \${identity##*) }
[ "$3" = "$pid" ] && [ "$4" = "$pid" ] && [ "\${20}" = "$birth" ] || exit 1
kill -KILL "-$pid" && echo signalled`
const checkGroup = `
pid=$1
[ -r /proc/self/stat ] && [ -r /proc/1/stat ] || exit 1
seenSelf=
for f in /proc/[0-9]*/stat; do
  # comm can contain spaces, closing parentheses and newlines. Only the
  # last line contains the fields following the final closing parenthesis.
  identity=
  while IFS= read -r line; do identity=$line; done <"$f"
  if [ -z "$identity" ]; then [ ! -e "$f" ] && continue; exit 1; fi
  set -- \${identity##*) }
  [ "$#" -ge 20 ] && [ "$3" != "$pid" ] || exit 1
  case "$3" in *[!0-9]*) exit 1 ;; esac
  if [ "$f" = "/proc/$$/stat" ]; then seenSelf=yes; fi
done
[ "$seenSelf" = yes ] || exit 1
echo stopped`

export function supervisedSpec(target,prepared,input,supervision) {
  const {report,box,program,directory,binary,spec} = prepared
  const extra = {...env,...spec.env}
  if (!box) {
    supervision.checkHost = () => {
      checkHostAccess(target)
      requireRunner(directoryIdentity(target.root)===directory && realpathSync.native(target.root)===target.root,'directory')
      requireRunner(which(spec.bin)===program && hostIdentity(program)===binary,'version')
    }
    return {bin:program,args:spec.argv?[...spec.args,input]:spec.args,input:spec.argv?'':input,
      cwd:target.root,cwdIdentity:directory,env:extra,runtime:spec.custom?'custom':target.agent,
      protocol:spec.protocol,supervision}
  }
  const gate = 'runner-'+randomUUID()
  supervision.checkContainer = async signal => {
    const current = await inspectContainer(target,signal,prepared.home,prepared.managed)
    requireRunner(digest(current)===digest(box) && supervision.pid > 1,'container')
  }
  if (prepared.sessionBinding) supervision.checkDialog = async signal => {
    await supervision.checkContainer(signal)
    const inspected = await probe(inside(box,['sh','-c',checkBox,'spm',target.root,spec.bin,target.mode]),signal)
    requireRunner(inspected===[report.uid,directory,binary,program].join('\n'),'changed')
  }
  const groupProbe = async (script,...args) => {
    const signal = AbortSignal.timeout(4000)
    await supervision.checkContainer(signal)
    return probe(inside(box,['sh','-c',script,'spm',String(supervision.pid),...args]),signal)
  }
  supervision.stopContainer = () => groupProbe(signalGroup,supervision.birth)
  supervision.containerStopped = async () => await groupProbe(checkGroup)==='stopped'
  const credentialRefs=prepared.managed?.credentials ?? []
  protectReferences(credentialRefs)
  return {...inside(box,['sh','-c',waitGroup,'spm',gate,'sh','-c',leader,'spm',
    target.root,String(report.uid),directory,binary,gate,prepared.sessionBinding?'dialog':spec.argv?'argv':'stdin',program,...spec.args],extra,credentialRefs),
    credentialRefs,root:target.root,gate,input,protocol:spec.protocol,containerId:box.id,supervision}
}
