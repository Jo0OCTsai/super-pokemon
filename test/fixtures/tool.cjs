// Synthetic stdio peer. Only test directories created by the harness may be used.
const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline')
const root=path.dirname(process.argv[1])
const log=name=>fs.appendFileSync(path.join(root,'calls'),name+'\n')
const read=()=>JSON.parse(fs.readFileSync(path.join(root,'fixture'),'utf8'))
const args=process.argv.slice(2)
const send=data=>process.stdout.write(JSON.stringify(data)+'\n')
const mode=read()
const cwd=process.cwd()
if (mode.managed && !args.includes('--version') &&
    (!args.includes('cli_auth_credentials_store="keyring"') || process.env.CODEX_HOME!==mode.profile ||
    process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY)) process.exit(45)
if (args.includes('--version')) {
  log('version')
  console.log('codex-cli '+(mode.version || '0.180.0'))
} else if (args.includes('exec')) {
  let input=''
  process.stdin.on('data',buf=>{input+=buf})
  process.stdin.on('end',()=>{
    if (!args.includes('--ephemeral') || !args.includes('--json') || !args.includes('read-only')) process.exit(50)
    if(input.startsWith('Reply only with OK')) {
      if (cwd===mode.project || args.indexOf('--no-subagents')<=args.indexOf('exec') ||
          !args.includes('features.shell_tool=false') || !args.includes('project_doc_max_bytes=0')) process.exit(52)
      log('probe')
    } else if (input.includes('检查天气') && cwd===mode.project) log('task')
    else process.exit(53)
    send({type:'thread.started',thread_id:'fixture-thread'})
    send({type:'turn.started'})
    if(mode.failure) {
      send({type:'turn.failed',error:{message:mode.failure+' sk-thisisatestsecretvalue'}})
      process.exitCode=1
    } else {
      send({type:'item.completed',item:{type:'agent_message',phase:'final_answer',id:'answer',text:'OK'}})
      send({type:'turn.completed'})
    }
  })
} else if(args.includes('app-server')) {
  const events=readline.createInterface({input:process.stdin})
  const thread={id:'demo-thread',cwd,ephemeral:false,status:{type:'idle'}}
  events.on('line',line=>{
    const {method,params,id}=JSON.parse(line)
    const reply=result=>send({result,id})
    log(method)
    switch(method) {
      case 'initialize':return reply({userAgent:'codex_cli_rs/0.180.0 (test)'})
      case 'initialized':return
      case 'config/read':return reply({config:{...mode.config,model:args.find(a=>a.startsWith('model="'))?.slice(7,-1) || mode.model || null,
        model_provider:mode.provider || null,cli_auth_credentials_store:'keyring'}})
      case 'account/read': {
        if (params.refreshToken!==false) process.exit(51)
        if (mode.accountError) return send({id,error:{code:-32603,message:mode.accountError+' sk-thisisatestsecretvalue'}})
        if (mode.broken) return reply({})
        const actor=read().actor
        return reply({account:actor?actor==='key'?{type:'apiKey'}:{type:'chatgpt',email:actor+'@private.example'}:null,
          userId:actor || null,requiresOpenaiAuth:true})
      }
      case 'account/login/start':
        if (params.type==='apiKey') {
          if (params.apiKey!=='sk-thisisatestsecretvalue') process.exit(54)
          fs.writeFileSync(path.join(root,'fixture'),JSON.stringify({...mode,actor:'key'}))
          return reply({type:'apiKey'})
        }
        reply({type:'chatgpt',loginId:'pending',authUrl:'https://auth.openai.com/oauth/authorize?response_type=code&client_id=test&state=private_oauth_value&code_challenge=x&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback'})
        send({method:'account/login/completed',params:{loginId:'expired',success:true}})
        if(mode.login) setTimeout(()=>{
          fs.writeFileSync(path.join(root,'fixture'),JSON.stringify({...mode,actor:'tester'}))
          send({method:'account/login/completed',params:{loginId:'pending',success:true}})
        },80)
        return
      case 'account/login/cancel':
        if(params.loginId!=='pending') process.exit(55)
        return reply({status:'canceled'})
      case 'account/logout':
        fs.writeFileSync(path.join(root,'fixture'),JSON.stringify({...mode,actor:null}))
        return reply({})
      case 'thread/read': return reply({thread})
      case 'thread/start':case 'thread/resume':return reply({thread,cwd,modelProvider:mode.actualProvider || 'openai',model:mode.actualModel || mode.model,
        sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'on-request',approvalsReviewer:'user'})
      case 'turn/start':
        reply({turn:{id:'turn',status:'inProgress'}})
        if (mode.failure) return send({method:'turn/completed',params:{threadId:thread.id,
          turn:{id:'turn',status:'failed',error:{message:mode.failure+' sk-thisisatestsecretvalue'}}}})
        send({method:'item/completed',params:{threadId:thread.id,turnId:'turn',item:{id:'final',type:'agentMessage',phase:'final_answer',text:'OK'}}})
        return send({method:'turn/completed',params:{threadId:thread.id,turn:{id:'turn',status:'completed'}}})
      default:process.exit(56)
    }
  })
} else process.exit(57)
