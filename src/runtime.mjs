import { homedir } from 'node:os'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, delimiter } from 'node:path'
import { spawnSync } from 'node:child_process'
import { which } from './common.mjs'

// Finder and dsh Desktop usually have a shorter PATH than an interactive shell.
// Never source shell rc files. Search only absolute paths in conventional locations.
export function searchPath(env=process.env) {
  const home=homedir()
  const base=(env.PATH||'').split(delimiter).filter(p=>isAbsolute(p)&&!/[\n\r]/.test(p))
  const paths=[]
  if(!process.versions.electron) paths.push(dirname(process.execPath))
  paths.push(...base,join(home,'.local/bin'),join(home,'.volta/bin'),join(home,'.local/share/mise/shims'),
    join(home,'.bun/bin'),'/opt/homebrew/bin','/usr/local/bin','/opt/homebrew/opt/node@24/bin',
    '/usr/local/opt/node@24/bin','/usr/bin','/bin','/usr/sbin','/sbin')
  const nvm=join(home,'.nvm/versions/node')
  try {
    for(const v of readdirSync(nvm).filter(v=>/^v\d+\.\d+\.\d+$/.test(v)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true})))
      paths.push(join(nvm,v,'bin'))
  } catch { /* no version manager */ }
  if(process.platform==='darwin') paths.push(
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin')
  return [...new Set(paths)].filter(p=>{
    try {return !p.includes(delimiter)&&existsSync(p)&&statSync(p).isDirectory()} catch {return false}
  }).join(delimiter)
}

export function desktopRuntime(home) {
  const env={...process.env,PATH:searchPath(),SUPER_POKEMON_HOME:home}
  delete env.NODE_OPTIONS
  delete env.ELECTRON_RUN_AS_NODE
  if(!process.versions.electron && parseInt(process.versions.node)>=24) return {bin:process.execPath,env}
  for(const dir of env.PATH.split(delimiter)) {
    const bin=which(join(dir,'node'))
    if(!bin) continue
    const check=spawnSync(bin,['--version'],{env,encoding:'utf8',timeout:1500})
    if(check.status===0 && parseInt(check.stdout.replace(/^v/,''))>=24) return {bin,env}
  }
  if(process.versions.electron && parseInt(process.versions.node)>=24) {
    env.ELECTRON_RUN_AS_NODE='1'
    return {bin:process.execPath,env}
  }
  throw new Error('未找到 Node.js 24 或更高版本')
}
