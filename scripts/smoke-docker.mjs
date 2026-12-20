// Opt-in integration test. Uses an existing image, no downloads, mounts or network.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { defaults } from '../src/common.mjs'
import { launchSpec, runProcess } from '../src/execution.mjs'

const name = 'super-pokemon-test-' + randomUUID()
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 12000 }).trim()
const endpoint = process.env.DOCKER_HOST || docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
assert.ok(endpoint.startsWith('unix://'), '仅在本机 Docker 运行')
const container = docker('run', '--pull=never', '--detach', '--rm', '--read-only', '--network=none', '--cap-drop=ALL',
  '--security-opt=no-new-privileges', '--user=65534:65534', '--name', name, 'alpine:latest', 'sleep', '30')
try {
  const config = defaults()
  config.agents = { test: { bin: '/bin/sh', args: ['-c', 'pwd; echo "$SUPER_POKEMON_WORKER"; cat'] } }
  const target = { kind: 'docker', target: name, root: '/tmp', mode: 'plan' }
  const input = '测试一条消息\n$(echo 123) * -- " \'' + '\n' + '结束。'
  const spec = launchSpec(config, target, 'test', input)
  const result = await runProcess(spec, { signal: new AbortController().signal, agent: 'test', timeoutMs: 8000 })
  assert.equal(result, '/tmp\n1\n' + input)
  console.log('✓ Docker 真实容器的工作目录、环境标记、中文、多行、特殊字符和 stdin 均正确。')
} finally {
  docker('stop', '--time=1', container)
}
