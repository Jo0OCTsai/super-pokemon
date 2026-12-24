import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { root, line, redact, which, check } from './common.mjs'
import { getSkin } from './settings.mjs'
import { perform, snapshot } from './app.mjs'
import { backgroundRead, progressReader } from './progress-reader.mjs'
import { semanticRouter } from './semantic.mjs'
import { bubbleGenerator } from './bubbles.mjs'
import { buildNative } from '../scripts/build-native.mjs'
import { startPractice } from './practice.mjs'
import { prepareOnboarding } from './onboarding.mjs'
import { stopDiscovery } from './discovery.mjs'
import { toolsFor } from './tools.mjs'
import { bundledRuntime, searchPath } from './runtime.mjs'

export function nativePath(store) {
  const bundled = join(root, '../MacOS/SuperPokemon')
  if (root.endsWith('.app/Contents/Resources/')) {
    check(existsSync(bundled),'应用的桌面组件缺失，请重新解压完整的应用。')
    return bundled
  }
  const helper = which(join(root,'native','SuperPokemon-'+process.platform+'-'+process.arch))
  if (helper) return helper
  if (existsSync(join(root, 'scripts/smoke-ui.mjs'))) return buildNative()
  return buildNative(join(store.home, 'bin'))
}

export function attachDesktop(store, { binary, show, testDir, onQuit, onAction, onExit }) {
  prepareOnboarding(store)
  const args = ['--bridge', join(root, 'web')]
  if (show) args.push('--show')
  if (testDir) args.push('--test', testDir)
  const child = spawn(binary || nativePath(store), args, { stdio: ['pipe', 'pipe', 'inherit'], cwd: store.home })
  const progress=progressReader(store)
  let stopped = false, activeSkin, ready = false, practice
  function send(message) {
    if (!stopped && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + '\n')
  }
  function toolTip(phase) {
    if (!stopped && !practice && store.get('toolTips',true)) send({type:'toolTip',phase})
  }
  function watchTool(op) {
    op.done.then(()=>{
      if (stopped) return
      update()
      const last=store.get('tools.last')
      if (last?.id!==op.id) return
      if (last.state!=='done') return toolTip('')
      if (['install','update','repair','rollback'].includes(op.action)) toolTip('installed')
      if (['login','key'].includes(op.action)) toolTip('confirm')
      if (op.action==='verify') toolTip(store.get('tools.'+op.instance)?.state==='verified'?'verified':'response')
    }).catch(()=>{})
  }
  function endPractice() {
    if (!practice) return
    practice.close()
    practice = null
    send({type:'practice',phase:null})
  }
  function exercise(data) {
    if (data.action==='exit') return endPractice()
    let view
    if (data.action==='start') {
      check(!practice,'请先退出当前练习。')
      void stopDiscovery(store)
      practice = startPractice()
      view = practice.view
    } else {
      check(practice,'练习已结束，请重新开始。')
      view = practice.next(data)
    }
    const tips=store.get('practiceTips',true) && !(view.phase==='findings' && view.source)
    send({type:'practice',phase:view.phase,tips})
    return view
  }
  function update() {
    if (!ready || stopped) return
    const state = snapshot(store)
    if (state.skin !== activeSkin) {
      activeSkin = state.skin
      let images = null
      try { images = getSkin(store, state.skin) }
      catch { store.set('skin', '皮卡丘') }
      send({ type: 'skin', name: activeSkin, images })
    }
    send({ type: 'state', state })
  }
  const requests = createInterface({ input: child.stdout, crlfDelay: Infinity })
  requests.on('line', async input => {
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
      if (req.action === 'practice') {
        const value = exercise(req.data)
        if (id) send({type:'reply',id,value:value ?? null})
        return
      }
      check(!practice || ['practiceTips','quiet','hidden','position'].includes(req.action),
        '请先退出离线练习，再操作真实项目。')
      // Recheck known installation directories created since Finder launch.
      // This only updates the private daemon, never shell startup files.
      if (['localTools','toolStatus','discoveryOpen','discoveryRefresh'].includes(req.action) && bundledRuntime) process.env.PATH=searchPath()
      const pending=backgroundRead(req.action)?progress.read(req.action,req.data):perform(store,req.action,req.data,url=>{
        send({type:'officialLogin',url})
        toolTip('waiting')
      })
      if (req.action==='toolStart') watchTool(toolsFor(store).op)
      const value = await pending
      if (stopped) return
      if (req.action==='progressDemo') update()
      if (id) send({ type: 'reply', id, value: value ?? null })
      if (req.action === 'localTools') return update()
      // Local progress reads and display preferences must not advance the scheduler.
      if (req.action.startsWith('progress')) {
        if (['progressChoice','progressTips','progressInterval'].includes(req.action) || req.action==='progressConfirm' && req.data?.decision) update()
        return
      }
      if ((req.action.startsWith('discovery') && req.action!=='discoveryCommit') ||
        ['inspectProject','projectPreview','projectRecommend','taskIdeas','jobEvidence','jobMaterials','getNote','toolStatus','toolStart','toolCancel'].includes(req.action)) return
      if (!['missions','mission','missionReport','missionDecisions','missionAttempt','missionTemplate','missionTemplates','handoffs','handoff','environmentDetail','environmentPreview','environmentTemplates','environmentCapabilities','environmentOrphans',
        'environments','artifacts','artifactSummary','artifactShow','artifactDiff','sessions','sessionOptions','session','approvals','approval','monitor', 'job', 'executionEvents', 'event', 'plan', 'atlas', 'context', 'recall', 'suggest', 'semanticSuggest', 'cancelSemantic',
        'previewBubbles', 'generateBubbles', 'cancelBubbles', 'inspect'].includes(req.action)) onAction(req.action)
    } catch (err) {
      send({ type: 'reply', id, error: line(redact(err.message), 300) })
    }
  })
  child.stdin.on('error', () => {})
  child.once('error', e => console.error('桌宠进程启动失败', e.code))
  child.once('close', (code, signal) => {
    void progress.close()
    requests.close()
    void stopDiscovery(store)
    endPractice()
    if (!stopped) {
      stopped = true
      semanticRouter(store).invalidate()
      void bubbleGenerator(store).close()
      onExit(code, signal)
    }
  })
  return {
    update,
    close() { stopped = true; endPractice(); void stopDiscovery(store); child.stdin.end(); child.kill('SIGTERM') },
  }
}
