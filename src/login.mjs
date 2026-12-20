import { homedir } from 'node:os'
import { join, isAbsolute, delimiter } from 'node:path'
import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { cli, atomicWrite, check, now } from './common.mjs'

export const label = 'super-pokemon'
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function safePath() {
  return [...new Set((process.env.PATH || '').split(delimiter).concat(['/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin'])
    .filter(path=>isAbsolute(path)&&!path.includes('\n')))].join(delimiter)
}
export function plist(store, headless=false) {
  const row = value => '<string>' + escape(value) + '</string>'
  const args = [process.execPath, cli, 'start', ...(headless ? ['--headless'] : [])]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>Label</key>'+row(label),
    '<key>ProgramArguments</key><array>'+args.map(row).join('')+'</array>',
    '<key>WorkingDirectory</key>'+row(store.home),
    '<key>RunAtLoad</key><true/>',
    '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    '<key>ThrottleInterval</key><integer>15</integer>',
    '<key>EnvironmentVariables</key><dict>',
    '<key>PATH</key>'+row(safePath()),
    '<key>SUPER_POKEMON_HOME</key>'+row(store.home),
    ...(process.versions.electron ? ['<key>ELECTRON_RUN_AS_NODE</key>'+row('1')] : []),
    '</dict>',
    '<key>StandardErrorPath</key>'+row(join(store.home, 'service.log')),
    '</dict></plist>\n',
  ].join('\n')
}

// This setting is written only after an explicit action in the local app. The
// next macOS login loads it, so an active queue never has to be interrupted.
export function loginStatus(store, userHome=homedir()) {
  if (process.platform!=='darwin'||store.demo) return {supported:false,enabled:false}
  const path=join(userHome,'Library','LaunchAgents',label+'.plist')
  if (!existsSync(path)) return {supported:true,path,enabled:false}
  try {
    const file=lstatSync(path)
    check(file.isFile() && file.size<131072 && file.uid===process.getuid(),'登录项权限或大小异常')
    const content=readFileSync(path,'utf8')
    check(content.includes('<key>Label</key><string>'+label+'</string>') &&
      content.includes('<key>SUPER_POKEMON_HOME</key><string>'+escape(store.home)+'</string>') &&
      content.includes('/bin/super-pokemon.mjs</string>'),'登录项属于其他配置')
    return {supported:true,path,enabled:true,headless:content.includes('<string>--headless</string>')}
  } catch { return {supported:true,path,enabled:false,conflict:true} }
}
export function setLogin(store, enabled, userHome=homedir()) {
  const status=loginStatus(store,userHome)
  check(status.supported,'仅 macOS 正式工作台支持登录时启动')
  check(!status.conflict,'同名登录项属于其他配置，未修改')
  if (enabled===status.enabled) return status
  if (enabled) {
    check(!cli.includes('/AppTranslocation/'),'请先把应用移动到固定位置再启用')
    const content=plist(store)
    const checkXml=spawnSync('/usr/bin/plutil',['-lint','-'],{input:content,encoding:'utf8'})
    check(checkXml.status===0,'登录项的配置无法解析')
    mkdirSync(join(userHome,'Library','LaunchAgents'),{recursive:true})
    atomicWrite(status.path,content)
  } else unlinkSync(status.path)
  store.set('loginUpdated',now())
  return loginStatus(store,userHome)
}
