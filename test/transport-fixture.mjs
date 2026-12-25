// Offline stand-ins for the transport binaries. All paths, commands and
// keys belong to this temporary fixture. Neither program has network access
// to a real SSH or Docker client via its implementation.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { quote } from '../src/transport.mjs'

export const containerId = 'a'.repeat(64)
export const endpoint = 'unix:///run/test.sock'
const script = fileURLToPath(import.meta.url)
export function installTransport(dir, { dockerOnly = false } = {}) {
  const logfile = join(dir,'commands.jsonl')
  const config = join(dir,'target.json')
  const configure = data => writeFileSync(config, JSON.stringify({ endpoint, id:containerId, ...data }))
  configure({})
  for (const bin of dockerOnly ? ['docker'] : ['docker','ssh']) {
    const command = [process.execPath, script, dir, bin].map(quote).join(' ')
    writeFileSync(join(dir,bin),'#!/bin/sh\nexec ' + command + ' "$@"\n',{ mode:0o700 })
  }
  return { configure, commands:()=>existsSync(logfile) ? readFileSync(logfile,'utf8').trim().split('\n').map(line=>JSON.parse(line)) : [] }
}

function run(dir, bin, args) {
  const config = JSON.parse(readFileSync(join(dir,'target.json'),'utf8'))
  const { id, endpoint, drop, delay, running = true } = config
  const record = data => appendFileSync(join(dir,'commands.jsonl'), JSON.stringify({ bin, ...data })+'\n')
  const env = { PATH:(config.pathPrefix || '')+dir+':/usr/bin:/bin', HOME:dir }
  const execute = (program, argv) => {
    const result = spawnSync(program, argv, { env, cwd:dir, stdio:'inherit' })
    process.exitCode = result.status ?? 255
  }
  assert.ok(!process.env.EXTRA_PRIVATE && !process.env.OPENAI_API_KEY && !process.env.SUPER_POKEMON_HOME)
  if (bin === 'ssh') {
    assert.ok(args.includes('-T') && args.includes('StrictHostKeyChecking=yes') && args.includes('BatchMode=yes'))
    assert.ok(args.includes('ClearAllForwardings=yes') && args.includes('ForwardAgent=no') && args.includes('ForwardX11=no'))
    assert.ok(args.includes('Tunnel=no') && args.includes('ControlPath=none') && args.includes('PermitLocalCommand=no'))
    assert.ok(args.includes('VerifyHostKeyDNS=no') && args.includes('UpdateHostKeys=no'))
    assert.equal(args.at(-3),'--')
    assert.equal(args.at(-2),'fixture.invalid')
    assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT)
    record({ args })
    if (config.reject) {
      process.stderr.write('Permission denied\n')
      process.exitCode = 255
      return
    }
    if (config.remoteHost) env.DOCKER_HOST = config.remoteHost
    return execute('/bin/sh',['-c',args.at(-1)])
  }
  if (args[0] === 'context') {
    record({ args, inputBytes:readFileSync(0).length })
    return console.log(endpoint)
  }
  assert.equal(process.env.DOCKER_HOST,endpoint)
  assert.ok(!process.env.DOCKER_CONTEXT)
  assert.deepEqual(args.splice(0,2),['--host',endpoint])
  if (args[0]==='ps') {
    record({args,inputBytes:readFileSync(0).length})
    assert.deepEqual(args,['ps','--no-trunc','--format','{{.ID}}\t{{.Names}}'])
    return process.stdout.write(config.containers ?? id+'\tdev\n')
  }
  if (args[0] === 'container') {
    assert.deepEqual(args.slice(0,3),['container','inspect','--format'])
    record({ args, inputBytes:readFileSync(0).length })
    if (config.runner) {
      assert.match(args[3],/State.StartedAt/)
      const started=existsSync(join(dir,'restarted'))?'new':'original'
      return console.log(id+' '+running+' '+started+' false "" '+JSON.stringify(config.mounts || []))
    }
    return console.log(id+' '+running)
  }
  record({ args })
  assert.deepEqual(args.splice(0,2),['exec','-i'])
  while (args[0] === '--env') {
    const [key, value] = args.splice(0,2)[1].split('=')
    assert.ok(['SUPER_POKEMON_WORKER','DSH_PERMISSION_MODE'].includes(key))
    env[key] = value
  }
  assert.equal(env.SUPER_POKEMON_WORKER,'1')
  assert.equal(args.shift(),id)
  assert.equal(args.shift(),'sh')
  if (config.runner) {
    assert.equal(args[0],'-c')
    if (args.at(-1)==='--version') return console.log(process.versions.node)
    if (args[1].includes('command -v setsid')) return console.log('1001\n1:2\n3:4:5:6\n/bin/mock')
    assert.match(args[1],/setsid "\$@"/)
    // Simulate a Docker restart between the version check and exec. The
    // next group belongs to the same container ID but to a different boot.
    writeFileSync(join(dir,'restarted'),'')
    const gate=args[3]
    process.stderr.write('\n'+gate+':ready:123:456\n')
    const received=readFileSync(0).length
    record({received})
    if (received) {
      process.stdout.write('unexpected')
      process.stderr.write('\n'+gate+':exit:0\n')
    }
    return
  }
  if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,delay)
  if (drop) {
    const gate = args[3]
    process.stderr.write('\n'+gate+':ready\n')
    const input = readFileSync(0,'utf8')
    assert.ok(input.startsWith(gate+'\n'))
    record({ received:input.length })
    if (config.stdout) process.stdout.write(config.stdout)
    if (config.linger) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,config.linger)
      record({ stopped:true })
    }
    if (config.fakeSuccess) {
      if (!config.stdout) process.stdout.write('pretend:exit:0\n')
      process.exitCode = 0
    } else process.exitCode = 125
    return
  }
  return execute('/bin/sh',args)
}

if (process.argv[1] === script) run(process.argv[2],process.argv[3],process.argv.slice(4))
