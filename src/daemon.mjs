import { acquire } from './store.mjs'
import { randomUUID } from 'node:crypto'
import { configAt, now, line, redact } from './common.mjs'
import { syncVault } from './memory.mjs'
import { WorkflowEngine } from './workflow-engine.mjs'
import { Workers } from './execution.mjs'
import { recover } from './jobs.mjs'
import { pruneActivities } from './activity.mjs'
import { Planner } from './plans.mjs'
import { semanticRouter } from './semantic.mjs'
import { bubbleGenerator } from './bubbles.mjs'
import { listenFeishu } from './events.mjs'
import { demoRunner } from './demo.mjs'
import { attachDesktop, nativePath } from './desktop.mjs'
import { stopDiscovery } from './discovery.mjs'
import { toolsFor, recoverTools } from './tools.mjs'

export { acquire }

export function startDaemon(store, options = {}) {
  const release = acquire(store)
  if (!release) {
    if (options.show) store.set('openRequested', now())
    return null
  }
  try { return startLocked(store, options, release) }
  catch (error) {
    release()
    throw error
  }
}

function startLocked(store, options, release) {
  const owner = randomUUID()
  const workers = new Workers(store, options.runner || (store.demo ? demoRunner : undefined), options.runnerRpc)
  const workflows = new WorkflowEngine(store)
  const planner = new Planner(store,options.planRunner)
  let closing = false, desktop, retries = 0, restart, lastVersion = '', lastBeat = 0, lastConfig = 0, lastSync = 0
  let lastFrame = 0, lastPrune = 0, lastOpen = store.get('openRequested',0), quietUntil = store.get('quiet',0)
  let feishu, stopFeed, blocked = false, lastConfigValue = store.config
  let complete
  const done = new Promise(resolve => { complete = resolve })
  function warn(service, error) {
    const message = line(redact(error.message ?? error), 180)
    const prev = store.services()[service]
    if (prev?.state !== message) {
      console.error('[' + service + ']', message)
      store.service(service, message)
      store.emit({ key: service + ':' + now(), title: '请检查 ' + service, body: message, kind: 'error' })
    }
  }
  function config() {
    lastConfig = now()
    if(store.get('directoryHint')?.until<=lastConfig) store.set('directoryHint',null)
    if (store.demo) return
    try {
      const nextConfig = configAt(store.home)
      // Another action can refresh store.config between ticks. Compare with
      // the configuration the daemon last applied to its own clients.
      if (JSON.stringify(nextConfig) !== JSON.stringify(lastConfigValue)) lastVersion = ''
      if (JSON.stringify(nextConfig.semanticRouting) !== JSON.stringify(lastConfigValue.semanticRouting) ||
          Object.hasOwn(nextConfig.agents,nextConfig.semanticRouting.agent) !== Object.hasOwn(lastConfigValue.agents,lastConfigValue.semanticRouting.agent)) {
        semanticRouter(store).invalidate()
      }
      lastConfigValue = store.config = nextConfig
      if (blocked) store.service('config', '已恢复')
      blocked = false
      const next = JSON.stringify(store.config.feishu)
      if (feishu !== next) {
        stopFeed?.()
        stopFeed = listenFeishu(store)
        feishu = next
      }
    } catch (e) {
      blocked = true
      semanticRouter(store).invalidate()
      stopFeed?.()
      feishu = null
      warn('config', e)
    }
  }
  function tick(force = false) {
    if (closing) return
    try {
      if (store.get('stopRequested') === owner) return void close()
      const syncDue = force || !lastSync || now()-lastSync>60000 ||
        (now() - lastSync > 2000 && store.one('SELECT space FROM dirty LIMIT 1'))
      if ((!blocked && syncDue) || now() - lastConfig >= 3000 ||
          store.one("SELECT 1 FROM jobs WHERE status='queued' UNION ALL SELECT 1 FROM plans WHERE status='queued' LIMIT 1")) config()
      const live = blocked ? '配置异常，暂停分发' : '值守中'
      const daemon = store.services().daemon
      if (now() - lastBeat >= 5000 || daemon?.state !== live) {
        lastBeat = now()
        const unchanged = daemon?.state === live && lastVersion === store.version()
        store.service('daemon', live, owner)
        const after = store.version()
        if (unchanged && lastVersion.split(':')[0] === after.split(':')[0]) lastVersion = after
      }
      const open = store.get('openRequested',0)
      if (open > lastOpen && !desktop && process.platform === 'darwin') {
        clearTimeout(restart)
        retries = 0
        mount()
      }
      lastOpen = open
      planner.tick(blocked)
      workflows.tick(blocked)
      workers.tick(blocked)
      if (now()-lastPrune > 60000) {
        lastPrune = now()
        pruneActivities(store,lastPrune)
      }
      if (!blocked && syncDue) {
        lastSync = now()
        try {
          syncVault(store)
          if (store.services().vault?.state !== '已同步') store.service('vault', '已同步')
        } catch (err) { warn('vault', err) }
      }
      const version = store.version()
      if (version !== lastVersion || force || (quietUntil && now() >= quietUntil) || now()-lastFrame > 60000) {
        lastVersion = version
        quietUntil = store.get('quiet',0) > now() ? store.get('quiet') : 0
        lastFrame = now()
        desktop?.update()
      }
    } catch (err) { console.error('[值守]', line(redact(err.message))) }
  }
  function mount() {
    if (closing) return
    try {
      const binary = options.binary || nativePath(store)
      desktop = attachDesktop(store, {
        binary, show: options.show, testDir: options.testDir,
        onQuit: () => close(),
        onAction(action) {
          if (action === 'feishu') config()
          if (action === 'semanticRouting') lastVersion = ''
          tick(action === 'sync')
        },
        onExit(code, signal) {
          desktop = null
          if (closing) return
          if (options.testDir || code === 0) return void close(code ?? 1)
          warn('desktop', new Error('桌宠已退出（' + (signal || code) + '），后台仍在运行'))
          if (++retries <= 3) restart = setTimeout(mount, 2500 * retries)
        },
      })
      store.service('desktop', '正在启动')
    } catch (err) {
      warn('desktop', err)
      if (options.testDir) setImmediate(() => close(1))
    }
  }
  recoverTools(store)
  recover(store)
  tick(true)
  const interval = setInterval(tick, options.pollMs || 750)
  const stop = () => void close()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  async function close(code = 0) {
    if (closing) return done
    closing = true
    clearTimeout(restart)
    clearInterval(interval)
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
    desktop?.close()
    stopFeed?.()
    try {
      await Promise.all([workflows.close(),workers.close(),planner.close(),semanticRouter(store).close(),bubbleGenerator(store).close(),toolsFor(store).close(),stopDiscovery(store)])
      // The last task can finish after the user changed or revoked the
      // configured vault. Never write those changes to a stale location.
      if (!store.demo) {
        try { store.config = configAt(store.home); blocked = false }
        catch (err) { blocked = true; warn('config',err) }
      }
      if (!blocked) {
        try { syncVault(store) } catch (err) { warn('vault', err) }
      }
      if (desktop) store.service('desktop','已停止')
      store.service('daemon', '已停止')
    } catch (error) {
      code = 1
      console.error('[值守] 关闭时未能保存状态', line(redact(error.message)))
    } finally {
      release()
      complete(code)
    }
    return done
  }
  if (!options.headless && !desktop) mount()
  return { close, done, workers, planner, tick }
}
