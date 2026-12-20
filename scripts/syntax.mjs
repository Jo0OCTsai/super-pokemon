import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { root } from '../src/common.mjs'
let count=0
for (const dir of ['src','bin','web','scripts','test','test/ssh']) {
  for (const file of readdirSync(join(root,dir),{withFileTypes:true})) {
    if(!file.isFile()||!/[.](mjs|js)$/.test(file.name)) continue
    execFileSync(process.execPath,['--check',join(root,dir,file.name)])
    count++
  }
}
console.log('✓ '+count+' 个 JavaScript 文件语法通过')
