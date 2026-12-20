// No real login or provider. Exercise the installed CLI parser with an empty HOME and no network.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import assert from 'node:assert/strict'
import { plannerSpec } from '../src/plans.mjs'
import { launchSpec } from '../src/execution.mjs'
import { defaults, which } from '../src/common.mjs'

assert.equal(process.platform,'darwin')
const bin = process.argv[2]?resolve(process.argv[2]):(which('qoder')||which('qodercli'))
assert.ok(bin,'请先安装 Qoder CLI 或传入可执行文件路径')
const root=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-qoder-')))
try {
  for (const mode of ['plan','work','planner']) {
    const spec=mode==='planner'?plannerSpec(defaults(),{planner:'qoder',goal:'test',catalog:[{id:'app',agent:'codex'}]},root):
      launchSpec(defaults(),{kind:'local',mode,root},'qoder','忽略此测试请求。')
    const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,USER:'test',SHELL:'/bin/sh',XDG_CONFIG_HOME:root,NO_COLOR:'1'}
    const result=spawnSync('/usr/bin/sandbox-exec',['-p','(version 1) (allow default) (deny network-outbound)',bin,...spec.args],
      {env,input:spec.input,encoding:'utf8',cwd:root,timeout:10000})
    assert.match(result.stderr+result.stdout,/log\s*in|authentication|sign in|登录/i)
    console.log('✓ Qoder '+mode+' 参数解析通过，在登录处停止')
  }
} finally { rmSync(root,{recursive:true,force:true}) }
