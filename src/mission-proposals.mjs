// External requests stop at the local inbox. No model runs, workspace
// selection, policy, transfer or executable setting can travel in a request.
import { check, now } from './common.mjs'
import { trusted } from './environment-ledger.mjs'
import { safeText } from './workflows.mjs'

export function proposeMission(db,{source,key,goal,workspace=null}) {
  check(source!=='mission' && source!=='environment' && (!workspace || source==='dsh'),'无效的提议来源')
  const text=safeText(goal,'目标提议',4000)
  return db.tx(()=>{
    const event=db.emit({source,key,space:workspace,kind:'goal',title:'新目标提议 · 等待本机确认',body:text})
    if (!event) return null
    db.run('INSERT INTO mission_proposals(event) VALUES(?)',event)
    return {event}
  })
}
export const proposalInfo=(db,event)=>db.one(
  'SELECT p.*,e.space,e.source FROM mission_proposals p JOIN events e ON p.event=e.id WHERE p.event=?',event)
export const proposalList=db=>db.many(
  'SELECT p.event,e.source,e.space,e.created FROM mission_proposals p JOIN events e ON p.event=e.id '+
  'WHERE p.decided IS NULL ORDER BY p.event DESC LIMIT 100')

export function decideProposal(db,event,m,share=false) {
  trusted()
  return db.tx(()=>{
    const p=proposalInfo(db,event)
    check(p,'找不到目标提议')
    if (p.decided && p.mission && p.mission===m?.id) return
    check(!p.decided,'此提议已处理，请刷新')
    if (share) check(m && p.source==='dsh' && p.space && m.spec.scope.spaces.length===1 && m.spec.scope.spaces[0]===p.space,
      '仅限原 dsh 工作区的单项目任务可分享状态')
    check(db.run('UPDATE mission_proposals SET mission=?,decided=?,shared=? WHERE event=? AND decided IS NULL',
      m?.id ?? null,now(),Number(share===true),event).changes,'提议状态已改变')
    db.run('UPDATE events SET seen=1 WHERE id=?',event)
    return {event,mission:m?.id ?? null}
  })
}

// Only an explicit opt-in for the originating workspace reveals the phase
// and step counts. Never return a goal, prompt, answer, path, ID or error.
export function publicMissionStatus(db,space,event) {
  check(space && Number.isSafeInteger(event) && event>0,'请输入本工作区的提议编号')
  return db.read(()=>{
    const p=proposalInfo(db,event)
    check(p && p.source==='dsh' && p.space===space.id,'当前工作区没有此提议')
    if (!p.decided) return '目标提议等待本机确认，未启动规划'
    if (!p.shared || !p.mission) return '提议已处理，未开放状态'
    const m=db.one('SELECT status,revision,accepted FROM missions WHERE id=?',p.mission)
    const phase=m.accepted?'已最终验收':({draft:'草稿',planning:'正在规划',awaiting_review:'待审计划',approved:'已批准',
      running:'执行中',paused:'已暂停',cancelling:'正在取消',cancelled:'已取消',archived:'已归档',
      awaiting_acceptance:'待最终验收'})[m.status] || '待核实'
    const r=db.one("SELECT count(*) total,count(*) FILTER (WHERE status='succeeded') done FROM workflow_steps WHERE mission=? AND revision=?",
      p.mission,m.revision)
    return phase+(r.total?' · 完成 '+r.done+' / '+r.total+' 步':'')
  })
}
