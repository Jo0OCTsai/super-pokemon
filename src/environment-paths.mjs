// Work roots can change in config while old environments, profiles and
// their ownership records remain. Never co-locate them with private notes.
import { join } from 'node:path'
import { check, contains, foldedPath, folder } from './common.mjs'
import { identity } from './environment-fs.mjs'

function separate(a,b) {
  const x=foldedPath(a),y=foldedPath(b)
  return !contains(x,y) && !contains(y,x)
}
function registered(db) {
  const sql=`SELECT DISTINCT json_extract(plan,'$.storage.root') AS path,
    json_extract(resources,'$.storageId') AS physical FROM environments
    WHERE json_extract(plan,'$.transport')=? AND (cleanup<>'cleaned' OR
    (json_extract(resources,'$.profileId') IS NOT NULL AND json_extract(resources,'$.profileRemoved') IS NOT 1))`
  return db.policy?db.all(sql,'runner'):db.many(sql,'local')
}

export function protectVault(store,base) {
  if (store.demo) return
  const target=join(base,'SuperPokemon')
  const roots=[store.config.workingCopyRoot ?? store.home+'-work',...registered(store).map(r=>r.path)]
  check(roots.every(root=>typeof root==='string' && separate(root,target)),
    '笔记库与受管工作副本或专用历史目录重叠，请选择独立位置')
}

export function checkWorkRoot(db,root,source) {
  check(typeof root==='string','受管根目录应为独立的绝对路径')
  if (!db.policy) {
    if (db.config.vault) {
      const target=join(folder(db.config.vault),'SuperPokemon')
      check(separate(target,root) && separate(target,source),'来源或受管根目录与外部笔记库重叠，请选择独立路径')
    }
    check(db.spaces().every(s=>s.kind!=='local' || separate(s.root,root)),
      '受管根目录与已登记的本机工作区重叠，请指定独立路径')
  }
  for (const row of registered(db)) {
    check(separate(row.path,source) && (row.path===root || separate(row.path,root)),
      '与现有工作副本的受管根目录重叠，请指定独立路径')
    if (row.path===root && row.physical)
      check(identity(root)===row.physical,'存储根目录已被替换，请先核实原有工作副本')
  }
}
