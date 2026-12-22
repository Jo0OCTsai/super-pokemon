// Private client/server pair over stdio only. No listening port, real host, user SSH config or user keys.
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { defaults } from '../src/common.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { installTransport, containerId } from '../test/transport-fixture.mjs'
import { launchSpec, runProcess } from '../src/execution.mjs'

const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-ssh-')))
const root=join(dir,"空 格与'标点")
try {
  mkdirSync(root)
  const { target,spawnChild,forgetHost }=privateSSH(dir)
  const config=defaults()
  config.agents.probe={bin:'/bin/sh',args:['-c','pwd; echo "$SUPER_POKEMON_WORKER"; cat']}
  const prompt='测试 “多行” \n$HOME `pwd` $(printf X) \'" --flag \n你好。'
  const fake=installTransport(dir,{dockerOnly:true})
  const sent=[]
  const options={signal:new AbortController().signal,agent:'probe',timeoutMs:12000,
    beforeSend:id=>sent.push(id),spawnChild(bin,args,opts) {
      assert.ok(!args.join('').includes(prompt))
      return spawnChild(bin,args,opts)
    }}
  const run=(args={})=>runProcess(launchSpec(config,{ssh:target,root,mode:'plan',...args},'probe',prompt),options)
  assert.equal(await run(),root+'\n1\n'+prompt)
  const container={container:'work',containerId}
  assert.equal(await run(container),root+'\n1\n'+prompt)
  // This executable exists only on the private peer's PATH.
  const sample=readFileSync(new URL('../test/fixtures/codex.jsonl',import.meta.url),'utf8')
  writeFileSync(join(dir,'codex'),'#!/bin/sh\n'+
    'test "$1" = exec && test "$2" = --json && grep -q 你好 || exit 9\ncat <<\'EOF\'\n'+sample+'EOF\n',{mode:0o700})
  for (const extra of [{},container]) {
    const rows=[]
    const spec=launchSpec(config,{ssh:target,root,mode:'plan',...extra},'codex',prompt)
    const answer=await runProcess(spec,{...options,agent:'codex',onEvent:e=>rows.push(e)})
    assert.equal(answer,'已检查 🍃 中文 "引号" & <标记>\n第二行')
    assert.equal(rows.at(-1).type,'agent_completed')
    assert.equal(rows.filter(e=>e.type==='tool_completed').length,2)
    assert.doesNotMatch(JSON.stringify(rows),/private-/)
  }
  assert.ok(fake.commands().every(c=>!c.inputBytes && !c.args.includes(prompt)))
  await assert.rejects(run({...container,root:join(root,'missing')}),/目录/)
  fake.configure({id:'b'.repeat(64)})
  await assert.rejects(run(container),/身份/)
  fake.configure({endpoint:'tcp://forbidden.invalid:2375'})
  await assert.rejects(run(container),/只允许本地 Docker/)
  forgetHost()
  await assert.rejects(run(),/权限|拒绝/)
  assert.deepEqual(sent,[undefined,containerId,undefined,containerId])
  console.log('✓ 私有管道 OpenSSH 到宿主和模拟 Docker。已验证脱敏 JSONL 夹具、特殊路径、多行 stdin，拒绝主机密钥缺失、异常目录、容器替换和远程引擎。')
} finally {
  rmSync(dir,{recursive:true,force:true})
}
