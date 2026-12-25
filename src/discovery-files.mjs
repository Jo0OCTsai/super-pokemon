import { accessSync, constants, lstatSync, opendirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { contains, foldedPath, redact } from './common.mjs'
import { destination } from './targets.mjs'
import { projectMarkers } from './project-files.mjs'

export const limits=Object.freeze({depth:4,dirs:2000,entries:30000,candidates:400,manual:100,scanMs:8000})
export const skip=new Set(['node_modules','bower_components','vendor','third_party','build','dist','out','coverage',
  'target','pods','carthage','deriveddata','__pycache__','venv','env','site-packages','cache','caches',
  'obj','bin','tmp','temp','artifacts','dependencies','library','applications','cmake-build-debug','cmake-build-release'])
const exclude=name=>name.startsWith('.') || skip.has(name.toLowerCase())
export const privateDir=/\/(?:\.git|\.svn|\.hg|\.ssh|\.gnupg|\.aws|\.kube|\.keychains|Library\/Keychains|\.(?:codex|dsh|claude|pi|zcode)(?!\/worktrees\/))(?:\/|$)/iu
const dependency=/\/(?:node_modules|bower_components|vendor|\.venv|\.cache|__pycache__)(?:\/|$)/iu
export const standardAlias=path=>process.platform==='darwin'?path.replace(/^\/(tmp|var)\//u,'/private/$1/'):path

export function validDirectory(path) {
  if (typeof path!=='string' || path.length>2048 || path!==redact(path) || !path.isWellFormed()) return false
  try { destination({root:path});return true } catch { return false }
}

export function pastedPaths(text) {
  if (typeof text!=='string' || text.length>210000) throw new Error('请分批粘贴，每次最多 100 行。')
  return text.split(/\r\n?|\n/u).map(s=>s.trim()).filter(Boolean).map(value=>{
    let path=value.replace(/^(["'])(.*)\1$/u,'$2')
    if (path.startsWith('file:')) {
      try { path=fileURLToPath(path) } catch { return '' }
    }
    if (path.startsWith('~/')) path=homedir()+path.slice(1)
    return path
  })
}

function describe(path,protectedRoots,history,anchor) {
  const info={path,root:path,label:basename(path),markers:[]}
  try {
    const root=realpathSync.native(path)
    if (!validDirectory(root)) return {...info,issue:'invalid'}
    if (anchor && (root!==path || !contains(anchor.root,root))) return {...info,issue:'outside'}
    Object.assign(info,{root,label:basename(root)})
    const lower=foldedPath(root)
    if (privateDir.test(root) || history.some(p=>contains(p,lower))) return {...info,issue:'private'}
    if (protectedRoots.some(p=>contains(p,lower))) return {...info,issue:'protected'}
    const stats=statSync(root,{bigint:true})
    if (!stats.isDirectory()) return {...info,issue:'file'}
    if (anchor && anchor.dev!==stats.dev) return {...info,issue:'outside'}
    accessSync(root,constants.R_OK|constants.X_OK)
    info.physical=stats.dev+':'+stats.ino
    if (protectedRoots.some(p=>contains(lower,p))) return {...info,issue:'overlap'}
    return {...info,...projectMarkers(root)}
  } catch (e) {
    return {...info,issue:e.code==='ENOENT'?'missing':'inaccessible'}
  }
}

// Enumerate only explicitly chosen roots, breadth first. Do not descend through
// a link or another device. Limit entries too, even when a folder has no dirs.
export function discoverFiles({roots,privateRoots=[],paths,scan,depth=limits.depth},emit) {
  const protectedRoots=roots.map(foldedPath)
  const history=privateRoots.map(p=>foldedPath(standardAlias(p)))
  let visited=0, entries=0, skipped=0, found=0, truncated=false
  const report=()=>({visited,skipped,truncated})
  const send=item=>{found++;emit({...report(),item})}
  if (!scan) {
    for (const path of paths) {
      visited++
      if (!validDirectory(path)) {skipped++;continue}
      send(describe(path,protectedRoots,history))
    }
    return report()
  }
  let anchor
  try {
    const root=realpathSync.native(scan)
    const dev=statSync(root,{bigint:true}).dev
    if (!validDirectory(root) || foldedPath(root)!==foldedPath(standardAlias(destination({root:scan}).root)) ||
      privateDir.test(root) || dependency.test(root) || contains(foldedPath(root),foldedPath(realpathSync.native(homedir()))) ||
      statSync(dirname(root),{bigint:true}).dev!==dev || ['/Users','/Volumes','/System','/Library','/private','/private/var','/private/tmp'].includes(root) ||
      exclude(basename(root)) || [...protectedRoots,...history].some(p=>contains(p,foldedPath(root))))
      return {...report(),issue:'scope'}
    anchor={root,dev}
  } catch { return {...report(),issue:'inaccessible'} }
  const queue=[{path:anchor.root,level:0}]
  for (const {path,level} of queue) {
    if (visited>=limits.dirs || found>=limits.candidates || entries>=limits.entries) {truncated=true;break}
    visited++
    if (visited%25===0) emit(report())
    const item=describe(path,protectedRoots,history,anchor)
    if (item.issue && item.issue!=='overlap') {skipped++;continue}
    if (item.markers.length) send(item)
    if (level>=depth) continue
    let dir
    try {
      // Reject a replacement between queueing and traversal.
      const stat=lstatSync(path,{bigint:true})
      if (!stat.isDirectory() || stat.dev+':'+stat.ino!==item.physical || realpathSync.native(path)!==path) {skipped++;continue}
      dir=opendirSync(path)
      for (let child; (child=dir.readSync());) {
        if (++entries>limits.entries) {truncated=true;break}
        if (!child.isDirectory() || child.isSymbolicLink() || exclude(child.name)) continue
        if (queue.length>=limits.dirs) {truncated=true;break}
        const next=join(path,child.name)
        if (validDirectory(next)) queue.push({path:next,level:level+1})
        else skipped++
      }
    } catch { skipped++ }
    finally {dir?.closeSync()}
  }
  return report()
}

if (parentPort && workerData?.kind==='discovery') {
  const result=discoverFiles(workerData,update=>parentPort.postMessage(update))
  parentPort.postMessage({...result,done:true})
}
