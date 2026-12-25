import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { check, which } from './common.mjs'
import { acceptsContainer } from './targets.mjs'

// OpenSSH hands one command string to the remote login shell. Quote every
// static word independently. Neither task text nor excerpts are command words.
export const quote = arg => "'" + arg.replaceAll("'", "'\\''") + "'"
export function sshCommand(host, words) {
  const options = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'VerifyHostKeyDNS=no', 'UpdateHostKeys=no',
    'ForwardAgent=no', 'ForwardX11=no', 'Tunnel=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no',
    'ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'EscapeChar=none', 'ConnectTimeout=15',
    'ServerAliveInterval=30', 'ServerAliveCountMax=3']
  return { bin:which('ssh') || 'ssh', runtime:'ssh', args:['-T', ...options.flatMap(o=>['-o', o]), '--',
    host, 'exec ' + words.map(quote).join(' ')] }
}

// This shell lives only as long as one invocation. It must not start the
// agent on EOF during preflight or a partial input transfer. A clean wrapper
// exit plus its report distinguishes an agent error from a lost client.
const wrapper = `
gate=$1
root=$2
input=$3
shift 3
oldIFS=$IFS
IFS=:
set -f
safePath= sep=
for dir in $PATH; do
  case "$dir" in /*) safePath=$safePath$sep$dir; sep=: ;; esac
done
set +f
IFS=$oldIFS
[ -n "$safePath" ] || exit 122
export PATH="$safePath"
cd -P "$root" && [ "$PWD" = "$root" ] && [ "$(pwd -P)" = "$root" ] || exit 121
command -v "$1" >/dev/null 2>&1 || exit 122
command -v cat >/dev/null 2>&1 && [ "$(command -v printf)" = printf ] || exit 122
printf '\\n%s:ready\\n' "$gate" >&2
IFS= read -r permit && [ "$permit" = "$gate" ] || exit 123
# A suffix after the payload also preserves trailing newlines in $(cat).
# Never export the body to the Agent or put stdin-mode data in process argv.
unset spm_body
spm_body=$(cat) || exit 123
case "$spm_body" in
  *"$gate:end") spm_body=\${spm_body%"$gate:end"} ;;
  *) exit 123 ;;
esac
if [ "$input" = argv ]; then
  "$@" "$spm_body"
else
  printf '%s' "$spm_body" | "$@"
fi
status=$?
printf '\\n%s:exit:%s\\n' "$gate" "$status" >&2
exit 0`

export function dockerCommand(ssh, args, endpoint) {
  const env = endpoint ? { DOCKER_CONTEXT:'', DOCKER_HOST:endpoint } : {}
  const words = endpoint ? ['--host',endpoint,...args] : args
  if (!ssh) return { bin:which('docker') || 'docker', runtime:'docker', args:words, env }
  const settings = Object.entries(env).map(([k,v])=>k+'='+v)
  return sshCommand(ssh, ['env', ...settings, 'docker', ...words])
}

export function containerCommand({ ssh, assignments, command }, id, endpoint) {
  return dockerCommand(ssh, ['exec', '-i', ...assignments.flatMap(pair=>['--env',pair]), id, ...command], endpoint)
}

export function transportSpec(place, words, env, input, argv = false) {
  const { ssh, container, containerId, root } = place
  const gate = 'spm-' + randomUUID()
  const command = ['sh', '-c', wrapper, 'super-pokemon', gate, root, argv ? 'argv' : 'stdin', ...words]
  const assignments = Object.entries(env).map(([k,v])=>k+'='+v)
  if (!container) return { ...sshCommand(ssh,['env', ...assignments, ...command]), gate, input }
  const docker = { ssh, container, containerId, assignments, command }
  return { ...containerCommand(docker, container), docker, gate, input }
}

const format = '{{.Endpoints.docker.Host}}'
const remoteEndpoint = `if [ -z "$DOCKER_CONTEXT" ] && [ -n "$DOCKER_HOST" ]; then
  printf '%s\\n' "$DOCKER_HOST"
else
  exec docker context inspect --format '${format}'
fi`

export function unixEndpoint(value) {
  check(typeof value === 'string' && value === value.trim() && value.length <= 4096,
    '只允许本地 Docker Unix 套接字，请检查 docker context 和 DOCKER_HOST')
  const path = value.slice('unix://'.length)
  check(/^unix:\/\/\/[^?#%\\\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+$/u.test(value) && path !== '/' &&
    !path.endsWith('/') && posix.normalize(path) === path, '只允许本地 Docker Unix 套接字，请检查 docker context 和 DOCKER_HOST')
  return value
}

export class TargetChanged extends Error {}

// Even over SSH the endpoint belongs to the execution node. Probe with empty
// stdin, then pin both the socket and the full ID. Never invoke exec by name.
export async function dockerEndpoint(ssh, probe) {
  return unixEndpoint(ssh ? await probe(sshCommand(ssh,['sh','-c',remoteEndpoint])) :
    !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST ? process.env.DOCKER_HOST :
      await probe(dockerCommand('', ['context','inspect','--format',format])))
}
export async function runningContainer(target, probe) {
  const { ssh, container } = target
  const endpoint = await dockerEndpoint(ssh,probe)
  const info = await probe(dockerCommand(ssh, ['container','inspect','--format','{{.Id}} {{.State.Running}}',container], endpoint))
  const [,id,running] = /^([0-9a-f]{64}) (true|false)$/u.exec(info) || []
  check(id, '请检查容器身份、运行状态和 Docker 权限')
  if (!acceptsContainer(target,id))
    throw new TargetChanged('容器身份发生变化，未发送任务。若已更换容器，请登记新工作区')
  check(running === 'true', '请检查容器运行状态')
  return {id,endpoint}
}
export async function prepareDocker(spec, probe) {
  const {id,endpoint} = await runningContainer(spec.docker,probe)
  return { ...containerCommand(spec.docker,id,endpoint), gate:spec.gate, input:spec.input, containerId:id,
    protocol:spec.protocol, root:spec.root }
}
