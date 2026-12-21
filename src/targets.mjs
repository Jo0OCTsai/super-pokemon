import { posix } from 'node:path'
import { check, redact } from './common.mjs'

// The two independent choices are persisted separately. Keep kind and target as
// a compatibility view for the original three kinds and existing CLI consumers.
export function location({ ssh = '', container = '', containerId = '', resource = '', root }) {
  const transport = ssh ? 'ssh' : 'local'
  const runtime = container ? 'docker' : 'host'
  const kind = container ? (ssh ? 'ssh-docker' : 'docker') : transport
  const node = ssh ? 'ssh:' + ssh : 'local'
  return { kind, target:kind === 'ssh-docker' ? '' : ssh || container, node, transport, ssh,
    runtime, container, containerId, root, resource }
}

export function acceptsContainer({ container, containerId }, id) {
  return (!containerId || containerId === id) && (!/^[0-9a-f]{64}$/.test(container) || container === id)
}

export function destination(input, before) {
  const kind = input.kind ?? before?.kind
  const legacy = input.target
  const ssh = input.ssh ?? (kind === 'ssh' ? legacy : undefined) ?? before?.ssh ?? ''
  const container = input.container ?? (kind === 'docker' ? legacy : undefined) ?? before?.container ?? ''
  const containerId = input.containerId ?? before?.containerId ?? ''
  const resource = input.resource ?? before?.resource ?? ''
  const path = input.root ?? before?.root
  check(typeof ssh === 'string' && (!ssh || /^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]{0,200}$/.test(ssh)) &&
    ssh.length <= 255 && redact(ssh) === ssh, 'SSH 目标无效，请使用配置别名或 user@host')
  check(typeof container === 'string' && (!container || /^[a-zA-Z0-9][\w.-]{0,127}$/.test(container)) &&
    redact(container) === container, '容器名称或 ID 无效')
  check(typeof containerId === 'string' && (!containerId || (container && /^[0-9a-f]{64}$/.test(containerId))),
    '容器身份应为 64 位完整 ID')
  check(!containerId || acceptsContainer({ container },containerId), '容器标识与固定 ID 不一致')
  check(typeof resource === 'string' && (!resource || /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(resource)) &&
    redact(resource) === resource, '共享资源标识需以小写字母或数字开头，仅含小写字母、数字、点、-、_，最多 64 位')
  check(typeof path === 'string' && path.length <= 2048 && path.startsWith('/') &&
    !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(path) && !path.split('/').includes('..'),
  '请输入目标环境中的绝对路径，不能包含上级目录或控制字符')
  const root = posix.normalize(path).replace(/\/$/, '')
  check(root && root !== '/', '请指定具体工作目录')
  const dest = location({ ssh, container, containerId, root, resource })
  check((kind == null || kind === dest.kind) && (legacy == null || legacy === dest.target) &&
    (input.transport == null || input.transport === dest.transport) && (input.runtime == null || input.runtime === dest.runtime) &&
    (input.node == null || input.node === dest.node), '执行目标与连接方式或运行环境不一致')
  return dest
}

// Expose only the approved location, never the full plan or custom arguments.
// A historical job with an incomplete plan has no trustworthy location.
export function approvedDestination(plan) {
  try {
    const saved = JSON.parse(plan)
    if (!saved?.kind || typeof saved.target !== 'string') return null
    return destination(saved)
  } catch { return null }
}
