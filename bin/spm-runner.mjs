#!/usr/bin/env node
import { homedir } from 'node:os'
import { check } from '../src/common.mjs'
import { bridge, serveRunner } from '../src/runner-service.mjs'
import { initRunner, upgradeRunner, phaseOf, RunnerStore } from '../src/runner-store.mjs'
import { sessionClientVersion } from '../src/session-spec.mjs'
import { uuid } from '../src/targets.mjs'

const home = process.env.SUPER_POKEMON_RUNNER_HOME || homedir()+'/.super-pokemon-runner'
const usage = [
  'spm-runner --version             查看软件版本',
  'spm-runner init NODE             创建受限节点，默认不允许任何目标',
  'spm-runner upgrade               停服且全部执行已结束后，升级原节点的双数据库',
  'spm-runner serve                 在私有 Unix 套接字上值守',
  'spm-runner bridge                供 SSH 强制命令调用，只转接私有服务',
  'spm-runner status [ID]           查看节点占用，或按执行 UUID 查看进程及停止依据',
  'spm-runner verify ID --stopped   节点管理员核实未知执行的进程已停止',
  'spm-runner environments | orphans    节点本机登记与孤立资源检查',
  'spm-runner env show|inspect|recover|collect ID    核实原环境或收集成果',
  'spm-runner env cleanup ID copy|container|profile --controller-idle OWNER --dry-run | --confirm STAMP',
  '独立目录由 SUPER_POKEMON_RUNNER_HOME 指定，默认 ~/.super-pokemon-runner',
].join('\n')
const [action,...args] = process.argv.slice(2)
async function main() {
  process.umask(0o077)
  check(process.platform!=='win32' && process.env.SUPER_POKEMON_WORKER!=='1','请在节点的独立 POSIX 账号运行')
  if (['--version','version'].includes(action) && !args.length) return console.log(sessionClientVersion)
  if (!action || action==='--help') return console.log(usage)
  if (action==='init' && args.length===1) return initRunner(home,args[0])
  if (['environments','env','orphans'].includes(action)) {
    const {adminEnvironments}=await import('../src/runner-environment-admin.mjs')
    return adminEnvironments(home,action,args)
  }
  if (action==='upgrade' && !args.length) return upgradeRunner(home)
  if (action==='bridge' && !args.length) return bridge(home)
  if (action==='serve' && !args.length) {
    const service = await serveRunner(home)
    console.log(JSON.stringify(service))
    const stop = () => void service.close()
    process.once('SIGTERM',stop)
    process.once('SIGINT',stop)
    return
  }
  if ((action==='status' && (!args.length || (args.length===1 && uuid(args[0])))) ||
    (action==='verify' && args.length===2 && uuid(args[0]) && args[1]==='--stopped')) {
    const db = new RunnerStore(home)
    try {
      if (action==='verify') db.verify(args[0])
      const {node,instance,limit} = db.policy
      return db.tx(()=>{
        const view = ({id,fingerprint})=>{
          const r = db.lookup(id,fingerprint)
          const {root,agent,containerId} = JSON.parse(r.request).target
          return {runId:id,root,agent,containerId,phase:phaseOf(r),registered:r.registered,heartbeat:r.heartbeat,
            started:r.started,supervisor:r.supervisor,pid:r.pid,cancel:r.cancel,high:r.high,ack:r.ack,
            finished:r.finished,expired:!!r.expired,proof:r.proof && JSON.parse(r.proof)}
        }
        const active = db.all('SELECT id,fingerprint FROM runs WHERE finished IS NULL ORDER BY registered')
        const result = {node,instance,limit,active:active.map(view)}
        if (args.length) result.execution = view(check(db.one('SELECT id,fingerprint FROM runs WHERE id=?',args[0]),
          '未找到此执行，不能据此判断是否已启动'))
        return result
      })
    } finally {db.close()}
  }
  throw new Error(usage)
}
main().then(result=>{ if (result) console.log(JSON.stringify(result,null,2)) }).catch(e=>{
  console.error(action==='bridge' ? 'Runner 私有服务不可用' : 'Runner · '+e.message)
  process.exitCode = 1
})
