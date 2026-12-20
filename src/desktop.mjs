import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { root, line, redact, which } from './common.mjs'
import { getSkin } from './settings.mjs'
import { perform, snapshot } from './app.mjs'
import { buildNative } from '../scripts/build-native.mjs'

export function nativePath(store) {
  const bundled = join(root, '../MacOS/Sprout')
  if (root.endsWith('.app/Contents/Resources/') && existsSync(bundled)) return bundled
  const helper = which(join(root,'native','Sprout-'+process.platform+'-'+process.arch))
  if (helper) return helper
  if (existsSync(join(root, 'scripts/smoke-ui.mjs'))) return buildNative(join(root, '.build'))
  return buildNative(join(store.home, 'bin'))
}

export function attachDesktop(store, { binary, show, testDir, onQuit, onAction, onExit }) {
  const args = ['--bridge', join(root, 'web')]
  if (show) args.push('--show')
  if (testDir) args.push('--test', testDir)
  const child = spawn(binary || nativePath(store), args, { stdio: ['pipe', 'pipe', 'inherit'], cwd: store.home })
  let stopped = false, activeSkin, ready = false
  function send(message) {
    if (!stopped && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + '\n')
  }
  function update() {
    if (!ready || stopped) return
    const state = snapshot(store)
    if (state.skin !== activeSkin) {
      activeSkin = state.skin
      let images = null
      try { images = getSkin(store, state.skin) }
      catch { store.set('skin', '青柚') }
      send({ type: 'skin', name: activeSkin, images })
    }
    send({ type: 'state', state })
  }
  const requests = createInterface({ input: child.stdout, crlfDelay: Infinity })
  requests.on('line', input => {
    let id
    try {
      const req = JSON.parse(input)
      id = req.id
      if (req.action === 'ready') {
        ready = true
        activeSkin = null
        store.service('desktop','已就绪')
        update()
        return
      }
      if (req.action === 'quit') return onQuit()
      const value = perform(store, req.action, req.data)
      if (id) send({ type: 'reply', id, value: value ?? null })
      if (!['monitor', 'job', 'event', 'plan', 'atlas', 'context', 'recall', 'suggest', 'inspect'].includes(req.action)) onAction(req.action)
    } catch (err) {
      send({ type: 'reply', id, error: line(redact(err.message), 300) })
    }
  })
  child.stdin.on('error', () => {})
  child.once('error', e => console.error('桌宠进程启动失败', e.code))
  child.once('close', (code, signal) => {
    requests.close()
    if (!stopped) onExit(code, signal)
  })
  return {
    update,
    close() { stopped = true; child.stdin.end(); child.kill('SIGTERM') },
  }
}
