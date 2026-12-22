import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
export function git(root,...args) {
  return execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false',...args],
    {cwd:root,env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},
      encoding:'utf8',stdio:['ignore','pipe','pipe']}).trimEnd()
}
export function project(t,options={},format='sha1') {
  const f=fixture(t)
  const space=f.local('api',{root:join(f.root,'后端 API [test]'),mode:'work',...options},
    {'README.md':'# Version 1\n','login.js':'export const enabled = false\n','old.txt':'rename me\n','remove.txt':'to delete\n'})
  const root=space.root
  const run=(...args)=>git(root,...args)
  const write=(name,text)=>writeFileSync(join(root,name),text)
  run('init','-q','-b','main','--object-format='+format)
  run('add','.')
  run('commit','-qm','initial')
  const first=run('rev-parse','HEAD')
  return {...f,space,run,write,first,source:root}
}

export async function seedHistory(store,count) {
  if (!store.demo) throw new Error('只允许在临时演示库生成历史记录')
  const {registerEnvironment,operation,updateEnvironment}=await import('../src/environment-ledger.mjs')
  const {previewDemo}=await import('../src/environment-demo.mjs')
  const {randomUUID}=await import('node:crypto')
  const {plan}=previewDemo(store,store.requireSpace('stream'),{agent:'codex',mode:'worktree'},[])
  return store.tx(()=>Array.from({length:count},()=>{
    const id=randomUUID()
    const {row}=registerEnvironment(store,{id,key:randomUUID(),plan})
    operation(store,id,'create',row.intent,'done')
    operation(store,id,'cleanup',randomUUID(),'done')
    updateEnvironment(store,id,{phase:'cleaned',cleanup:'cleaned',physical:'demo-'+id,
      resources:{copyId:'demo-'+id,copyRemoved:true,simulated:true}})
    return id
  }))
}
