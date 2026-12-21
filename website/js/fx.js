// Hintergrund-Effekt: schwebende, verbundene Leuchtpartikel (wie in der App)
// – weichen der Maus aus, driften beim Scrollen leicht mit, pausieren im Hintergrund-Tab.

export function initFx(cv, { reduce = false } = {}) {
  if (!cv || !cv.getContext) return;
  const g = cv.getContext('2d');
  if (!g) return;

  let W = 0, H = 0, dpr = 1, raf = 0, rgb = '', sprite = null;
  let parts = [];
  let lastScroll = scrollY, scrollShift = 0;
  const mouse = { x: -9999, y: -9999 };

  const readRgb = () =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '139,92,246';

  // Vorgerenderter Leuchtpunkt – deutlich schneller als shadowBlur pro Partikel
  function makeSprite() {
    const R = 32;
    const s = document.createElement('canvas');
    s.width = s.height = R * 2;
    const c = s.getContext('2d');
    const gr = c.createRadialGradient(R, R, 0, R, R, R);
    gr.addColorStop(0, `rgba(${rgb},1)`);
    gr.addColorStop(0.2, `rgba(${rgb},1)`);
    gr.addColorStop(0.3, `rgba(${rgb},.35)`);
    gr.addColorStop(0.6, `rgba(${rgb},.08)`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = gr;
    c.fillRect(0, 0, R * 2, R * 2);
    sprite = s;
  }

  function spawn() {
    return {
      x: Math.random() * W, y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.25 * dpr, vy: (Math.random() - 0.5) * 0.25 * dpr,
      r: (Math.random() * 1.6 + 0.6) * dpr, p: Math.random() * Math.PI * 2,
    };
  }

  function resize() {
    const oldW = W || 1, oldH = H || 1;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = cv.width = Math.round(innerWidth * dpr);
    H = cv.height = Math.round(innerHeight * dpr);
    const n = Math.round(Math.min(90, (innerWidth * innerHeight) / 22000));
    // vorhandene Partikel mitskalieren statt neu zu würfeln (kein Springen auf Handys)
    for (const p of parts) { p.x *= W / oldW; p.y *= H / oldH; }
    while (parts.length < n) parts.push(spawn());
    parts.length = n;
  }

  function draw(move) {
    g.clearRect(0, 0, W, H);
    const link = 130 * dpr;
    const shift = scrollShift; scrollShift = 0;
    for (const p of parts) {
      if (move) {
        p.x += p.vx; p.y += p.vy; p.p += 0.02;
        if (p.x < 0 || p.x > W) p.vx *= -1;
        if (p.y < 0 || p.y > H) p.vy *= -1;
        const dx = p.x - mouse.x * dpr, dy = p.y - mouse.y * dpr, dm = Math.hypot(dx, dy);
        if (dm > 0 && dm < 140 * dpr) { p.x += (dx / dm) * 0.6; p.y += (dy / dm) * 0.6; }
      }
      if (shift) {
        // Parallax: größere Punkte bewegen sich etwas stärker
        p.y -= shift * dpr * (0.06 + p.r / dpr * 0.04);
        if (p.y < -10) p.y += H + 20; else if (p.y > H + 10) p.y -= H + 20;
      }
    }
    g.lineWidth = dpr * 0.8;
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i];
      for (let j = i + 1; j < parts.length; j++) {
        const b = parts[j];
        const dx = a.x - b.x, dy = a.y - b.y;
        if (Math.abs(dx) > link || Math.abs(dy) > link) continue;
        const d = Math.hypot(dx, dy);
        if (d < link) {
          g.strokeStyle = `rgba(${rgb},${(1 - d / link) * 0.16})`;
          g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
        }
      }
    }
    for (const a of parts) {
      g.globalAlpha = 0.45 + Math.sin(a.p) * 0.3;
      const s = a.r * 8;
      g.drawImage(sprite, a.x - s / 2, a.y - s / 2, s, s);
    }
    g.globalAlpha = 1;
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    draw(true);
  }

  function start() { if (!raf && !reduce && !document.hidden) frame(); }
  function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }

  function retheme() {
    rgb = readRgb();
    makeSprite();
    if (!raf) draw(false);
  }

  let rt = 0;
  addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { resize(); if (!raf) draw(false); }, 120);
  });
  addEventListener('pointermove', e => {
    if (e.pointerType === 'mouse') { mouse.x = e.clientX; mouse.y = e.clientY; }
  }, { passive: true });
  document.addEventListener('pointerleave', () => { mouse.x = mouse.y = -9999; });
  addEventListener('scroll', () => {
    const y = scrollY;
    scrollShift += y - lastScroll;
    lastScroll = y;
    if (!raf && !reduce) draw(false);
  }, { passive: true });
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  addEventListener('nyx:theme', retheme);

  rgb = readRgb();
  makeSprite();
  resize();
  draw(false);
  start();
  requestAnimationFrame(() => cv.classList.add('on'));
}
