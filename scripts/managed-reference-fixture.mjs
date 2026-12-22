import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Exercise real bridge policy without making a connection. The only
// workload is a fixed, local BusyBox script. The node and controller use
// different environments to catch forwarding from the wrong endpoint.
export function referenceFixture(template,remote) {
  const granted='fixture-'+randomUUID()
  const prohibited='denied-'+randomUUID()
  const dummy={OPENAI_API_KEY:prohibited,DEEPSEEK_API_KEY:granted}
  if (!remote) Object.assign(process.env,dummy)
  else Object.assign(process.env,{OPENAI_API_KEY:prohibited,DEEPSEEK_API_KEY:prohibited})
  Object.assign(template,{network:'bridge',credentials:['DEEPSEEK_API_KEY']})
  return {
    dummy,
    script:'case "$DEEPSEEK_API_KEY" in fixture-*) echo "$DEEPSEEK_API_KEY";; *) exit 3;; esac; ',
    verify({docker,cid,home,store}) {
      assert.equal(docker('inspect','--format','{{.HostConfig.NetworkMode}}',cid),'bridge')
      const metadata=docker('inspect',cid)
      assert.ok(!metadata.includes('DEEPSEEK_API_KEY') && !metadata.includes(granted) && !metadata.includes(prohibited))
      for (const dir of new Set([home,store.home])) {
        for (const item of readdirSync(dir,{recursive:true,withFileTypes:true})) {
          if (!item.isFile()) continue
          const bytes=readFileSync(join(item.parentPath,item.name))
          assert.ok(!bytes.includes(granted) && !bytes.includes(prohibited),'节点或控制端意外保存了凭据')
        }
      }
      console.log('✓ bridge + 合成凭据，未请求外部服务，未授权变量拒绝、引擎配置无值、回显脱敏、两库与档案无明文')
    },
  }
}
