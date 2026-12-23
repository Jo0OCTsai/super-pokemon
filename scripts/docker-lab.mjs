import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unixEndpoint } from '../src/transport.mjs'

export function dockerLab() {
  const endpoint=unixEndpoint(!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST ||
    execFileSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).trimEnd())
  const docker=(...args)=>execFileSync('docker',['--host',endpoint,...args],
    {encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}).trim()
  const image='alpine:latest'
  const imageId=docker('image','inspect','--format','{{.Id}}',image)
  // Discover the version in the exact local fixture image without pulling,
  // mounts, login data, capabilities or network access.
  assert.match(imageId,/^sha256:[0-9a-f]{64}$/)
  assert.equal(docker('image','inspect','--format','{{json (index .Config "Volumes")}}',imageId),'null')
  const version=docker('run','--rm','--pull=never','--read-only','--network=none','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--cpus=0.5','--memory=128m','--pids-limit=48','--user=1000:1000',
    '--entrypoint','/bin/busybox',imageId,'--help').match(/BusyBox v([0-9.]+)/)?.[1]
  assert.ok(version)
  return {endpoint,docker,image,imageId,version}
}

export function removeLabContainers({ledger,home,docker,imageId}) {
  // Only the fixture's exact ID, pre-registered nonce, image and two
  // fixture-only bind sources may be used for emergency test teardown.
  for (const {id} of ledger.db.prepare('SELECT id FROM environments').all()) {
    const file=join(home,'artifacts',id,'container.id')
    if (!existsSync(file)) continue
    const cid=readFileSync(file,'utf8').trim()
    const receipt=ledger.one("SELECT id FROM environment_operations WHERE environment=? AND kind='docker_create'",id)
    if (!receipt || !/^[a-f0-9]{64}$/.test(cid)) continue
    let data
    try { data=docker('container','inspect','--format','{{.Id}} {{.Image}} {{index .Config.Labels "io.super-pokemon.owner"}}\n{{json .Mounts}}',cid) }
    catch {continue}
    const [header,raw]=data.split('\n')
    const mounts=JSON.parse(raw)
    assert.equal(header,[cid,imageId,receipt.id].join(' '))
    assert.ok(mounts.length===2 && mounts.every(m=>m.Source.startsWith(join(home+'-work',id)+'/')))
    docker('stop','--timeout','2',cid)
    docker('rm',cid)
  }
}
