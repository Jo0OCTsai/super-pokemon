// A low-resolution orchard and river landscape. Draw once per resize, no asset requests.
(() => {
  const cache = new Map()
  function landscape(canvas, palette = '青柚') {
    const w = Math.max(270, Math.round(canvas.clientWidth / 2.25)), h = 84
    const key = [w,palette].join('-')
    if (cache.has(key)) {
      canvas.width = w; canvas.height = h
      canvas.getContext('2d').drawImage(cache.get(key),0,0)
      return
    }
    const {c,r,dot,ellipse:e,polygon:p,star} = SuperPokemonArt.brush(canvas,w,h)
    let seed = 79
    function rng(n) { seed = (seed * 16807) % 2147483647; return Math.floor(seed/2147483647*n) }
    const sky = c.createLinearGradient(0,0,0,65)
    const berry = palette === '星莓', autumn = palette === '杏仁'
    sky.addColorStop(0,berry?'#c2c4f5':autumn?'#ffc7a0':'#a1ddf3')
    sky.addColorStop(.75,berry?'#ffe7e5':autumn?'#ffeab9':'#d9f4ef')
    sky.addColorStop(1,'#fff9cd')
    r(0,0,w,h,sky)
    const sunX = Math.round(w*.59)
    e(sunX,28,14,14,'#fffeda68'); e(sunX,28,11,11,'#fffbc4')
    function cloud(x,y,k=1) {
      c.save(); c.translate(x,y); c.scale(k,k)
      p([-20,3,-20,1,-14,1,-14,-1,-10,-1,-10,-4,-8,-4,-8,-7,-4,-7,-4,-9,2,-9,2,-8,5,-8,5,-5,7,-5,7,-3,12,-3,12,-1,14,-1,14,1,19,1,19,3], '#fffef2')
      r(-11,3,26,1,'#e6f5ee'); r(5,-2,4,1,'#e6f5ee'); r(7,-1,5,2,'#e6f5ee'); r(-4,1,21,2,'#e6f5ee')
      r(-24,5,11,1,'#fffef2');r(15,6,7,1,'#fffef2')
      c.restore()
    }
    cloud(w*.49,18,1); cloud(w*.9,14,1.25); cloud(w*.68,8,.6); cloud(w*.72,31,.75)
    for(let i=0;i<5;i++) { const x=rng(w),y=rng(28)+3; r(x,y,rng(15)+6,1,'#fffef29c') }
    for (const [x,y] of [[w*.62,17],[w*.65,15],[w*.64,20]]) {
      r(x-2,y,2,1,'#558e95'); dot(x,y+1,'#558e95'); r(x+1,y,2,1,'#558e95')
    }
    function hills(y, a, b, phase, color, light) {
      for(let x=0;x<w;x++) {
        const f = (x/b)+phase
        const top = Math.round(y+Math.sin(f)*a+Math.sin(f*2.3)*a*.4+Math.sin(x/4)*1.5)
        r(x,top,1,80-top,color)
        if (Math.cos(f) < 0) r(x,top,1,1 + rng(3),light)
      }
    }
    hills(42,6,22,1,'#97cbc2','#b0dccc')
    hills(47,6,18,6,'#6caf9f','#88c6a2')
    const treeC = berry?['#44547c','#6975a7','#819ec0','#98bfd2']:autumn?['#436b52','#859e50','#dbab4d','#ffd574']:['#205b51','#348265','#55a65d','#a4d763']
    function fir(x,y,k,color,light) {
      for (let j=0;j<3;j++) {
        const dy=y-k+(j*k*.22), size=k*.21+j
        p([x,dy,x-size,dy+k*.53,x+size,dy+k*.53],color)
        p([x,dy,x-size+1,dy+k*.5,x,dy+k*.33],light)
      }
    }
    for (let x=0;x<w;x+=3+rng(6)) fir(x,55,rng(14)+7,'#459477','#65ac79')
    r(0,54,w,28,'#6cc3c0')
    for (let i=0;i<100;i++) r(rng(w),rng(9)+54,2+rng(18),1,rng(2)?'#c1ebe0':'#92d9cb')
    const sunLine = sunX-6
    for(let i=0;i<7;i++) r(sunLine+rng(9),54+i,2+rng(9),1,'#fff5bf')
    for (let x=0;x<w;x++) {
      const y= Math.round(64+3*Math.sin(x*.045+2)+1.1*Math.cos(x*.09))
      r(x,y,1,h-y,'#69b966'); r(x,y,1,4+rng(5),'#98d358'); r(x,y,1,1+rng(3),'#cce878')
    }
    function bush(x,y,k) {
      const [dark,mid,leaf,light]=treeC
      e(x,y,k+1,k-1,dark); e(x,y-2,k,k-1,mid)
      e(x-2,y-2,k-2,k-1,leaf); e(x-2,y-k+1,Math.max(2,k-4),2,light)
      for(let j=0;j<k;j++) r(x+rng(k*1.6)-k*.8,y-rng(k)+2,2,1,rng(4)?leaf:light)
    }
    function tree(x,y,k) {
      r(x-2,y-k,5,k,'#634732');r(x-1,y-k,2,k,'#9e6744')
      p([x-1,y,x-5,y+2,x+5,y+2,x+1,y-4],'#634732')
      const yy=y-k
      for(const [a,b,s] of [[0,5,13],[-9,2,10],[8,2,11],[0,-6,13],[-7,-4,8],[4,-12,9]]) bush(x+a,yy+b,s)
      for (const [a,b] of [[-14,1],[-6,-9],[5,-4],[9,4],[-4,7]]) {
        e(x+a,yy+b,2,2,'#aa4e30'); e(x+a,yy+b-1,2,1,'#f68743'); dot(x+a-1,yy+b-1,'#ffe39b')
      }
    }
    tree(w-6,65,25)
    tree(w-34,61,14)
    for (let x=w-58;x<w;x+=7) bush(x,62+rng(4),5+rng(4))
    // Oak fence and mailbox.
    const mx=w-57
    for(const yy of [60,65]) { r(mx+5,yy,w-mx,3,'#98633c'); r(mx+5,yy,w-mx,1,'#edb470') }
    for(let x=mx+10;x<w;x+=14) {
      r(x,57,4,13,'#674632'); r(x,56,3,13,'#ba7549'); r(x,56,1,12,'#fab66b'); r(x+1,55,2,1,'#fcd797')
    }
    r(mx-2,54,5,17,'#6a442d'); r(mx-1,55,2,14,'#d19256')
    r(mx-8,44,17,12,'#713e34'); r(mx-6,42,13,3,'#713e34')
    r(mx-7,45,15,9,'#bd4639');r(mx-5,43,11,2,'#fb9f53');r(mx-5,45,13,4,'#ec6545')
    r(mx-7,46,7,8,'#ff9861');r(mx-6,47,5,1,'#723930')
    r(mx+3,40,1,10,'#713e34');r(mx+4,40,5,3,'#fff5ae')
    r(mx,47,6,4,'#fff3d2');r(mx+1,48,4,1,'#d89661');r(mx+2,49,2,1,'#d89661')
    for (let i=0;i<Math.round(w*.45);i++) {
      const x=rng(w),y=68+rng(16)
      r(x,y,2+rng(5),1,rng(2)?'#508f57':'#b6dc6f')
      if (rng(7)===0) {
        r(x,y-2,1,3,'#35875b');star(x,y-3,1,['#fff6cf','#ffd059','#f88258'][rng(3)]);dot(x,y-3,'#f3af37')
      }
    }
    for(let x=w-28;x<w+5;x+=6) bush(x,84-rng(7),6+rng(5))
    for(let x=0;x<w*.13;x+=11) bush(x,80+rng(10),9)
    const save=document.createElement('canvas'); save.width=w; save.height=h
    save.getContext('2d').drawImage(canvas,0,0)
    if(cache.size>8) cache.clear()
    cache.set(key,save)
  }
  window.SuperPokemonWorld = landscape
})()
