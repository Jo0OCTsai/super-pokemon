// One authenticated fixture connection on stdin/stdout. No network listener.
// Only the exact generated probe command is allowed, never an incoming task.
import ssh2 from 'ssh2'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Duplex } from 'node:stream'

const dir = process.argv[2]
const file = id => readFileSync(join(dir,id))
const key = ssh2.utils.parseKey(file('client.pub'))
const expected = file('expected').toString()
const env = { PATH:dir+':/usr/bin:/bin', HOME:dir }
if (process.argv[3]) env.DOCKER_HOST = process.argv[3]
const srv = new ssh2.Server({ hostKeys:[file('host')] }, client=>{
  client.on('authentication', ctx=>{
    if(ctx.method === 'publickey' && ctx.username==='super-pokemon-test' && ctx.key.algo===key.type &&
      key.getPublicSSH().equals(ctx.key.data) && (!ctx.signature || key.verify(ctx.blob,ctx.signature,ctx.hashAlgo)===true)) ctx.accept()
    else ctx.reject()
  })
  client.on('ready',()=>client.once('session',accept=>{
    accept().once('exec',(accept,reject,info)=>{
      if(info.command!==expected) return reject()
      const channel=accept()
      const child=spawn('/bin/sh',['-c',expected],{cwd:dir, env})
      child.stdin.on('error',()=>{})
      channel.pipe(child.stdin)
      child.stdout.pipe(channel,{end:false})
      child.stderr.pipe(channel.stderr,{end:false})
      child.once('close',code=>{ channel.exit(code);channel.end() })
    })
  }))
})
srv.injectSocket(Duplex.from({readable:process.stdin,writable:process.stdout}))
