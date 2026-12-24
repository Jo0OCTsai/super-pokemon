'use strict'

// The UI keeps only a catalog and an opaque operation id. OAuth goes straight
// to the default browser. Secret entry belongs to AppKit, never the DOM.
window.AITools=(()=>{
  const managed='codex:managed',external='codex:external'
  const status={
    missing:['尚未安装','可以安装托管版，或重新检测已有的程序。'],
    detected:['已找到程序','账号与调用未验证。检查会启动所选程序，不发送任务。'],
    downloading:['正在下载','正在获取 OpenAI 的发行包。可以取消，稍后重试。'],
    installing:['正在安装','正在核对文件、签名、架构与版本。'],
    installFailed:['安装失败','请检查网络和剩余空间后重试。校验失败时请重新下载。'],
    incompatible:['版本不兼容','需要 0.179 或更高的 0.x 版本。请更新、修复或选择另一安装。'],
    signedOut:['尚未登录','请用可使用 Codex 的账号登录。'],
    loggingIn:['正在登录','请在系统浏览器完成授权，随后返回这里。也可以取消并重新登录。'],
    loggingOut:['正在退出','正在请 Codex 退出托管账号。中断后请重新检查。'],
    loginCancelled:['登录已取消','项目和草稿已保留。可重新检查账号或继续登录。'],
    checking:['正在检查','正在核对程序版本、服务与登录状态。不调用模型。'],
    profileChanged:['配置已变化','请先核对原程序的账号和模型服务，再重新检查版本。'],
    versionChecked:['已检查版本','账号、模型和调用权限请在原工具中核实。'],
    signedIn:['已登录 · 尚未验证','可以把验证留到首次任务，也可以单独试一次。'],
    verifying:['正在验证','等待一次真实模型回复。取消不能撤销已经产生的费用。'],
    verified:['验证成功','上次调用获得了有效回复。之后的权限和可用额度仍可能变化。'],
    localResponse:['本机服务已响应','收到了本机服务的回复。无法据此确认云端账号、模型或额度。'],
    response:['程序已响应','未核实入口程序的官方签名。请在原工具中核对服务、账号与本次调用。'],
    network:['网络异常','请检查网络、代理和服务可用地区，再重试。'],
    permission:['权限不足','请检查文件访问、钥匙串权限及组织策略，或换一个获准的工具。'],
    quota:['额度不足','请在服务商处核对用量和余额，额度恢复后重新验证。'],
    authFailed:['认证未通过','请核实账号、访问权限与凭据有效期，再检查登录。'],
    damaged:['程序损坏或已被替换','请修复托管安装。外部程序请从原渠道重新安装。'],
    unknown:['无法判断','请检查账号、服务商及模型配置后重试。其他服务商请使用原工具流程。'],
    cancelled:['已取消','没有自动重试。可以从这里继续。'],
    busy:['工具正在使用','请等待任务结束、核实停止状态或归档绑定的会话，再重试。'],
    interrupted:['上次操作中断','请重新检查程序与账号，再决定是否重试。'],
    cleanup:['清理未完成','请核实托管目录的访问权限，再重启后台清理。不会删除账号资料。'],
  }
  const label=key=>status[key]?.[0] || status.unknown[0]
  const name=t=>t.custom?t.id:t.id==='dsh'?'DeepSeek Harness':t.id==='pi'?'Pi':agentLabel(t.id)
  const source=t=>t.source==='managed'?'托管':'外部'
  const title=t=>name(t)+(t.custom?' · 自定义':' · '+source(t))
  const cost=t=>!t.connected?'账号、模型与费用待核实，可能产生费用'+(t.id==='dsh' && !t.custom?'，工具可能另发含任务文字的标题生成请求':''):t.provider==='loopback'?'本机服务，费用待核实':t.provider==='openai' && t.method==='apiKey'?'OpenAI API 按量计费':t.provider==='openai' && t.method==='chatgpt'?'ChatGPT 套餐额度':'账号、服务与费用待核实，可能产生费用'
  const scope=(t,s)=>cost(t)+' · '+(s.mode==='work'?'可修改项目':'可读取项目')+'，资料可能发往'+(!t.connected?'原工具配置的模型服务':t.provider==='loopback'?'本机配置的服务':' OpenAI')
  const ready=t=>t.available || !t.connected && !!t.profile && t.compatibility==='compatible' && ['versionChecked','response'].includes(t.state)
  const choice=t=>ready(t) || t.source==='managed'?t.instance:t.id
  const selection=value=>/^(?:codex:(?:managed|external)|(?:pi|dsh|claude):external)$/.test(value)?
    {agent:value.split(':')[0],instance:value}:{agent:value||null,instance:null}
  const page=(key,text)=>action('guide/site/'+key,text,'link')
  const step=(cmd,text,primary=false,ic='')=>action('guide/'+cmd,text,primary?'btn':'ghost',ic)
  const rates=()=>group(page('regions','支持地区'),page('pricing','费用与额度'))
  const charge='ChatGPT 使用套餐额度，OpenAI API 按量计费。请确认所在地区和组织允许使用。'
  const answered=t=>['verified','response','localResponse'].includes(t.state)
  const phaseFor=(data,t)=>data.operation?.instance===t.instance?data.operation.phase:null
  const canChoose=t=>t.detected && (ready(t) || t.source==='external' && t.state==='detected')
  const serviceOptions=[['unsure','还不确定'],['chatgpt','ChatGPT'],['key','OpenAI API Key'],['deepseek','DeepSeek'],['claude','Claude'],['company','公司指定的工具'],['none','没有账号']]
  function hub(data,service,hasDraft) {
    const tools=data.tools
    const own=tools.find(t=>t.instance===managed)
    const original=tools.find(t=>t.instance===external && t.connected && t.detected)
    const unusable=original && ['incompatible','damaged'].includes(original.state)
    const existing=tools.find(t=>t.detected && !t.connected && !t.custom)
    const alternative=service==='unsure' && !original && !own?.detected && existing
    const method=service==='key'?'apiKey':service==='chatgpt'?'chatgpt':null
    const matching=[original,own].find(t=>t?.available && (!method || t.method===method))
    const mismatch=t=>method && t?.method && t.method!==method
    const target=alternative || matching || (service==='key' || mismatch(original) || own?.detected || unusable?own:original || own)
    const other=['company','deepseek','claude'].includes(service)
    const rows=tools.map((t,i)=>{
      if(service==='key' && !t.connected) return ''
      if(!t.detected && (t.source==='managed' || t.connected && own?.detected)) return ''
      const state=phaseFor(data,t) || t.state
      const description=state==='detected'?'已找到程序 · 账号与调用未验证':state==='versionChecked'?
        t.version+(t.compatibility==='compatible'?' · 账号未核实':' · 多轮不兼容'):label(state)
      return `<div class="row"><i class="dot ${state==='verified'?'':!t.detected || state==='detected'?'off':'warm'}"></i>
        <div class="grow"><h3>${esc(t.detected?title(t):name(t))}</h3>${hint(description)}</div>
        ${t.detected || t.connected?action('guide/manage/'+(t.detected?t.instance:managed),t.detected?'查看':'安装','small-btn'):''}
        ${canChoose(t) && !phaseFor(data,t)?action('guide/select/'+i,t.capabilities.version && !ready(t)?'按命令行配置使用':'选择','small-btn'):''}</div>`
    }).join('')
    const reason=other?({company:'请只选公司指定的程序和账号。找不到时可请管理员安装，再重新检测。',
      deepseek:'请选择已有的 DeepSeek Harness 或配置过 DeepSeek 的 Pi。请先在对应工具里登录。',claude:'请选择已有的 Claude Code。请先在官方工具里检查账号与团队授权。'})[service]:
      service==='none'?'可以先免费练习或保存草稿。若所在地区支持，可前往 ChatGPT 注册。':
      alternative?'本机已有 '+name(alternative)+'，建议先在原工具确认登录，再回来选择项目。':
      !target?'本机配置覆盖了内置 Codex。请使用已配置的工具。':
      mismatch(target)?title(target)+' 当前使用'+(target.method==='apiKey'?' OpenAI API Key':' ChatGPT')+'。切换前请在进阶设置里退出托管账号。':
      service==='key'?(target===original?'已有 Codex 可复用已配置的 OpenAI API Key。':'托管 Codex 支持 OpenAI API Key，按用量付费。其他服务的密钥请在对应工具中配置。'):
      unusable && !matching?'外部 Codex 暂不可用。请从原渠道修复，或选择独立托管版，保留原有配置。':
      target.detected?'推荐复用 '+title(target)+'，无需重复安装。先检查账号，再决定是否调用。':
      '推荐 Codex。可以直接安装并用 ChatGPT 登录，无需配置开发环境。'
    const interrupted=!data.operation && data.result?.state==='interrupted' && tools.find(t=>t.instance===data.result.instance)
    const resume=data.operation?.instance || interrupted?.instance
    return `<div class="guide-title between"><h1>接入 AI 工具</h1>${group('<label class="group"><input type="checkbox" id="toolTips" '+(state.toolTips?'checked':'')+'>桌宠提醒</label>',step('refresh','重新检测',false,'retry'))}</div>
      <div class="panel tool-match"><div class="between">${select('你平时使用哪个 AI 服务？','toolService',serviceOptions,service)}
      ${resume?step('manage/'+resume,interrupted?'继续接入':'查看进行中的操作',true):service==='none'?page('signup','前往官方注册'):!other && target?step('manage/'+target.instance,target.detected?'查看推荐工具':'了解并安装',true,'arrow'):''}</div>
      <p>${esc(interrupted?title(interrupted)+' 上次操作中断，未自动重试。项目和已保存的草稿仍在。':reason)}</p></div>
      <div class="between"><h2>本机工具</h2>${hint('只检测位置，不读取历史对话。')}</div>
      <div class="rows guide-tools">${rows}</div>
      <div class="guide-footer">${group(step('practice','免费离线练习'),own && (other || original || service==='none')?action('guide/manage/'+managed,'管理托管版','link'):'')}
        ${hasDraft?'':step('project','打开我的项目',false,'local')}</div>`
  }
  const controls={install:'安装',update:'更新',repair:'修复',rollback:'回退',uninstall:'卸载',login:'浏览器登录',logout:'退出托管账号',key:'输入 OpenAI API Key',verify:'验证连接',version:'检查版本'}
  function confirm(data,t,actionName,version) {
    const pin=data.releases.find(r=>r.version===version)
    const installing=['install','repair','update'].includes(actionName)
    const change=['rollback','uninstall','update','repair'].includes(actionName)
    const message={
      version:'将启动已选的外部程序查询版本。请先核对位置，只运行你信任的程序。不会提交任务或检查账号。',
      login:'将由 Codex 在系统浏览器打开 OpenAI 官方授权页。完成后请回到这里。凭据由 Codex 管理。'+(t.source==='external'?'外部安装使用原有存储设置，可能保存在本机认证文件。':'托管版使用系统钥匙串。'),
      key:'只支持 OpenAI API Key。接下来请在系统安全输入框中填写，交由托管 Codex 写入钥匙串。保存密钥不调用模型。',
      logout:'将通过 Codex 退出托管账号。之后可以重新登录或更换密钥。外部安装不受影响。请先等待任务结束，归档绑定的会话。',
      verify:'会在空白临时目录发送一条固定请求，请模型只回复 OK。使用只读模式，不附带项目、笔记或历史。可能产生费用，取消后已发送的调用仍可能计费。',
      uninstall:'将移除托管程序和回退版本。保留独立账号目录、钥匙串、项目、任务及外部安装。',
      rollback:'将切换到已保留的 '+data.previous+'，重新检查签名和版本。不会更改账号。',
    }
    return `<div class="guide-title"><h1>确认${controls[actionName]} · ${esc(title(t))}</h1></div>
      <div class="panel col">${installing?`<h2>OpenAI 官方发行 · ${version} · Apple 芯片</h2>
        ${hint('约 '+Math.ceil(pin.bytes/1e6)+' MB，来自官方 npm 包 @openai/codex。安装后可用 ChatGPT 登录或配置 OpenAI API Key。')}
        <p class="path">${esc(pin.url)}</p>`:''}
        ${installing||change?`<strong>托管位置</strong><p class="path">${esc(data.folder)}</p>`:''}
        ${message[actionName]?`<p>${esc(message[actionName])}</p>`:''}
        ${actionName==='version'?'<p class="path">'+esc(t.path)+'</p>':''}
        ${actionName==='verify'?hint((t.provider==='loopback'?'本机服务':t.method==='apiKey'?'OpenAI API Key':'ChatGPT')+' · '+(t.model || '工具默认模型')):''}
        ${installing?hint('只写入你的私有目录，安装本身免费。不会替换外部工具或配置。')+
          hint('本版核对时，中国大陆未列入 OpenAI 支持地区。请先查看最新名单，或继续免费离线练习。'):''}
        ${change?hint('有排队任务、运行任务、待核实任务或未归档的绑定会话时不能更换。旧会话不会自动改用新版本。'):''}
        ${actionName==='key'?page('keys','前往 OpenAI 管理密钥'):''}
        ${t.connected && actionName!=='logout' && (!change || installing)?notice(t.provider==='loopback'?'本机服务可能转发请求。费用与模型以实际服务为准。':charge,'shield','warm'):''}</div>
      <div class="guide-footer">${t.connected?rates():hint('外部工具由你维护')}${group(step('manage/'+t.instance,'返回'),step('start','确认'+(installing?'下载并':'')+controls[actionName],true))}</div>`
  }
  function externalDetail(data,t) {
    const checking=phaseFor(data,t)
    const compatible=t.compatibility==='compatible'
    const detail=!t.capabilities.session?'当前提供单次任务。':!t.version?'多轮会话需要核对程序版本。':
      compatible?'版本符合多轮会话要求，实际能力取决于连接时的协商。':'当前版本不在多轮会话适配范围内，暂停智能推荐。请在原渠道核对版本。'
    return `<div class="guide-title between"><h1>${esc(title(t))}</h1>${chip('本机 · 自行维护')}</div>
      <section class="panel col tool-detail"><h2>${esc(checking?'正在检查版本':t.version || label(t.state))}</h2>
      <p>${esc(detail)}请先在原工具核实账号、权限、模型与费用。</p>
      ${t.lastCheck?hint('最近调用 · '+label(t.lastCheck.state)+' · '+formatTime(t.lastCheck.at)):''}
      ${t.state==='profileChanged'?notice('配置已变化，请重新核对程序版本、账号和服务。','shield','warm'):''}
      ${hint('支持单次任务'+(t.capabilities.structuredEvents?'、实时活动和用量':'')+'。不会读取原有对话。')}
      ${!t.detected?notice('请从原渠道安装或修复，再重新检测。'):''}
      <div class="between">${checking?step('cancelTool','取消操作'):t.identity && !data.operation?step('confirm/version','检查版本'):step('refresh','重新检测')}
      ${canChoose(t) && !checking?step('useTool',ready(t)?'选择项目或继续任务':'使用未检查的命令配置',ready(t),'arrow'):''}</div></section>
      <details class="tool-advanced"><summary>进阶设置 · 程序位置</summary><p class="path">${esc(t.path || '未检测到')}</p></details>
      <div class="guide-footer">${step('tools','更换工具')}${step('practice','免费离线练习')}</div>`
  }
  function detail(data,t,service) {
    if (!t.connected) return externalDetail(data,t)
    const own=t.source==='managed', op=data.operation
    const result=data.result?.instance===t.instance?data.result:null
    const lastError=result && !op && !['done','pending'].includes(result.state) &&
      !(t.lastCheck?.at>result.finishedAt)?result.state:null
    const current=phaseFor(data,t) || lastError || t.state
    const progress=current==='downloading'?' · <span id="toolPercent">'+(op.percent||0)+'%</span>':''
    const badge=current==='verified'?'good':op || ['missing','detected','signedOut','signedIn'].includes(current)?'':'warm'
    const button=(kind,primary=false)=>step('confirm/'+kind,controls[kind],primary)
    const check=step('check','检查版本与账号',!t.available && t.account!=='signedOut','shield')
    const canCheck=!!t.identity
    const signed=t.account==='signedIn'
    const account=signed?t.method==='apiKey'?'OpenAI API Key':'ChatGPT':t.account==='signedOut'?'尚未登录':'未检查'
    const retry=lastError && ['install','update','repair'].includes(result.action) &&
      data.releases.some(r=>r.version===result.version) && (result.action==='install'?!t.detected:!!t.detected)
    const primary=op?(op.instance===t.instance?step('cancelTool','取消操作',false,'close'):step('manage/'+op.instance,'查看进行中的操作')):
      retry?step('retryInstall','重新确认'+controls[result.action]+' '+result.version,true):
      !t.detected?(own && data.supported?button('install',true):step('refresh','重新检测')):
      !canCheck?(own?button('repair',true):step('refresh','重新检测')):
      t.account==='signedOut' && t.provider!=='loopback'?group(button('login',service!=='key' || !own),own?button('key',service==='key'):''):
      signed?group(button('verify',!t.available),t.available?step('useTool',answered(t)?'选择项目或继续任务':'用首次任务验证',true,'arrow'):check):check
    const info=[['程序',t.detected?'已找到':'未安装'],['版本',t.version?(t.version+' · '+(t.compatibility==='compatible'?'兼容':t.compatibility==='incompatible'?'不兼容':'待检查')):'未检查'],
      ['账号',account],['模型调用',t.lastCheck?label(t.lastCheck.state):'尚未验证']]
    return `<div class="guide-title"><div class="between"><h1>${esc(title(t))}</h1>${chip('本机 · '+(own?'超级精灵维护':'自行维护'))}</div>
      <p>${t.provider==='loopback'?'外部工具使用本机服务，请在原工具中管理账号。':'可连接 OpenAI 模型服务。'}Codex 负责操作文件、执行任务与维护会话。</p></div>
      <section class="panel col tool-detail"><div class="between" role="status"><h2>${esc(label(current))}${progress}</h2>${chip(t.available?'可选择':'待接入',badge)}</div>
        <p>${esc(status[current]?.[1] || status.unknown[1])}</p>
        ${current==='downloading'?'<progress id="toolProgress" aria-label="下载进度" max="100" value="'+(op.percent||0)+'"></progress>':''}
        <div class="tool-facts">${info.map(([k,v])=>`<div>${hint(k)}<strong>${esc(v)}</strong></div>`).join('')}</div>
        ${t.lastCheck?hint('最近调用 · '+formatTime(t.lastCheck.at)+' · '+(t.lastCheck.source==='task'?'已确认任务':t.lastCheck.source==='session'?'交互会话':'单独验证')):''}
        ${!op && own && t.detected && !lastError?hint(data.installed===data.releases[0].version?'已安装最新核验版 · 更新、修复与卸载见进阶设置':'有新版 '+data.releases[0].version+' · 可在进阶设置中更新'):''}
        ${!op && lastError && own && t.detected && retry?hint('现有版本 '+t.version+' 仍保留。可重新检查后继续使用。'):''}
        ${own&&!data.supported?notice('托管安装目前只支持 Apple 芯片 Mac。'):''}
        <div class="between">${!op && canCheck && (retry || t.available || t.account==='signedOut')?step('check','重新检查'):''}
          ${primary}</div></section>
      ${!op?`<details class="tool-advanced"><summary>进阶设置 · 安装、版本与模型</summary><div class="col">
        <p class="path">${esc(t.path || data.folder)}</p>
        ${own?`<div class="group">${!t.detected?select('安装版本','toolVersion',data.releases.map(v=>[v.version,v.version]),data.releases[0].version):
          (data.installed!==data.releases[0].version?button('update'):'')+button('repair')+(data.previous?button('rollback'):'')+button('uninstall')}</div>`:
          hint('外部程序由你更新，请在原工具中维护凭据。')}
        ${canCheck?`<div class="between">${field('模型名称（留空使用工具默认值）','toolModel',t.modelOverride || '',t.model || '可选','maxlength="80"')}${step('model','应用并检查')}</div>`:''}
        ${own && signed?button('logout'):''}
      </div></details>`:''}
      <div class="guide-footer">${own?step('tools','更换工具'):step('manage/'+managed,'查看独立托管版')}${rates()}</div>`
  }
  return {hub,detail,confirm,name,title,choice,selection,label,canChoose,scope,cost,ready,
    diagnostic:key=>(status[key] || status.unknown).join(' · ')}
})()
