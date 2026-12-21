// Shared pixel brush for canvas scenes, plus the sprite image resolver.
(() => {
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

  function avatar(host, name, mode, images, reduced = false) {
    host.dataset.name = name
    host.dataset.mood = mode
    const pose = ['idle','busy','waiting','success','error','sleep','happy'].includes(mode) ? mode : 'idle'
    const uri = name === '皮卡丘'
      ? new URL('pikachu/' + (reduced ? 'idle.png' : pose + '.gif'), document.baseURI).href
      : images?.[mode] || images?.idle
    if (!uri) return
    let img = host.querySelector('img')
    if (!img) { img = document.createElement('img'); img.alt = ''; host.replaceChildren(img) }
    if (img.src !== uri) img.src = uri
  }
  window.SuperPokemonArt = { brush, avatar }
})()
