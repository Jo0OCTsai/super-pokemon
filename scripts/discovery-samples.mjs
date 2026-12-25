// Shared by the real protocol and WKWebView rehearsals. All writes are to
// a newly created sample. Never accept a path to an existing history store.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { runProcess } from '../src/process.mjs'
import { SessionPeer } from '../src/session-wire.mjs'
import { which } from '../src/common.mjs'

// Set before seeing a single test query. There are no notes, task examples,
// vault, or harness-specific hints in any of these descriptions.
export const profiles=[
  ['工作/海风 商店/结算服务',{'go.mod':'module sea.test/billing\n',
    'README.md':'# 结算服务\n\n负责交易支付、售后退款、商户对账与状态通知。\n关键词：支付、退款、对账、通知\n','AGENTS.md':'仅在本地核对账目。'}],
  ['projects/运营后台',{'package.json':JSON.stringify({name:'backoffice',description:'管理商品目录、订单报表和批量导出。',
    keywords:['商品','报表','导出','订单']}),'CLAUDE.md':'运营人员使用的管理页面，支持 CSV 格式。'}],
  ['Documents/移动端',{'Package.swift':'// swift-tools-version: 5.9\n','README.md':'# 移动端\n\n面向买家的客户端，展示商品图片、离线缓存和消息通知。\n关键词：图片、缓存、离线、通知\n'}],
]

export function samples() {
  assert.equal(process.platform,'darwin')
  const base=mkdtempSync('/private/tmp/spm-')
  const make=(folder,files={})=>{
    const path=join(base,folder)
    assert.ok(path.startsWith(base+'/'))
    mkdirSync(path,{recursive:true,mode:0o700})
    for (const [name,body] of Object.entries(files)) writeFileSync(join(path,name),body,{flag:'wx'})
    return path
  }
  const projects=profiles.map(([folder,files])=>make(folder,files))
  const paths={codex:which('codex'),dsh:which('dsh'),pi:which('pi'),claude:which('claude')}
  const sdk=process.env.SPM_CLAUDE_SDK
  const env={HOME:base,CFFIXED_USER_HOME:base,TMPDIR:make('temp'),LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',
    SUPER_POKEMON_HOME:make('store'),CODEX_HOME:make('.codex'),DSH_HOME:make('.dsh'),CLAUDE_CONFIG_DIR:make('.claude'),
    PI_CODING_AGENT_DIR:make('.pi/agent'),PATH:[...new Set([...Object.values(paths).filter(Boolean).map(p=>dirname(p)),
      dirname(process.execPath),'/usr/bin','/bin'])].join(':'),...(sdk?{SPM_CLAUDE_SDK:realpathSync(sdk)}:{})}

  // Deny all network and keychain access, including for the *creation* of
  // empty profiles. Only system files, executable packages and the sample
  // directory are readable. No external environment variables are inherited.
  function launch(path,args,extra={}) {
    const program=realpathSync(path)
    const dirs=Object.values(paths).filter(Boolean).map(p=>realpathSync(p).match(/^(.+\/node_modules\/@(?:deepseek-ai|earendil-works|openai))\//)?.[1]).filter(Boolean)
    if (program==='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh')
      dirs.push('/Applications/DeepSeek Harness.app/Contents')
    const params=[]
    const param=file=>{const id='a'+params.length;params.push('-D',id+'='+file);return '(param "'+id+'")'}
    const policy='(version 1)(allow default)(deny network*)'+
      '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))'+
      '(deny file-read-data file-write* (subpath "/"))'+
      '(allow file-read-data (literal "/") (subpath "/usr") (subpath "/bin") (subpath "/System") (subpath "/Library/Apple")'+
      ' (subpath "/private/etc") (subpath "/private/var/db/timezone") (subpath "/dev") (literal '+param(program)+') (literal '+
      param(realpathSync(process.execPath))+') '+dirs.map(dir=>'(subpath '+param(dir)+')').join(' ')+')'+
      '(allow file-read-data file-write* (subpath '+param(base)+') (literal "/dev/null"))'
    return {isolated:true,bin:'/usr/bin/sandbox-exec',cwd:base,args:[...params,'-p',policy,program,...args],
      env:{...env,...extra,SUPER_POKEMON_WORKER:'1',DSH_PERMISSION_MODE:'read-only',DISABLE_TELEMETRY:'1'},input:''}
  }
  async function initialize(id,bin,profile,roots) {
    const acp=id==='dsh'
    const spec=launch(bin,acp?['--profile','acp']:['-c','check_for_update_on_startup=false','-c','analytics.enabled=false',
      '-c','cli_auth_credentials_store="file"','-c','features.hooks=false','app-server','--listen','stdio://'],{CODEX_HOME:profile})
    let peer,ready=false
    async function open() {
      const clientInfo={name:'super_pokemon',title:'Super Pokémon',version:'1.0.0'}
      await peer.call('initialize',acp?{protocolVersion:1,clientCapabilities:{},clientInfo}:{clientInfo})
      if (acp) {
        for (const cwd of roots) {
          const {sessionId}=await peer.call('session/new',{cwd,mcpServers:[]})
          assert.ok(sessionId)
          await peer.call('session/close',{sessionId})
        }
      } else {
        peer.notify('initialized',{})
        await peer.call('thread/list',{limit:1,useStateDbOnly:true})
      }
      ready=true
    }
    const dialog={
      start(stdin,_events,finish,stop) {
        peer=new SessionPeer(acp?'acp':'codex',stdin,{onError:stop})
        open().then(finish,stop)
      },
      write(chunk){peer.write(chunk)},dispose(){peer?.dispose()},interrupt(){return false},
      end(){peer.end();assert.ok(ready);return 'ok'},
    }
    await runProcess({...spec,dialog},{agent:id,timeoutMs:18000,signal:new AbortController().signal})
  }
  async function codex({bin=paths.codex,profile=env.CODEX_HOME,roots=projects,count=29}={}) {
    assert.ok(realpathSync.native(profile).startsWith(base+'/') && realpathSync.native(profile)===profile)
    const file=join(profile,'state_5.sqlite')
    assert.ok(!existsSync(file))
    await initialize('codex',bin,profile)
    assert.ok(lstatSync(file).isFile() && lstatSync(file).nlink===1 && realpathSync.native(file)===file)
    const sessions=join(profile,'sessions')
    mkdirSync(sessions,{recursive:true})
    assert.equal(realpathSync.native(sessions),sessions)
    const db=new DatabaseSync(file)
    try {
      assert.equal(db.prepare('SELECT COUNT(*) n FROM threads').get().n,0)
      const insert=db.prepare('INSERT INTO threads(id,rollout_path,created_at,updated_at,source,model_provider,cwd,title,sandbox_policy,approval_mode,has_user_event,first_user_message,preview,cli_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      const start=Math.floor(Date.now()/1000)
      for (let i=0;i<count;i++) {
        const id=randomUUID(),rollout=join(sessions,id+'.jsonl')
        writeFileSync(rollout,'{"sentinel":"TRANSCRIPT-MUST-STAY-PRIVATE"}\n',{flag:'wx'})
        insert.run(id,rollout,start-900000,start-i*7200,['cli','vscode','exec'][i%3],'openai',roots[i%roots.length],
          'TITLE-MUST-STAY-PRIVATE','{"type":"read-only"}','never',1,'FIRST-MUST-STAY-PRIVATE','PREVIEW-MUST-STAY-PRIVATE','0.180.0')
      }
    } finally {db.close()}
    await initialize('codex',bin,profile)
    return file
  }
  async function dsh(bin=paths.dsh) {
    assert.ok(realpathSync.native(env.DSH_HOME).startsWith(base+'/'))
    await initialize('dsh',bin,env.CODEX_HOME,projects)
  }
  async function pi() {
    const file=join(dirname(realpathSync(paths.pi)),'../core/session-manager.js')
    const code='import {SessionManager} from '+JSON.stringify(pathToFileURL(file).href)+';\n'+
      'for(const path of '+JSON.stringify(projects)+'){const m=SessionManager.create(path);'+
      'm.appendMessage({role:"user",content:"PI-MUST-STAY-PRIVATE",timestamp:Date.now()});'+
      'm.appendMessage({role:"assistant",content:[{type:"text",text:"REPLY-MUST-STAY-PRIVATE"}],timestamp:Date.now()})}console.log("ok")'
    const spec=launch(process.execPath,['--input-type=module','-e',code])
    assert.equal(await runProcess(spec,{agent:'pi',timeoutMs:12000,signal:new AbortController().signal}),'ok')
  }
  function zcode({local=projects,hints=[]}={}) {
    const path=join(make('.zcode/cli/db'),'db.sqlite')
    assert.ok(!existsSync(path))
    const db=new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT, time_updated INTEGER, workspace_id TEXT, title TEXT, task_type TEXT, parent_id TEXT)')
      const insert=db.prepare("INSERT INTO session VALUES(?,?,?,?,?,'interactive',NULL)")
      for (const [cwd,workspace] of [...local.map(path=>[path,null]),...hints])
        insert.run(randomUUID(),cwd,Date.now(),workspace,'ZCODE-MUST-STAY-PRIVATE')
    } finally {db.close()}
    return path
  }
  function claude(roots=projects) {
    for (const cwd of roots) {
      const sessionId=randomUUID()
      const data={type:'user',sessionId,cwd,timestamp:new Date().toISOString(),uuid:randomUUID(),parentUuid:null,isSidechain:false,
        version:'2.1.282',message:{role:'user',content:'CLAUDE-MUST-STAY-PRIVATE'}}
      make('.claude/projects/'+cwd.replace(/[^a-zA-Z0-9]/g,'-'),{[sessionId+'.jsonl']:JSON.stringify(data)+'\n'})
    }
  }
  return {base,make,projects,paths,env,codex,dsh,pi,claude,zcode,close(){rmSync(base,{recursive:true,force:true})}}
}
