import { readFileSync,readdirSync,statSync,writeFileSync } from 'node:fs'
import { dirname,join,resolve,sep } from 'node:path'

// The ZIP exposes docs/ alongside the signed app. Never edit app resources
// after signing, or leave source links pointing at absent top-level files.
export function kitText(file,text) {
  if (!file.startsWith('docs/') || !file.endsWith('.md')) return text
  return text.replace(/\]\(\.\.\/(?=src\/|web\/|package\.json\))/g,'](../super-pokemon.app/Contents/Resources/')
}
function guideNames(folder) {
  return readdirSync(join(folder,'docs')).filter(x=>x.endsWith('.md')).map(f=>'docs/'+f)
}
export function prepareKitLinks(folder) {
  for (const name of guideNames(folder)) {
    const file=join(folder,name)
    const original=readFileSync(file,'utf8')
    const text=kitText(name,original)
    if (original!==text) writeFileSync(file,text)
  }
}
const slug=s=>s.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu,'').trim().replaceAll(' ','-')
export function checkManualLinks(folder,kit=false) {
  const headings=new Map()
  const errors=[]
  let count=0
  for (const name of [...guideNames(folder),'README.md','CHANGELOG.md','examples/m5-collaboration.md',...(kit?['开始使用.md']:[])]) {
    const file=join(folder,name)
    const source=readFileSync(file,'utf8')
    for (const [,link] of source.matchAll(/\]\(([^()\s]+)\)/g)) {
      if (/^https?:/.test(link)) continue
      const [path,anchor]=link.split('#')
      const target=path?resolve(dirname(file),path):file
      if (!target.startsWith(resolve(folder)+sep) || !statSync(target,{throwIfNoEntry:false})?.isFile()) {
        errors.push(name+' → '+link)
        continue
      }
      if (anchor) {
        if (!headings.has(target)) headings.set(target,new Set(Array.from(
          readFileSync(target,'utf8').matchAll(/^#{1,6} (.+)$/gm),m=>slug(m[1]))))
        if (!headings.get(target).has(anchor)) errors.push(name+' → '+link)
      }
      count++
    }
  }
  if (errors.length) throw new Error('请检查手册链接\n'+errors.join('\n'))
  return count
}
