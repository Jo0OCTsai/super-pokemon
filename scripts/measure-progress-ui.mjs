// Observe the real WKWebView. Only a disposable copy gets the timing probes.
// No fixtures, measurements or extra bridge actions ship with the application.
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { attachDesktop } from '../src/desktop.mjs'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'

function observeHome(launch) {
  const observer=new MutationObserver(()=>{
    const ready=document.querySelector('.p-home-item')
    if (!ready?.getBoundingClientRect().height) return
    window.homeMeasurement={launchToHome:Date.now()-launch,navigationToHome:Math.round(performance.now())}
    observer.disconnect()
  })
  observer.observe(document.getElementById('page'),{childList:true,subtree:true})
}
async function exercise(span,total) {
  try {
    const measure=window.homeMeasurement || {}
    const wait=async fn=>{
      const until=performance.now()+10000
      while (!fn()) {
        if (performance.now()>until) throw Error('未显示指定的进展记录')
        await rpc('testDelay',{ms:10})
      }
    }
    await wait(()=>window.homeMeasurement)
    Object.assign(measure,window.homeMeasurement)
    const click=async (key,expect)=>{
      const old=document.querySelector('#pOverview')
      const el=document.querySelector('[data-action="progress/'+key+'"]')
      if (!el || el.disabled) throw Error('找不到控件 '+key)
      const t=performance.now()
      el.click()
      await wait(()=>{
        const panel=document.querySelector('#pOverview')
        return panel && panel!==old && panel.getBoundingClientRect().width && expect()
      })
      return Math.round(performance.now()-t)
    }
    const rows=()=>document.querySelectorAll('.p-record').length
    measure.firstPage=await click('view',()=>rows()===18)
    measure.next=await click('next',()=>rows()===18)
    measure.current=await click('current/all',()=>rows()===18)
    const filters=[]
    for (let i=0;i<6;i++) for (const filter of ['verify','blocked','confirm','all']) {
      filters.push(await click('filter/'+filter,()=>rows() && document.querySelector('#pFilter').value===filter))
    }
    filters.sort((a,b)=>a-b)
    measure.filters={n:filters.length,median:filters[12],p95:filters[22],max:filters.at(-1)}
    await click('period',()=>rows()===18)
    const period=document.querySelector('#pPeriod')
    period.value='custom'
    period.dispatchEvent(new Event('change',{bubbles:true}))
    await wait(()=>document.querySelector('[data-action="progress/dates"]'))
    document.querySelector('#pFrom').value=span.from
    document.querySelector('#pTo').value=span.to
    measure.wide=await click('dates',()=>rows()===18 && document.querySelector('.p-pager').innerText.includes(String(total)))
    measure.widePage=await click('next',()=>rows()===18 && document.querySelector('.p-pager').innerText.includes('19 – 36'))
    measure.rows=rows()
    if (document.querySelector('#page').scrollWidth>document.querySelector('#page').clientWidth+1) throw Error('进展页横向溢出')
    // In --test, this operation writes only to the disposable test folder.
    if (!await rpc('saveProgressReport',{text:JSON.stringify(measure),confirmed:true})) throw Error('计时结果写入失败')
    await rpc('testDone')
  } catch (e) {await rpc('testDone',{error:e.message+' '+e.stack})}
}
export async function measureWindow(db,dir,span,total) {
  const exe=buildNative(),testDir=join(dir,'timings'),web=join(dir,'web'),binary=join(dir,'host')
  mkdirSync(testDir)
  mkdirSync(join(dir,'scripts'))
  cpSync(join(root,'web'),web,{recursive:true})
  writeFileSync(join(dir,'scripts','ui-suite.js'),'void ('+exercise.toString()+')('+JSON.stringify(span)+','+total+')')
  writeFileSync(binary,'#!/bin/sh\nexec "'+exe+'" --bridge "'+web+'" --show --test "'+testDir+'"\n',{mode:0o700})
  db.set('onboarding','completed')
  const html=readFileSync(join(web,'index.html'),'utf8')
  writeFileSync(join(web,'index.html'),html.replace('<script src="app.js">','<script src="timing.js"></script><script src="app.js">'))
  let timer,desk
  try {
    writeFileSync(join(web,'timing.js'),'('+observeHome.toString()+')('+Date.now()+')')
    await new Promise((resolve,reject)=>{
      const done=code=>code===0?resolve():reject(Error('实窗计时未完成 '+code))
      desk=attachDesktop(db,{binary,show:true,testDir,onAction:()=>desk.update(),onExit:done,onQuit:()=>done(1)})
      timer=setTimeout(()=>reject(Error('实窗计时超时')),60000)
    })
    const m=JSON.parse(readFileSync(join(testDir,'progress-test.md'),'utf8'))
    assert.ok(m.launchToHome>0 && m.launchToHome<10000 && m.filters.p95<1000 && m.rows===18)
    return m
  } finally {clearTimeout(timer);desk?.close()}
}
