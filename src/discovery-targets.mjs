import { constants, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { check, contains, foldedPath } from './common.mjs'
import { destination } from './targets.mjs'
import { spaceBoundaries } from './spaces.mjs'
import { runProcess, ExecutionTimeout } from './process.mjs'
import { containerCommand, dockerCommand, dockerEndpoint, runningContainer, sshCommand, TargetChanged } from './transport.mjs'
import { standardAlias } from './discovery-files.mjs'

function hostName(value) {
  try { return value && destination({ssh:value,root:'/probe'}).ssh }
  catch { return '' }
}

// Only offer literal Host aliases. No ssh -G (which could run Match exec),
// DNS lookups, key/known_hosts inspection or unsolicited connections.
export async function sshHosts(store) {
  const registered=store.many("SELECT DISTINCT ssh FROM spaces WHERE ssh<>'' ORDER BY ssh LIMIT 401")
  const hosts=new Set(registered.map(s=>s.ssh).filter(hostName))
  const root=standardAlias(join(homedir(),'.ssh'))
  const queue=[join(root,'config')]
  let truncated=hosts.size>400,skipped=0,remaining=262144,includes=0
  async function include(pattern) {
    if (++includes>32) {truncated=true;return}
    if (pattern.length>2048 || pattern.split('*').length>2) {skipped++;return}
    const path=pattern.startsWith('~/')?standardAlias(join(homedir(),pattern.slice(2))):
      pattern.startsWith('/')?standardAlias(pattern):join(root,pattern)
    const name=basename(path),dir=dirname(path)
    if (!contains(root,path) || !/^[\w./*-]+$/.test(name) || !/^(?:config(?:[.-].+)?|.+\.conf)$/.test(name) ||
        dir.includes('*') || await fs.realpath(dir)!==dir) {skipped++;return}
    if (!name.includes('*')) {
      if (!queue.includes(path) && queue.length<32) queue.push(path)
      else if (queue.length>=32) truncated=true
      return
    }
    const [prefix,suffix]=name.split('*')
    let entries=0
    for await (const item of await fs.opendir(dir)) {
      if (++entries>512 || queue.length>=32) {truncated=true;break}
      const file=join(dir,item.name)
      if (item.isFile() && item.name.startsWith(prefix) && item.name.endsWith(suffix) &&
          item.name.length>=prefix.length+suffix.length && !queue.includes(file)) queue.push(file)
    }
  }
  for (const path of queue) {
    let file
    try {
      if (await fs.realpath(path)!==path) {skipped++;continue}
      file=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      const st=await file.stat()
      if (!st.isFile() || st.nlink!==1 || st.size>remaining) {truncated=true;continue}
      remaining-=st.size
      const bytes=Buffer.alloc(st.size)
      const {bytesRead}=await file.read(bytes,0,st.size,0)
      if (bytesRead!==st.size) {skipped++;continue}
      for (const line of bytes.toString('utf8').split(/\r?\n/)) {
        const match=/^\s*(Host|Include)(?:\s*=\s*|\s+)([^#]+)/i.exec(line)
        if (!match) continue
        for (const part of match[2].trim().split(/\s+/)) {
          const value=part.replace(/^"(.*)"$/,'$1')
          if (match[1].toLowerCase()==='include') {
            try { await include(value) } catch {skipped++}
          } else if (hostName(value) && !value.includes('@')) hosts.add(value)
          if (hosts.size>=400) {truncated=true;break}
        }
        if (hosts.size>=400) break
      }
    } catch (err) {
      if (err.code!=='ENOENT') skipped++
    } finally {await file?.close()}
    if (hosts.size>=400) break
  }
  return {hosts:[...hosts].slice(0,400).sort(),truncated,skipped}
}

export function discoveryTarget(input) {
  check(input && ['ssh','docker','ssh-docker'].includes(input.kind),'请选择 SSH 主机或 Docker 容器。')
  const {kind,ssh,container,containerId}=destination({kind:input.kind,ssh:input.ssh,container:input.container,
    containerId:input.containerId,root:'/probe'})
  return {kind,ssh,container,containerId}
}

export const targetKey=target=>target?JSON.stringify([target.ssh,target.containerId || target.container]):'local'
export const targetName=target=>[
  target.ssh && 'SSH '+target.ssh,
  target.container && 'Docker '+target.container+(target.containerId?' #'+target.containerId.slice(0,12):''),
].filter(Boolean).join(' · ')

function allowedRoots(boundaries,target) {
  check(!/^spm-[\da-f-]{36}$/i.test(target.container),'托管容器请从执行环境进入。')
  return boundaries(target)
}

function probe(signal) {
  return (spec,input='',probeLimit=4096,allowEmpty=false)=>runProcess({...spec,input,probe:true,probeLimit,allowEmpty},
    {agent:spec.runtime,timeoutMs:15000,signal})
}

export async function listContainers(store,host,signal) {
  const ssh=host?discoveryTarget({kind:'ssh',ssh:host}).ssh:''
  const run=probe(signal)
  const endpoint=await dockerEndpoint(ssh,run)
  const text=await run(dockerCommand(ssh,['ps','--no-trunc','--format','{{.ID}}\t{{.Names}}'],endpoint),'',262144,true)
  const boundaries=spaceBoundaries(store)
  const containers=[]
  let skipped=0,truncated=false
  for (const line of text?text.split('\n'):[]) {
    if (containers.length>=400) {truncated=true;break}
    try {
      const [containerId,container,...extra]=line.split('\t')
      check(!extra.length && /^[0-9a-f]{64}$/.test(containerId),'container')
      const target=discoveryTarget({kind:ssh?'ssh-docker':'docker',ssh,container,containerId})
      allowedRoots(boundaries,target)
      containers.push({container,containerId})
    } catch {skipped++}
  }
  return {containers,truncated,skipped}
}

// Pin both the socket and full container ID before running any reader.
// Never execute by name, even if the list and scan are seconds apart.
export async function connectDiscovery(store,input,signal) {
  let target=discoveryTarget(input),endpoint
  const run=probe(signal)
  let roots=allowedRoots(spaceBoundaries(store),target)
  if (target.container) {
    const checked=await runningContainer(target,run)
    endpoint=checked.endpoint
    target={...target,containerId:checked.id}
    roots=allowedRoots(spaceBoundaries(store),target)
  }
  const execute=(command,data='')=>{
    const assignments=['SUPER_POKEMON_WORKER=1']
    const spec=target.container?containerCommand({...target,assignments,command},target.containerId,endpoint):
      sshCommand(target.ssh,['env',...assignments,...command])
    return run(spec,data,4000000)
  }
  return {target,execute,roots}
}

export function remoteIssue(error) {
  if (error instanceof TargetChanged) return 'containerChanged'
  if (error instanceof ExecutionTimeout || error?.name==='TimeoutError') return 'timeout'
  if (/托管容器|受管副本/.test(error.message)) return 'protected'
  if (/docker|容器/i.test(error.message)) return 'docker'
  if (['scope','inaccessible','protocol','index','runtime','stat','absent'].includes(error.message)) return error.message
  return 'connection'
}

export function protectedRemote(roots,path) {
  const lower=foldedPath(path)
  return roots.some(root=>contains(foldedPath(root),lower) || contains(lower,foldedPath(root)))
}
