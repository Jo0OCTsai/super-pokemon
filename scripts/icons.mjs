import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { root, check } from '../src/common.mjs'

// Produce the standard macOS iconset from the original supplied PNG without changing it.
// dsh-app-boot limits a locally packaged icon to 256 KiB. Use the 256 point rendition.
const source = join(root,'web/pikatail.png')
const icons = join(root,'.build/SuperPokemon.iconset')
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
// Packaging must not rewrite tracked source assets.
check(statSync(packageIcon).isFile(),'缺少项目随附的插件图标')
check(statSync(packageIcon).size<256*1024,'插件图标超过 256 KiB')
execFileSync('/usr/bin/iconutil',['-c','icns',icons,'-o',join(root,'.build/SuperPokemon.icns')])
