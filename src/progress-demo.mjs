// Fixed, synthetic data for the optional order exercise in the temporary demo.
// The ordinary progress reader and production workflow provider never use it.
export const orderProjects=[
  {id:'backend',label:'订单服务',summary:'接收订单详情查询，核对请求参数。',mode:'plan',agent:'codex'},
  {id:'console',label:'运营后台',summary:'供运营人员查看订单详情。',mode:'work',agent:'dsh'},
  {id:'mobile',label:'移动端',summary:'在买家客户端查看订单详情。',mode:'work',agent:'dsh'},
]
export function orderFiles(id,version) {
  const project=orderProjects.find(p=>p.id===id)
  if (!project) return
  const data={app:project.label,method:'GET',path:'/orders/detail',field:version || id==='backend'?'orderId':'id'}
  return {'order.json':[JSON.stringify(data)]}
}
export function orderAnswer(db,a,e) {
  const project=orderProjects.find(p=>p.id===e.space)
  if (a.kind==='analysis') return '演示 · '+project.label+' 的 order.json 第 1 行，GET /orders/detail '+
    (e.space==='backend'?'要求 orderId。':'发送 id。')+'兼容期未知。'
  if (a.kind==='summary') {
    // Only use received excerpts, even in a simulation. An unrelated or
    // omitted selection must never produce the canned compatibility finding.
    const selected=db.many(`SELECT json_extract(scope,'$.source.workspace') project,content FROM handoffs
      WHERE downstream=? AND kind='summary' AND status='received'`,a.id)
    const seen=(id,pattern)=>selected.some(r=>r.project===id && pattern.test(r.content))
    return seen('backend',/\borderId\b/u) && seen('console',/\bid\b/u) && seen('mobile',/\bid\b/u)?
      '演示 · 所选摘要中服务要求 orderId，运营后台和移动端仍发送 id。建议分别调整两端，兼容期仍需确认。':
      '演示 · 三个项目的选段没有同时列出本例的参数名，无法判断兼容性。请回原步骤核实。'
  }
  if (a.kind==='review') return JSON.stringify({summary:'演示 · 本项目副本中的字段已调整为 orderId。未实际调用服务。',
    verdict:'pass',findings:[],unresolvedQuestions:[]})
  return '演示 · 已在'+project.label+'的模拟副本将 order.json 中的 id 改为 orderId，等待验收。'
}
