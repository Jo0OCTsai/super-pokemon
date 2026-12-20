// Hand-drawn 72×72 character. Limbs, leaves, expression and props have separate poses.
(() => {
  const palettes = {
    '青柚': ['#193e38', '#277561', '#40ac76', '#77d880', '#bcf286', '#e1faad', '#ffb640', '#e26339', '#88402c'],
    '杏仁': ['#563532', '#ad4b34', '#e97844', '#ffad62', '#ffdc83', '#fff2a8', '#6bdace', '#349895', '#296068'],
    '星莓': ['#373954', '#61528c', '#8679c7', '#bea0ee', '#efd0fa', '#ffedff', '#ffb6b0', '#ec6386', '#934064'],
  }
  function brush(canvas, w, h) {
    canvas.width = w; canvas.height = h
    const c = canvas.getContext('2d')
    c.imageSmoothingEnabled = false
    function r(x, y, width, height, color) {
      c.fillStyle = color
      c.fillRect(Math.round(x), Math.round(y), Math.round(width), Math.round(height))
    }
    function dot(x, y, color) { r(x, y, 1, 1, color) }
    function ellipse(cx, cy, rx, ry, color) {
      for (let dy = -ry; dy <= ry; dy++) {
        const dx = Math.round(rx * Math.sqrt(1 - (dy / (ry + 0.28)) ** 2))
        r(cx - dx, cy + dy, dx * 2 + 1, 1, color)
      }
    }
    function polygon(points, color) {
      const ys = points.filter((_, i) => i % 2)
      for (let y = Math.min(...ys); y < Math.max(...ys); y++) {
        const intersections = []
        for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
          const a = points[i + 1], b = points[j + 1]
          if ((a > y) !== (b > y)) intersections.push(Math.round(points[i] + (points[j]-points[i]) * (y - a) / (b - a)))
        }
        intersections.sort((a, b) => a-b)
        for (let i = 0; i < intersections.length; i += 2) r(intersections[i], y, Math.max(1, intersections[i+1]-intersections[i]), 1, color)
      }
    }
    function star(x,y,s,color) {
      r(x-s,y,s*2+1,1,color); r(x,y-s,1,s*2+1,color)
      if (s >= 3) r(x-1,y-1,3,3,color)
    }
    return { c, r, dot, ellipse, polygon, star }
  }

  function creature(canvas, name = '青柚', mood = 'idle', frame = 0, look = 0) {
    const { c, r, dot, ellipse: e, polygon: p, star } = brush(canvas, 72, 72)
    const [ink, deep, shade, mint, lime, gleam, gold, coral, rust] = palettes[name] || palettes['青柚']
    const nut = name === '杏仁', berry = name === '星莓'
    const cream = '#fff8d8', tan = '#f6d59e', white = '#fffef2'
    const blink = frame % 43 === 36 || frame % 71 === 21
    const sleep = mood === 'sleep', work = mood === 'busy', wow = mood === 'waiting'
    const sad = mood === 'error', happy = mood === 'happy' || mood === 'success'
    const breath = Math.round(Math.sin(frame * 0.4))
    const jump = happy ? Math.round(Math.abs(Math.sin(frame * .48)) * 6) : 0
    const bob = (sleep ? 4 : sad ? 2 : breath) - jump
    const swing = Math.round(1.8 * Math.sin(frame * .3))
    e(36,65,20-jump,3,'#123c3223')
    e(36,65,15-jump,2,'#14342c25')
    c.save()
    c.translate(0,bob)

    // A ringed brush bobs behind the winter hood.
    if (nut) {
      c.save()
      c.translate(1,swing)
      e(18,47,14,14,ink); e(12,40,11,12,ink)
      e(17,47,12,12,deep); e(12,40,9,10,mint)
      e(12,38,7,7,lime); e(14,39,5,5,cream)
      e(14,40,3,3,shade); e(13,40,1,2,deep)
      p([4,47,8,49,17,49,19,54,11,54,7,52],mint)
      p([7,46,11,47,17,47,17,49,9,49,6,48],cream)
      c.restore()
    }
    // Little trailing scarf and two boots.
    c.save()
    c.translate(0, swing)
    p([47,45,56,44,62,40,69,40,66,46,69,49,56,52,50,51], ink)
    p([49,46,57,45,63,41,67,41,64,46,66,48,57,50,49,49], coral)
    p([52,46,58,45,64,42,65,42,61,46,55,48],gold)
    c.restore()
    for (const side of [-1,1]) {
      const x = 36 + side * 9
      const off = work ? (frame%6 > 2 ? side : -side) : happy ? 1 : -breath
      e(x,61+off,6,3,ink); e(x,60+off,5,3,ink)
      e(x,61+off,4,2,deep); r(x-3,60+off,6,2,mint); r(x-3,60+off,2,1,lime)
    }
    e(36,51,16,12,ink); e(36,51,14,10,shade)
    e(36,52,11,9,tan); e(35,51,10,8,cream)
    // Leaf-like ear fans behind the cheeks.
    function mirror(side) {
      c.save()
      if (side === 1) { c.translate(72,0); c.scale(-1,1) }
    }
    for (const side of [-1,1]) {
      mirror(side)
      c.translate(0, (sad || sleep ? 4 : 0) + (happy ? -2 : 0) + side * breath)
      if (nut) {
        // Tufted ears and a lighter inner ruff.
        p([13,9,18,12,19,9,21,14,28,21,29,30,14,31,11,25,11,18],ink)
        p([15,13,19,16,19,14,26,22,17,29,13,24,13,19],shade)
        p([15,14,22,20,24,23,16,28,14,23],lime)
        p([16,18,22,22,17,26],deep)
      } else if (berry) {
        e(19,19,10,10,ink); e(19,19,8,8,shade); e(18,18,7,7,mint)
        e(19,20,6,6,deep); e(19,21,5,5,'#ffacc7')
        p([20,48,14,44,10,39,3,38,4,44,7,48,5,48,9,54,15,55,25,53],ink)
        p([21,50,13,45,9,41,5,40,7,45,13,49,8,49,12,53,19,53],gleam)
        p([11,49,15,50,20,49,18,53,12,52],mint)
      } else {
      p([21,26,14,24,7,19,6,26,7,31,3,29,5,36,11,41,9,42,15,45,22,43,27,36], ink)
      p([22,28,14,26,9,23,9,29,12,34,6,32,9,37,15,41,13,42,17,43,23,40], deep)
      p([19,28,13,26,9,23,10,29,16,36,8,33,12,38,20,41,23,34], mint)
      p([16,27,10,24,12,28,19,32,21,31],lime)
      }
      c.restore()
    }
    // Leaf crown.
    c.save()
    c.translate(swing,Math.max(0,jump-1))
    if (nut) {
      p([32,22,32,14,36,7,42,6,44,9,39,12,37,20],ink)
      p([34,18,34,14,37,9,41,8,38,11],deep)
      p([37,12,43,8,49,8,55,11,51,15,46,17,40,16],ink)
      p([40,12,45,10,51,11,48,15,42,14],coral)
      p([41,12,45,10,50,11,45,13],gold)
    } else if (berry) {
      // One moving star on a little beaded stem.
      r(35,12,3,9,ink);r(36,13,1,8,coral)
      p([36,1,39,7,46,8,41,13,42,19,36,16,30,19,31,13,26,8,33,7],ink)
      p([36,4,38,9,43,9,39,12,40,16,36,14,32,16,33,12,29,9,34,9],'#ffbd4b')
      p([36,5,38,9,41,9,37,11,35,14,34,11,31,10,35,9],'#fff38f')
      r(35,9,2,2,white)
      star(25,9+breath,2,gold); star(46,5-breath,1,'#f6aa39')
    } else {
    p([32,24,32,16,27,10,33,10,38,17,42,13,44,15,38,23],ink)
    p([34,22,34,16,31,12,33,12,37,18,41,15,36,23],shade)
    p([35,14,28,16,21,15,16,11,14,5,19,5,23,3,29,4,34,8],ink)
    p([33,13,27,14,21,13,18,10,17,6,22,6,26,5,31,7],mint)
    p([30,9,25,7,20,8,18,6,26,5,30,6],gleam)
    p([32,13,26,10,22,9,28,13],deep)
    c.translate(0,breath)
    p([36,17,37,10,40,5,46,2,55,2,54,9,50,14,44,17],ink)
    p([38,15,39,10,42,6,47,4,53,4,52,9,48,13,43,15],shade)
    p([39,13,41,8,46,5,53,4,49,9,44,11],lime)
    r(45,6,4,1,gleam); r(43,7,2,1,gleam)
    }
    c.restore()
    // Outer hood, stepped highlights and cream mask.
    e(36,34,22,18,ink); e(36,39,23,13,ink)
    e(36,34,20,16,deep); e(36,38,21,12,shade)
    e(35,32,19,14,mint)
    e(35,28,16,9,lime)
    e(35,29,14,9,mint)
    r(23,24,4,2,gleam); r(27,22,6,2,gleam); r(33,21,5,1,gleam)
    r(20,27,2,2,lime); r(41,21,3,1,lime)
    e(36,39,19,11,deep); e(36,39,18,11,tan)
    e(36,38,18,10,cream)
    e(28,34,8,6,cream); e(44,34,8,6,cream)
    if(nut) {
      p([18,25,22,20,29,16,38,15,47,17,53,22,55,26,48,29,41,27,36,30,30,27,24,29],ink)
      p([20,24,24,20,31,17,39,17,47,19,53,25,48,27,41,25,36,28,30,25,24,27],'#a74f2f')
      p([21,24,27,19,36,17,44,19,50,23,42,22,35,25,29,22],'#d9823e')
      for (const [x,y] of [[24,23],[28,20],[33,22],[37,19],[42,21],[47,23]]) r(x,y,2,2,lime)
    } else if (berry) {
      star(36,25,4,deep); star(36,25,3,gleam);star(46,24+breath,1,gleam)
      r(35,24,2,2,white)
    } else {
      p([29,26,35,26,40,25,38,29,35,32,34,30,30,29],shade)
      p([29,25,39,24,37,28,35,30,32,28],mint)
      r(34,26,2,2,lime)
    }
    const dx = Math.max(-1, Math.min(1, Math.round(look)))
    const eyeY = sleep || sad || work ? 38 : 36
    for (const side of [-1,1]) {
      const x = 36 + 9*side + dx
      if (sleep || blink || happy) {
        const rise = happy ? -2 : 1
        r(x-3,eyeY+1,2,2,ink); r(x-1,eyeY+1+rise,3,2,ink); r(x+2,eyeY+1,2,2,ink)
        if (happy) { r(x-2,eyeY,1,1,ink); r(x+2,eyeY,1,1,ink) }
      } else {
        e(x,eyeY+1,2,3,ink); r(x-1,eyeY-2,3,7,ink)
        r(x-1,eyeY-1,2,2,white); dot(x+1,eyeY+2,shade)
        if (sad) { r(x+side,eyeY-5,3,1,ink); r(x-1,eyeY-6,2,1,ink) }
      }
      e(36+side*13,42,3,1,'#fca88a')
      dot(36+side*13-1,41,'#ffd0ac')
      if (nut) { dot(36+side*12,41,deep); dot(36+side*14,42,deep) }
      if (berry && !blink && !happy && !sleep) { r(x-1,eyeY+2,3,1,deep);dot(x,eyeY+2,lime) }
    }
    if (wow || sleep) { e(36+dx,42,1,2,ink); dot(36+dx,43,coral) }
    else if (happy) {
      e(36,42,3,3,ink); r(33,39,7,2,cream); r(34,43,5,1,coral); r(35,44,3,1,'#ffa190')
    } else if (sad) { r(34,42,4,1,ink); dot(33,43,ink); dot(38,43,ink) }
    else { r(33+dx,41,1,1,ink); r(34+dx,42,2,1,ink); dot(36+dx,41,ink); r(37+dx,42,2,1,ink); dot(39+dx,41,ink) }
    p([21,46,28,49,43,49,51,46,50,52,42,55,30,55,22,52],ink)
    p([23,48,29,50,42,50,49,48,48,51,42,53,30,53,24,51],coral)
    r(28,50,14,2,gold); r(30,50,4,1,gleam)
    e(43,52,4,4,rust); e(43,52,3,3,gold); r(42,51,2,2,cream)
    for (const side of [-1,1]) {
      mirror(side)
      const wave = (happy || wow) && side === -1
      const y = wave ? 46+swing : 53 + (work ? breath*side : 0)
      const x = wave ? 19 : 22
      e(x,y,5,6,ink); e(x,y,4,5,shade); e(x-1,y-1,3,4,mint)
      r(x-2,y-3,2,2,lime)
      c.restore()
    }
    if (work) {
      p([23,51,49,51,48,62,52,62,52,65,20,65,20,62,24,62],ink)
      r(25,52,22,10,'#839d97'); r(26,53,20,8,'#b3ccc0'); r(22,63,28,1,'#c6d6c9')
      star(36,57,2,cream)
    }
    if (wow || sad) {
      const y = 18 + breath
      e(58,y,6,7,ink); e(58,y,5,6,sad?'#eb7957':'#ffcf54')
      r(57,y-4,2,5,ink); r(57,y+2,2,2,ink)
    }
    if (sleep) {
      for (let i=0;i<2;i++) {
        const x = 53+i*6, y = 21-i*8 + breath
        r(x,y,5,1,ink); r(x,y+4,5,1,ink)
        for(let j=1;j<=3;j++) dot(x+4-j,y+j,ink)
      }
    }
    if (happy) {
      star(10,22+swing,4,'#f5aa25'); star(61,32-breath,3,gold); star(55,20+breath,2,cream)
      if (mood === 'happy') {
        c.translate(0, 2)
        p([3,14,3,10,6,8,9,10,12,8,15,10,15,14,9,20],rust)
        p([5,14,5,11,7,10,9,12,11,10,13,11,13,14,9,18],'#ff736b')
      }
    }
    c.restore()
  }
  function avatar(host, name, mode, images, reduced = false) {
    host.dataset.name = name
    host.dataset.mood = mode
    host.dataset.reduced = reduced ? 'yes' : 'no'
    let canvas = host.querySelector('canvas')
    const pose = ['idle','busy','waiting','success','error','sleep','happy'].includes(mode) ? mode : 'idle'
    const uri = name === '皮卡丘'
      ? new URL('pikachu/' + (reduced ? 'idle.png' : pose + '.gif'), document.baseURI).href
      : images?.[mode] || images?.idle
    if (uri) {
      let img = host.querySelector('img')
      if (!img) { img = document.createElement('img'); img.alt = ''; host.replaceChildren(img) }
      if (img.src !== uri) img.src = uri
      return
    }
    if (!canvas) { canvas = document.createElement('canvas'); host.replaceChildren(canvas) }
    creature(canvas, name, mode, 0)
  }
  let frame = 0
  function animate() {
    if (!document.hidden) {
      frame++
      for (const el of document.querySelectorAll('.sprite[data-reduced=no]')) {
        const canvas = el.firstElementChild
        if (canvas?.tagName === 'CANVAS') creature(canvas, el.dataset.name, el.dataset.mood, frame, Number(el.dataset.look || 0))
      }
    }
  }
  setInterval(animate, 132)
  window.SuperPokemonArt = { brush, creature, avatar }
})()
