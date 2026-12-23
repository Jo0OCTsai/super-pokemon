import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root, check } from '../src/common.mjs'

// Keep the entire iconset private to the current packaging stage.
export function buildIcon(directory) {
  const source = join(root,'web/pikatail.png')
  const icons = join(directory,'SuperPokemon.iconset')
  mkdirSync(icons,{recursive:true})
  for (const side of [16,32,128,256,512]) {
    for (const scale of [1,2]) {
      const size = side * scale
      const output=join(icons,'icon_'+side+'x'+side+(scale===2?'@2x':'')+'.png')
      if(size===1024) copyFileSync(source,output)
      else execFileSync('/usr/bin/sips',['--resampleWidth',String(size),source,'--out',output])
    }
  }
  const packageIcon=join(root,'web/pikatail-256.png')
  check(statSync(packageIcon).isFile(),'缺少项目随附的插件图标')
  check(statSync(packageIcon).size<256*1024,'插件图标超过 256 KiB')
  const path=join(directory,'SuperPokemon.icns')
  execFileSync('/usr/bin/iconutil',['-c','icns',icons,'-o',path])
  return path
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))
  console.log(buildIcon(process.env.SPM_BUILD_DIR || join(root,'.build')))
