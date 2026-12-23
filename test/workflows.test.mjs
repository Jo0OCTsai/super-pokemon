import test from 'node:test'
import assert from 'node:assert/strict'
import { missionSpec, workflow, parseDocument, validateDocument, differences } from '../src/workflows.mjs'

const spec=missionSpec({goal:'实现批量归档',scope:{spaces:['todo'],agents:['codex','claude','test']},acceptance:['单测与审查通过']})
function action(id,kind='analysis',dependsOn=[],inputs=[]) {
  return {id,kind,title:id,prompt:'请执行 '+id,acceptance:['说明依据'],agent:kind==='test'?'test':'codex',workspace:'todo',dependsOn,inputs}
}
const data={title:'协作',summary:'先开发，再测试和审查',steps:[
  action('design'),action('implement','implementation',['design'],[{from:'design',type:'summary'}]),
  action('verify','test',['implement'],[{from:'implement',type:'patch'}]),
  action('review','review',['implement'],[{from:'implement',type:'patch'}]),
  action('report','summary',['verify','review'],[{from:'review',type:'review'},{from:'verify',type:'evidence'}]),
]}
test('工作流文件严格解析，拒绝重复字段、深层对象与控制字符',()=>{
  const doc=validateDocument(JSON.stringify({...spec,workflow:data}))
  assert.deepEqual(validateDocument(doc),doc)
  for (const invalid of ['{}{}','{} //','{"steps":1, "steps":2}','{"steps": [{"a":"A","\\u0061":"B"}]}',
    '['.repeat(20)+']'.repeat(20)]) assert.throws(()=>parseDocument(invalid))
  assert.deepEqual(parseDocument('{"title":"(\\\"a\\\"):x","children":[{"a":5},{"a":7}]}'),{title:'("a"):x',children:[{a:5},{a:7}]})
  for (const goal of [' ','1'.repeat(4001),'hi\0','hi\u202e','a\ud800','密码=12345678']) assert.throws(()=>missionSpec({...spec,goal}))
})
test('多前置依赖、分叉汇合和明确决策，不依赖数组顺序',()=>{
  const plan=workflow({...data,steps:[...data.steps].reverse()},spec)
  assert.deepEqual(plan.steps[0].dependsOn,['verify','review'])
  const decision={id:'pick',kind:'approval',title:'继续',dependsOn:[],choices:['A','B'],prompt:'选择方案',acceptance:['明确决策']}
  const branch={...action('a','implementation',['pick']),when:{step:'pick',choice:'A'}}
  assert.doesNotThrow(()=>workflow({...data,steps:[branch,decision]},spec))
  branch.when.choice='C'
  assert.throws(()=>workflow({...data,steps:[branch,decision]},spec),/决策/)
})
test('拒绝重复、越权、循环、错误类型、任意命令和权限注入',()=>{
  for (const mutate of [s=>s.push(s[0]),s=>s[0].dependsOn=['design'],s=>s[0].dependsOn=['report'],s=>s[4].dependsOn.push('verify'),
    s=>s[4].dependsOn.push('no'),s=>s[2].inputs.push(s[2].inputs[0]),s=>s[3].inputs[0].from='design',
    s=>s[3].rework='design',s=>s[1].inputs[0].type='patch',s=>s[4].inputs[1].type='review',s=>s[4].inputs[1].type='turn',
    s=>s[1].id='constructor',s=>s[2].expect=2,s=>s[2].interactive=true,s=>s[1].timeout=86401,
    s=>s[0].workspace='other',s=>s[2].agent='pi',s=>s[1].copy='docker',s=>s[2].prompt='Bearer abcdef123456',
    s=>s[1].when={expression:'true'},s=>s[3].dependsOn=null,
    ...['command','args','mount','env','permission','host','node','bin','secrets','agentMode','__proto__'].map(key=>s=>Object.defineProperty(s[0],key,{value:true,enumerable:true})),
  ]) {
    const d=structuredClone(data)
    mutate(d.steps)
    assert.throws(()=>workflow(d,spec),undefined,String(mutate))
  }
  for (const field of [{base:'HEAD'},{reports:['report.xml']},{interactive:true}])
    assert.throws(()=>workflow({...data,steps:[{...data.steps[0],...field}]},spec,{model:true}))
  for (const limits of [{steps:65},{parallel:9},{seconds:-1},{reworks:5},{tokens:0},{attempts:0},{timeout:1.2},{infinite:true},[]])
    assert.throws(()=>missionSpec({...spec,limits}))
  assert.throws(()=>workflow(data,missionSpec({...spec,limits:{steps:3}})))
})
test('审查只采用同份代码的测试记录和附件，跨方案对照由汇总步骤处理',()=>{
  for (const input of [{type:'evidence'},{type:'report',report:'results.json'}]) {
    const dev=action('a','implementation'),other=action('b','implementation')
    const verify={...action('verify','test',['a'],[{from:'a',type:'patch'}]),reports:['results.json']}
    const inspect=(id,kind='review')=>action('inspect',kind,[id,'verify'],[{from:'verify',...input},{from:id,type:'patch'}])
    const plan=(id,kind)=>({...data,steps:[inspect(id,kind),verify,other,dev]})
    assert.doesNotThrow(()=>workflow(plan('a'),spec))
    assert.throws(()=>workflow(plan('b'),spec),/同一成果/)
    assert.doesNotThrow(()=>workflow(plan('b','summary'),spec))
    assert.throws(()=>workflow({...data,steps:[dev,inspect('a'),{...verify,inputs:[]}]},spec),/同一成果/)
  }
})
test('修订按变化传递失效，无关的分支与重排可以保留',()=>{
  const prev={spec,workflow:workflow(data,spec),targets:{}}
  const next=structuredClone(prev)
  next.workflow.steps.reverse()
  assert.deepEqual(differences(prev,next).affected,[])
  next.targets.review={stamp:'changed'}
  assert.deepEqual(differences(prev,next).affected,['review','report'])
  next.spec.goal='调整要求'
  assert.equal(differences(prev,next).affected.length,5)
})
