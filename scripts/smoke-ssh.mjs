// Private client/server pair over stdio only. No listening port, real host, user SSH config or user keys.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { defaults, root as repo } from '../src/common.mjs'
import { launchSpec, runProcess, quote } from '../src/execution.mjs'

const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-ssh-')))
const peer=join(repo,'test/ssh/peer.mjs')
const target='super-pokemon-smoke.invalid'
const root=join(dir,"空 格与'标点")
const write=(file,text)=>writeFileSync(join(dir,file), text, {mode:0o600})
try {
  mkdirSync(root)
  for (const key of ['host','client']) execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',join(dir,key)])
  write('known',target+' '+readFileSync(join(dir,'host.pub'),'utf8'))
  write('config',[
    'Host '+target, '  Hostname '+target, '  IdentityAgent none','  IdentitiesOnly yes', '  IdentityFile '+dir+'/client',
    '  GlobalKnownHostsFile /dev/null', '  UserKnownHostsFile '+dir+'/known', '  LogLevel ERROR',
    '  User super-pokemon-test',
    '  ProxyCommand '+[process.execPath,peer,dir].map(quote).join(' '),
  ].join('\n')+'\n')
  const config=defaults()
  config.agents.probe={bin:'/bin/sh',args:['-c','pwd; echo "$SUPER_POKEMON_WORKER"; cat']}
  const prompt='测试 “多行” \n$HOME `pwd` $(printf X) \'" --flag \n你好。'
  const spec=launchSpec(config,{kind:'ssh', target,root,mode:'plan'},'probe',prompt)
  assert.ok(!spec.args.join('').includes(prompt))
  write('expected',spec.args.at(-1))
  spec.args.unshift('-F',join(dir,'config'))
  let diagnostics=''
  const out=await runProcess(spec,{signal:new AbortController().signal,agent:'probe',timeoutMs:12000,
    spawnChild(...args) {
      const proc=spawn(...args)
      proc.stderr.on('data',buf=>{diagnostics+=buf})
      return proc
    }}).catch(error=>{ console.error(diagnostics.slice(-2000));throw error })
  assert.equal(out,root+'\n1\n'+prompt)
  console.log('✓ 真实 OpenSSH 客户端与 ssh2 服务端在私有管道验证成功，未连接外部主机。')
} finally {
  rmSync(dir,{recursive:true,force:true})
}
