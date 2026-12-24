import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { linkSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { fixture } from './fixture.mjs'
import { submit, approve, claim, beginDispatch, settle } from '../src/jobs.mjs'
import { perform } from '../src/app.mjs'
import { claimsIn } from '../src/evidence.mjs'
import { recall, contextFor, noteDir } from '../src/memory.mjs'
import { assessRules } from '../src/router.mjs'

const first='帮我检查移动端图片缓存和加载逻辑。'
const second='图片去重有哪些边界条件？'
const answer='结论：图片缓存键使用 image.id。依据 `ImageLoader.swift:2-3`。\n验证：所有测试通过。\nSUPER_POKEMON_NOTE {"kind":"knowledge","body":"图片缓存键使用 image.id"}'
const code='// image\nfunc key(_ image: Image) -> String {\n    image.id\n}\n'
function scenario(t,files={},output=answer) {
  const f=fixture(t), {local,store}=f
  const mobile=local('mobile',{label:'移动端',keywords:'图片、缓存',mode:'plan',personal:false},{'ImageLoader.swift':code,...files})
  local('admin',{label:'运营后台',keywords:'订单'})
  const path=join(mobile.root,'ImageLoader.swift')
  const go=text=>{
    const {id}=submit(store,{prompt:first,space:'mobile',agent:'pi'})
    approve(store,id)
    const j=claim(store)
    assert.ok(beginDispatch(store,j,contextFor(store,mobile,j.prompt).sources))
    settle(store,id,'succeeded',text)
    return id
  }
  const id=go(output)
  const call=(act,data={})=>perform(store,act,{id,...data})
  const view=(index=0)=>call('jobEvidence',{index})
  const save=(seen=view())=>call('projectKnowledge',{confirm:true,body:'图片去重采用 image.id 作为缓存键',candidate:1,evidence:{index:0,proof:seen.proof}})
  return {...f,id,path,mobile,go,call,view,save}
}
test('M3 依据 · 识别完整相对路径、中文行段、带空格文件和绝对路径，拒绝截取危险路径尾部',()=>{
  const rows=claimsIn('相关依据：\nSources/Image.swift\nloadImage()\n第 86 至 112 行\n`核心 目录/工具.ts`#L7-L22\n/root/lib/util.go:9:4','/root')
  assert.deepEqual(rows.map(c=>[c.path,c.start,c.end]),[['Sources/Image.swift',86,112],['核心 目录/工具.ts',7,22],['lib/util.go',9,9]])
  for (const raw of ['../x.js','/tmp/else/x.js','file:///tmp/x.js','https://example.com/x.js','foo/../../x.js','.ssh/config.js','.env.js','.hidden/x.js','private.key','Token.txt','node_modules/a.js','lib.js:7-2','main.go:0']) {
    assert.ok(!claimsIn(raw,'/root').some(r=>r.path),raw)
  }
  assert.equal(claimsIn(Array.from({length:50},(_,i)=>'path'+i+'.ts').join(' '),'/root').length,12)
})
test('M3 连续任务 · 反馈、候选、已确认、来源、修订、归档、其他项目及关闭个人上下文',t=>{
  const {store,id,mobile,call,view,save,note}=scenario(t)
  const result=call('job')
  assert.equal(result.review.claims.length,1)
  assert.deepEqual(result.review.events,[])
  assert.ok(!JSON.stringify(result.review).includes('所有测试通过'))
  assert.equal(result.review.notes[0].status,'pending')
  const original=view()
  assert.equal(original.changed,false)
  assert.equal(original.lines.join('\n')+'\n',code)
  assert.ok(original.proof)
  const route=()=>assessRules(store,second).route
  const recallNow=()=>recall(store,'mobile',second).filter(n=>n.id)
  assert.equal(route().space,'mobile')
  assert.doesNotMatch(route().reason,/已认可|已确认/)
  assert.deepEqual(recallNow(),[])
  call('feedback',{value:'useful'})
  assert.match(route().reason,/已认可/)
  assert.deepEqual(recallNow(),[])
  assert.throws(()=>save({proof:'bad'}),/重新打开/)
  assert.throws(()=>call('review',{decision:'save',scope:'personal'}),/原项目/)
  const n=save(original)
  assert.equal(n.status,'saved')
  assert.match(route().reason,/已确认的项目知识/)
  assert.equal(call('getNote',{id:n.id}).evidence.path,'ImageLoader.swift')
  assert.equal(call('getNote',{id:n.id}).job,id)
  note('personal','图片去重的偏好')
  note('admin','图片去重的后台约束','knowledge')
  assert.equal(recallNow().length,1)
  assert.equal(recallNow()[0].id,n.id)
  assert.doesNotMatch(JSON.stringify(contextFor(store,mobile,second).payload),/后台|偏好|ImageLoader|proof/)
  assert.doesNotMatch(JSON.stringify(recall(store,'admin',second)),/image\.id/)
  const batch=call('projectRecommend',{spaces:['mobile','admin'],prompt:second})
  assert.doesNotMatch(JSON.stringify(batch),/已认可|已确认/)
  assert.throws(()=>call('review',{id:n.id,decision:'edit',confirm:true,body:'新事实',previous:'不匹配'}),/变更/)
  const changed=call('review',{id:n.id,decision:'edit',confirm:true,body:'图片去重的键为 image.id，空值需复核',previous:n.body})
  assert.equal(recallNow()[0].text,changed.body)
  call('review',{id:n.id,decision:'archive'})
  assert.deepEqual(recallNow(),[])
  assert.doesNotMatch(route().reason,/已确认/)
  assert.match(route().reason,/已认可/)
  call('feedback',{value:'revise'})
  assert.doesNotMatch(route().reason,/已认可/)
})
test('M3 依据 · 文件变化、替换与项目搬迁，阻止旧的核对记录保存和已过期知识召回',t=>{
  const {store,call,mobile,path,view,save}=scenario(t)
  const before=view()
  writeFileSync(path,code+'// 与任务结束时不同\n')
  assert.equal(view().changed,true)
  assert.throws(()=>save(before),/重新打开/)
  const n=save()
  assert.equal(recall(store,'mobile',second)[0].id,n.id)
  writeFileSync(path,code)
  assert.equal(recall(store,'mobile',second).length,0)
  assert.ok(call('getNote',{id:n.id}).evidence.stale)
  assert.equal(contextFor(store,mobile,second).skipped[0].id,n.id)
  assert.doesNotMatch(assessRules(store,second).route.reason,/已确认/)
  renameSync(path,path+'.old')
  assert.match(view().unavailable,/删除/)
  writeFileSync(path,code)
  assert.match(view().unavailable,/替换/)
  renameSync(mobile.root,mobile.root+'-old')
  mkdirSync(mobile.root)
  writeFileSync(path,code)
  assert.match(view().unavailable,/目录/)
})
test('M3 依据 · 限制读取窗口、大小和敏感内容，不接受任意路径、软硬链接或越界行号',t=>{
  const {root,store,path,mobile,go,view,call}=scenario(t)
  const probe=raw=>perform(store,'jobEvidence',{id:go('`'+raw+'`'),index:0})
  const bad=['outside.md','folder/file.md','hard.md','big.md','binary.md','keys.txt','ImageLoader.swift:3-99','ImageLoader.swift:0']
  const other=join(root,'file.md')
  writeFileSync(other,'不应读取')
  symlinkSync(other,join(mobile.root,bad[0]))
  symlinkSync(root,join(mobile.root,'folder'))
  linkSync(other,join(mobile.root,bad[2]))
  for (const [i,text] of ['x'.repeat(524289),'\0','password=example'].entries()) writeFileSync(join(mobile.root,bad[3+i]),text)
  for (const raw of bad) assert.ok(probe(raw).unavailable,raw)
  assert.ok(view(-1).unavailable)
  assert.equal(call('jobEvidence',{path:'outside.md',index:0}).path,'ImageLoader.swift')
  writeFileSync(path,'x\n'.repeat(500))
  const result=probe('ImageLoader.swift:1-500')
  assert.equal(result.lines.length,80)
  assert.equal(result.proof,null)
  rmSync(path)
  symlinkSync(other,path)
  assert.ok(view().unavailable)
})
test('M3 知识 · 未确认、来源错配、删除和撤销候选都不会误用旧内容',t=>{
  const {id,store,call,go,save}=scenario(t)
  assert.throws(()=>call('projectKnowledge',{candidate:1,body:'一条知识'}),/明确确认/)
  assert.throws(()=>call('note',{job:id,kind:'knowledge',body:'越界',scope:'admin',save:true}),/原项目/)
  assert.throws(()=>call('projectKnowledge',{id:go('另一个回答'),candidate:1,confirm:true,body:'越界'}),/所属项目/)
  const n=save()
  const path=join(noteDir(store,n.scope),'知识-'+n.id+'.md')
  call('review',{id:n.id,decision:'delete',previous:n.body,confirm:true})
  assert.throws(()=>rmSync(path),{code:'ENOENT'})
  const another=go(answer)
  const candidate=perform(store,'job',{id:another}).review.notes[0]
  assert.notEqual(candidate.id,n.id)
  call('review',{id:candidate.id,decision:'reject'})
  assert.deepEqual(recall(store,'mobile',second),[])
})

test('M3 再核对 · 未标行号的回答只关联已显示的前一段，重新确认不能换来源或复用旧窗口',t=>{
  const {store,call,view,path}=scenario(t,{'ImageLoader.swift':code+'// extra\n'.repeat(60)},'核对 `ImageLoader.swift` 和 `ImageLoader.swift:2`')
  const first=view(0)
  assert.equal(first.lines.length,30)
  assert.equal(first.end,30)
  const n=call('projectKnowledge',{confirm:true,body:'图片去重使用 image.id',evidence:{index:0,proof:first.proof}})
  assert.equal(call('getNote',{id:n.id}).evidence.end,30)
  writeFileSync(path,code+'// moved\n')
  const recheck=(window,options)=>call('review',{id:n.id,decision:'recheck',previous:n.body,confirm:true,
    evidence:{index:window.index,proof:window.proof},...options})
  assert.throws(()=>recheck(first),/重新打开/)
  assert.throws(()=>recheck(view(1)),/原始依据/)
  assert.throws(()=>recheck(view(0),{previous:'已被修改'}),/当前知识/)
  assert.throws(()=>recheck(view(0),{confirm:false}),/当前知识/)
  assert.deepEqual(recall(store,'mobile',second),[])
  recheck(view(0))
  assert.equal(call('getNote',{id:n.id}).evidence.end,5)
  assert.equal(recall(store,'mobile',second)[0].id,n.id)
  assert.throws(()=>recheck(view(0)),/原始依据/)
  assert.equal(store.one('SELECT count(*) n FROM notes').n,1)
})
test('M3 召回 · 单凭通用动词不能关联以前的任务知识',t=>{
  const {store,call}=scenario(t)
  call('projectKnowledge',{confirm:true,candidate:1,body:'检查图片缓存模块的逻辑，主要使用 image.id。'})
  assert.deepEqual(recall(store,'mobile','帮我检查这个项目的代码。'),[])
  assert.equal(recall(store,'mobile','其他图片是否也使用缓存？').length,1)
})

test('M3 派发清单 · 整组摘录与原摘要一致才可重现，授权收回、笔记编辑、目录变更一律不回显',t=>{
  const {store,call,save,go,path}=scenario(t)
  const n=save()
  const id=go('本次没有额外路径。')
  const check=()=>call('jobMaterials',{id})
  assert.deepEqual(check().items.map(i=>i.text),[n.body])
  assert.doesNotMatch(store.job(id).inputs,/image\.id/)
  store.run('UPDATE spaces SET personal=1 WHERE id=?','mobile')
  assert.ok(check().unavailable)
  store.run('UPDATE spaces SET personal=0 WHERE id=?','mobile')
  assert.equal(check().items.length,1)
  call('review',{id:n.id,decision:'edit',confirm:true,body:'图片缓存采用其他规则',previous:n.body})
  assert.ok(check().unavailable)
  assert.doesNotMatch(JSON.stringify(check()),/图片|image|其他规则/)
  call('review',{id:n.id,decision:'edit',confirm:true,body:n.body,previous:'图片缓存采用其他规则'})
  assert.equal(check().items.length,1)
  writeFileSync(path,code+'// 新版本')
  assert.ok(check().unavailable)
})

test('M3 文件 · 中文 Markdown 引用、CRLF 与敏感配置，核对范围以真实行号为准',t=>{
  const lines=['说明','入口','实际调用','下一步']
  const body='见 **\x60设计 说明.md:2-3\x60**，还有 **src.ts:2**。'
  const {view,call,go}=scenario(t,{'设计 说明.md':lines.join('\r\n')+'\r\n','src.ts':'ok\r\npassword=example\r\n'},body)
  const shown=view()
  assert.equal(shown.path,'设计 说明.md')
  assert.equal(shown.start,2)
  assert.equal(shown.end,3)
  assert.deepEqual(shown.lines,lines)
  assert.ok(shown.proof)
  assert.ok(view(1).unavailable)
  for (const path of ['data/accounts.json','profiles.yaml','KeyChain.txt','/elsewhere/**src.ts**','../**src.ts**']) {
    const job=call('job',{id:go(path)})
    assert.ok(job.review.claims.every(c=>!c.path),path)
  }
})
