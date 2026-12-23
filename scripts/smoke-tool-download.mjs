// Explicit online acceptance check. The normal suite remains offline.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { mkdtempSync, realpathSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

if (process.argv[2]!=='--child') {
  assert.ok(process.argv[2],'请指定本地套件中的 super-pokemon.app。此项将从官方渠道下载两个平台包。')
  const bundle=realpathSync(process.argv[2])
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',bundle])
  const home=realpathSync(mkdtempSync(join(tmpdir(),'spm-download-')))
  const env={HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}
  try {
    execFileSync(join(bundle,'Contents/MacOS/spm-runtime'),[process.argv[1],'--child',join(bundle,'Contents/Resources')],
      {env,cwd:home,stdio:'inherit',timeout:1300000})
    execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',bundle])
  } finally { rmSync(home,{recursive:true,force:true}) }
} else {
  const home=process.cwd()
  assert.equal(process.env.HOME,home)
  assert.match(home,/\/spm-download-[a-zA-Z0-9]{6}$/)
  const load=name=>import(pathToFileURL(join(process.argv[3],'src',name+'.mjs')))
  const {Store}=await load('store')
  const {toolsFor}=await load('tools')
  const {versions,toolRoot}=await load('tool-install')
  const {managedId,toolInstance}=await load('tool-registry')
  assert.equal((await load('runtime')).bundledRuntime,true)
  const store=new Store(join(home,'中文 安装测试'))
  const manager=toolsFor(store)
  const [current,previous]=versions
  channel('undici:request:error').subscribe(({error})=>{
    if (/^[A-Z_0-9]{2,48}$/.test(error?.code)) console.warn('下载连接中断 · '+error.code)
  })
  try {
    for (const [action,version] of [['install',previous],['update',current],['rollback',previous],['uninstall',null]]) {
      const before=manager.status().installed
      manager.start({action,instance:managedId,stamp:manager.status().stamp,confirm:true,version})
      const op=manager.op
      const progress=setInterval(()=>console.log(action,version,op.phase,(op.percent || 0)+'%'),30000)
      try { await op.done } finally { clearInterval(progress) }
      const result=manager.status().result
      if (result.state!=='done') assert.equal(manager.status().installed,before)
      assert.equal(result.state,'done',action+' · '+result.state)
      const tool=toolInstance(store,managedId)
      assert.equal(tool.version,version)
      assert.equal(tool.state,version?'detected':'missing')
      assert.equal(tool.account,'unverified')
      assert.equal(process.env.PATH,'/usr/bin:/bin')
      console.log('✓ 内置运行时 · '+action+' · '+(version || '已卸载'))
    }
    assert.deepEqual(readdirSync(toolRoot(store)),['profile'])
    assert.equal(store.one('SELECT COUNT(*) n FROM jobs').n,0)
  } finally {
    await manager.close()
    store.close()
  }
}
