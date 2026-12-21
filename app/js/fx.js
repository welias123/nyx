// Hintergrund-Effekt: schwebende, verbundene Leuchtpartikel
import { settings, onSetting } from './settings-store.js';

export function initFx() {
  const cv = document.getElementById('fx-canvas');
  const g = cv.getContext('2d');
  let W, H, dpr, parts = [], raf = null;
  const mouse = { x: -9999, y: -9999 };

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = cv.width = innerWidth * dpr; H = cv.height = innerHeight * dpr;
    cv.style.width = innerWidth + 'px'; cv.style.height = innerHeight + 'px';
    const n = Math.round(Math.min(90, (innerWidth * innerHeight) / 22000));
    parts = Array.from({ length: n }, () => ({
      x: Math.random() * W, y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.25 * dpr, vy: (Math.random() - 0.5) * 0.25 * dpr,
      r: (Math.random() * 1.6 + 0.6) * dpr, p: Math.random() * Math.PI * 2,
    }));
  }

  function accent() {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
    return v || '139,92,246';
  }

  let rgb = accent();
  function frame() {
    raf = requestAnimationFrame(frame);
    g.clearRect(0, 0, W, H);
    const link = 130 * dpr;
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.p += 0.02;
      if (p.x < 0 || p.x > W) p.vx *= -1;
      if (p.y < 0 || p.y > H) p.vy *= -1;
      const dx = p.x - mouse.x * dpr, dy = p.y - mouse.y * dpr, dm = Math.hypot(dx, dy);
      if (dm < 140 * dpr) { p.x += dx / dm * 0.6; p.y += dy / dm * 0.6; }
    }
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i];
      for (let j = i + 1; j < parts.length; j++) {
        const b = parts[j];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < link) {
          g.strokeStyle = `rgba(${rgb},${(1 - d / link) * 0.16})`;
          g.lineWidth = dpr * 0.8;
          g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
        }
      }
      const tw = 0.45 + Math.sin(a.p) * 0.3;
      g.fillStyle = `rgba(${rgb},${tw})`;
      g.shadowColor = `rgba(${rgb},0.9)`; g.shadowBlur = 8 * dpr;
      g.beginPath(); g.arc(a.x, a.y, a.r, 0, Math.PI * 2); g.fill();
      g.shadowBlur = 0;
    }
  }

  function update() {
    rgb = accent();
    const on = settings.particles && settings.animations && !document.hidden;
    cv.style.opacity = settings.particles ? '1' : '0';
    if (on && !raf) { resize(); frame(); }
    if (!on && raf) { cancelAnimationFrame(raf); raf = null; g.clearRect(0, 0, W, H); }
  }

  addEventListener('resize', () => { if (raf) resize(); });
  addEventListener('mousemove', e => { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
  document.addEventListener('visibilitychange', update);
  onSetting(k => { if (['particles', 'animations', 'theme'].includes(k)) setTimeout(update, 50); });
  resize(); update();
}
