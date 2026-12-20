import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, existsSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { atomicWrite, check, now } from './common.mjs'
import { nativePath } from './desktop.mjs'

import { label, plist, loginStatus } from './login.mjs'
export { label, plist } from './login.mjs'

export function service(store, action, headless) {
  check(process.platform === 'darwin','登录值守使用 macOS LaunchAgent')
  const folder = join(homedir(),'Library','LaunchAgents')
  const path = join(folder,label+'.plist')
  const domain = 'gui/' + process.getuid(), target = domain + '/' + label
  const call = (...args) => spawnSync('/bin/launchctl',args,{encoding:'utf8', timeout:15000})
  const loaded = call('print',target).status===0
  if (action==='status') return { path, installed:existsSync(path), loaded, daemon:store.services().daemon }
  if (action==='print') return plist(store,headless)
  check(!loginStatus(store).conflict,'已有其他配置的同名 LaunchAgent，未修改')
  if (action==='install') {
    const daemon=store.services().daemon
    check(loaded || !daemon?.owner || now()-daemon.heartbeat>15000, '请先在菜单栏退出手动启动的super-pokemon，再安装登录值守')
    if(!headless) nativePath(store)
    mkdirSync(folder,{recursive:true})
    const content=plist(store,headless)
    const result=spawnSync('/usr/bin/plutil',['-lint','-'],{input:content,encoding:'utf8'})
    check(result.status===0,'生成的 LaunchAgent 无法解析')
    if (loaded) check(call('bootout',target).status===0,'无法停止已有登录值守')
    atomicWrite(path, content)
    const start=call('bootstrap',domain,path)
    check(start.status===0, '启动登录值守失败 '+start.stderr)
    return '已安装登录值守 '+path
  }
  if (action==='uninstall') {
    if (loaded) check(call('bootout',target).status===0, '无法停止登录值守')
    if (existsSync(path)) unlinkSync(path)
    return '已移除登录值守，工作区和笔记保留'
  }
  if (action==='restart') {
    check(loaded,'请先安装登录值守')
    const start=call('kickstart','-k',target)
    check(start.status===0,'无法重启登录值守 '+start.stderr)
    return '已请求重启，请用 status 核对状态'
  }
  throw new Error('service install | status | restart | uninstall | print')
}
