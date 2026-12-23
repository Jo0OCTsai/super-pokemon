import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { root } from '../src/common.mjs'
import { initRunner } from '../src/runner-store.mjs'
import { serveRunner } from '../src/runner-service.mjs'
import { contract, fingerprint, requestFor } from '../src/runner-contract.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { quote } from '../src/transport.mjs'

export const binary = join(root,'bin','spm-runner.mjs')
export function setupNode({limit=2,script,dir,structured=false,name='lab'}={}) {
  const base = dir || realpathSync(mkdtempSync(join(tmpdir(),'spm-r-')))
  const home = join(base,'r')
  const project = join(base,'sample')
  mkdirSync(project)
  const {policy:path,node,instance} = initRunner(home,name)
  const countFile = join(base,'count')
  const helper = join(base,'helper.mjs')
  writeFileSync(helper,`
    import {appendFileSync,readFileSync} from 'node:fs'
    const prompt=readFileSync(0,'utf8')
    if (process.env.SUPER_POKEMON_WORKER!=='1'||process.env.SUPER_POKEMON_HOME||process.env.EXTRA_PRIVATE) process.exit(9)
    appendFileSync(${JSON.stringify(countFile)},process.pid+'\\n')
    ${script || "console.log('received')"}
  `)
  const version = structured ? '0.179.0' : process.versions.node
  const agents = {mock:{bin:process.execPath,args:[helper]}}
  const rule = {root:project,agent:'mock',version,mode:'plan',output:'auto'}
  const policy = {node,instance,limit,agents,targets:[rule]}
  const space = {id:'remote',root:project,ssh:'fixture.invalid',runner:node,runnerId:instance,
    mode:'plan',output:'auto',agentVersion:version,agent:'mock'}
  if (structured) {
    space.agent = rule.agent = 'codex'
    writeFileSync(join(base,'codex'),[
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "codex-cli '+version+'"; exit; fi',
      'if [ "$2" = "--help" ]; then echo "exec --json --skip-git-repo-check --ephemeral --sandbox --color"; exit; fi',
      'test "$*" = "exec --json --skip-git-repo-check --ephemeral --sandbox read-only --color never -" || exit 3',
      'exec '+quote(process.execPath)+' '+quote(helper),
    ].join('\n'),{mode:0o700})
  }
  const write = () => writeFileSync(path,JSON.stringify(policy))
  write()
  const env = {HOME:base,PATH:base+':/usr/bin:/bin',SUPER_POKEMON_RUNNER_HOME:home}
  writeFileSync(join(base,'spm-runner'),'#!/bin/sh\nexport SUPER_POKEMON_RUNNER_HOME='+quote(home)+
    '\nexec '+quote(process.execPath)+' '+quote(binary)+' "$@"\n',{mode:0o700})
  const spawnChild = (bin,args,options) => {
    assert.equal(args.at(-1),"exec 'spm-runner' 'bridge'")
    assert.equal(args.at(-2),space.ssh)
    assert.ok(args.includes('StrictHostKeyChecking=yes'))
    assert.ok(!options.env.OPENAI_API_KEY && !options.env.SUPER_POKEMON_HOME)
    return spawn(process.execPath,[binary,'bridge'],{...options,env})
  }
  const rpc = (place,msg,opts)=>runnerRpc(place,msg,{spawnChild,...opts})
  const start = (input='hello',runId=randomUUID(),target=contract({agents},space,space.agent),timeout=10) => {
    const request = requestFor({runId,plan:'authorized'},target,input,timeout)
    return {op:'start',...request,fingerprint:fingerprint(policy,request)}
  }
  return {base,home,space,rule,env,policy,write,agents,start,rpc,spawnChild,
    launched:()=>existsSync(countFile)?readFileSync(countFile,'utf8').trim().split('\n').map(Number):[],
    close:()=>{if (!dir) rmSync(base,{recursive:true,force:true})}}
}

export async function nodeFixture(t,options) {
  const fixture = setupNode(options)
  if (options?.structured) {
    const prior=process.env.PATH
    process.env.PATH=fixture.env.PATH
    t.after(()=>{ process.env.PATH=prior })
  }
  t.after(async()=>{ await fixture.service?.close(); fixture.close() })
  fixture.service = await serveRunner(fixture.home)
  return fixture
}

export async function startListener(f,env={},prefix=[]) {
  const [bin,...args] = [...prefix,process.execPath,binary,'serve']
  const child = spawn(bin,args,{cwd:f.base,env:{...f.env,...env},stdio:['ignore','pipe','pipe']})
  let error=''
  child.stderr.on('data',s=>{error+=s})
  const exit=new Promise(resolve=>child.once('exit',resolve))
  try {
    const ready = await Promise.race([
      new Promise(resolve=>child.stdout.once('data',s=>resolve(s.toString()))),
      exit.then(()=>{throw new Error('Runner exited before ready '+error)}),
    ])
    const hello=JSON.parse(ready)
    assert.equal(hello.instance,f.space.runnerId)
    return {child,hello,exit,async close(signal='SIGTERM') {
      if (child.exitCode==null && !child.signalCode) child.kill(signal)
      await exit
    }}
  } catch (e) { child.kill('SIGKILL'); throw e }
}

// Never consult a user SSH config in CLI or UI tests. Only this one private
// bridge command is allowed, and commands are compared without evaluation.
export function installBridge(f) {
  const path=join(f.base,'ssh')
  writeFileSync(path,[
    '#!/bin/sh',
    'prior= last=',
    'for arg in "$@"; do prior=$last; last=$arg; done',
    'test "$prior" = fixture.invalid || exit 33',
    'test "$last" = '+quote("exec 'spm-runner' 'bridge'")+' || exit 34',
    'exec '+quote(join(f.base,'spm-runner'))+' bridge',
  ].join('\n'),{mode:0o700})
  return path
}
