import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { configAt, now, line, redact } from './common.mjs'
import { syncVault } from './memory.mjs'
import { Workers } from './execution.mjs'
import { recover } from './jobs.mjs'
import { Planner } from './plans.mjs'
import { semanticRouter } from './semantic.mjs'
import { bubbleGenerator } from './bubbles.mjs'
import { listenFeishu } from './events.mjs'
import { demoRunner } from './demo.mjs'
import { attachDesktop, nativePath } from './desktop.mjs'

// Keep a transaction open on a separate, data-free database. The OS releases
// this lock even after SIGKILL. A laptop sleeping for hours cannot lose its lease.
export function acquire(store) {
  const lock = new DatabaseSync(join(store.home, 'daemon.lock'))
  try { lock.exec('BEGIN EXCLUSIVE') }
  catch (error) {
    lock.close()
    if (error.errcode === 5) return null
    throw error
  }
  return () => lock.close()
}
export function startDaemon(store, options = {}) {
  const release = acquire(store)
  if (!release) {
    if (options.show) store.set('openRequested', now())
    return null
  }
  const owner = randomUUID()
  const workers = new Workers(store, options.runner || (store.demo ? demoRunner : undefined))
  const planner = new Planner(store,options.planRunner)
  let closing = false, desktop, retries = 0, restart, lastVersion = '', lastBeat = 0, lastConfig = 0, lastSync = 0
  let lastFrame = 0, lastOpen = store.get('openRequested',0), quietUntil = store.get('quiet',0)
  let feishu, stopFeed, blocked = false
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
      if (nextConfig.parallel !== store.config.parallel) lastVersion = ''
      if (JSON.stringify(nextConfig.semanticRouting) !== JSON.stringify(store.config.semanticRouting) ||
          Object.hasOwn(nextConfig.agents,nextConfig.semanticRouting.agent) !== Object.hasOwn(store.config.agents,store.config.semanticRouting.agent)) {
        semanticRouter(store).invalidate()
        lastVersion = ''
      }
      store.config = nextConfig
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
      if (now() - lastConfig >= 3000 || store.one("SELECT 1 FROM jobs WHERE status='queued' LIMIT 1")) config()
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
      workers.tick(blocked)
      if (!blocked && (force || !lastSync || now()-lastSync>60000 ||
          (now() - lastSync > 2000 && store.one('SELECT space FROM dirty LIMIT 1')))) {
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
  recover(store)
  config()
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
      await Promise.all([workers.close(),planner.close(),semanticRouter(store).close(),bubbleGenerator(store).close()])
      try { syncVault(store) } catch (err) { warn('vault', err) }
      if (desktop) store.service('desktop','已停止')
      store.service('daemon', '已停止')
    } finally {
      release()
      complete(code)
    }
    return done
  }
  if (!options.headless && !desktop) mount()
  return { close, done, workers, planner, tick }
}
