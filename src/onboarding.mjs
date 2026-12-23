import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { check, folder, foldedPath, registeredRoot } from './common.mjs'
import { inspectLocal, saveSpace, separateSpace } from './spaces.mjs'
import { destination } from './targets.mjs'
import { toolInstances } from './tool-registry.mjs'

// Existing installations have a desktop service record even if the user
// never added a project. Run this before replacing that record at startup.
export function prepareOnboarding(store) {
  if (!store.demo && !store.get('onboarding') && !store.services().desktop)
    store.set('onboarding','new')
}

// Finding a file never starts it, reads its history or grants permission.
export function toolChoices(agents,store) {
  if (store) return toolInstances(store,agents)
  return Object.entries(agents).map(([id,info])=>({
    id, custom:info.custom, path:info.path, detected:!!info.path,
    version:null, account:'unverified', execution:'unverified',
  })).sort((a,b)=>Number(b.detected)-Number(a.detected))
}

export function onboarding(store, agents, hasWork, hint) {
  const status = store.get('onboarding') || (store.services().desktop?'existing':'new')
  const tools = toolChoices(agents,store)
  return { show:!store.demo && status==='new' && !hasWork,
    recommended:hint?'project':tools.some(t=>t.detected)?'tools':'learn', tools }
}

function projectId(store, label) {
  const base = label.toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^[^a-z]+/,'').slice(0,32).replace(/-+$/,'') || 'project'
  let id = base
  for (let n=2; id==='personal' || store.space(id); n++) id = base+'-'+n
  return id
}

// One explicit folder today. Future M2B candidates must pass through the
// same inspection and confirmation boundary, independent of their source.
export function inspectProject(store, path) {
  check(!store.demo,'请先退出演示，再添加自己的项目。')
  let root
  try { root = realpathSync.native(folder(path)) }
  catch { throw new Error('无法打开这个文件夹，请检查位置和访问权限。') }
  separateSpace(store,destination({root}))
  const existing = store.spaces().find(s=>s.kind==='local' && foldedPath(s.root)===foldedPath(root) && registeredRoot(s.root)===root)
  if (existing) return { root, existing }
  const { dev, ino } = statSync(root,{bigint:true})
  const info = inspectLocal(root)
  const stamp = createHash('sha256').update(JSON.stringify([String(dev),String(ino),info])).digest('hex')
  return {...info,stamp}
}

export function addProject(store, data) {
  return store.tx(()=>{
    const info = inspectProject(store,data.path)
    check(!info.existing && data.stamp===info.stamp,'文件夹或项目资料已变化，请重新预览。')
    const project = saveSpace(store,{ id:projectId(store,info.label), root:info.root,
      label:data.label || info.label, summary:data.summary ?? info.summary,
      policy:info.policy, refs:info.refs, mode:'plan', personal:false })
    if (store.get('directoryHint')?.path===project.root) store.set('directoryHint',null)
    return project
  })
}
