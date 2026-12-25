// WebKit's synthetic click bypasses native hit testing. Exercise the top and
// bottom of each visible control through both the DOM and the real NSWindow.
async function verifyGuideNavigation() {
  for (const button of document.querySelectorAll('.guide-bar button[data-action]')) {
    if (!button.getClientRects().length || button.disabled) continue
    const {top,bottom,left,right}=button.getBoundingClientRect()
    const x=(left+right)/2
    for (const y of [top+1,bottom-1]) {
      if (!button.contains(document.elementFromPoint(x,y)) || !await rpc('testWebHit',{x,y}))
        throw new Error('顶部按键被遮挡 '+button.dataset.action)
    }
  }
}
