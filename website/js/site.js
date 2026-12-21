// =========================================================
//  Nyx Website – gemeinsames Script (Startseite + Einladungsseite)
// =========================================================
import { ASSET_NAME, DOWNLOAD_URL, RELEASES_URL, REPO_URL, API_LATEST } from './config.js';
import { initFx } from './fx.js';

window.nyxReady = true;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;

// ---------- Links aus der Config ----------
function wireLinks() {
  $$('[data-download]').forEach(a => { a.href = DOWNLOAD_URL; });
  $$('[data-repo-link]').forEach(a => { a.href = REPO_URL; });
  $$('[data-releases-link]').forEach(a => { a.href = RELEASES_URL; });
  $$('[data-year]').forEach(el => { el.textContent = String(new Date().getFullYear()); });
}

// ---------- Neueste Version von GitHub ----------
const CACHE_KEY = 'nyx:release:v1';
const CACHE_MS = 10 * 60 * 1000;

async function fetchRelease() {
  try {
    const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    if (c && Date.now() - c.t < CACHE_MS) return c.v;
  } catch { /* kein Storage – egal */ }

  let v = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(API_LATEST, { headers: { Accept: 'application/vnd.github+json' }, signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const j = await res.json();
      const asset = Array.isArray(j.assets) ? j.assets.find(a => a && a.name === ASSET_NAME) : null;
      const page = typeof j.html_url === 'string' && j.html_url.startsWith('https://github.com/') ? j.html_url : RELEASES_URL;
      v = {
        version: String(j.tag_name || j.name || '').replace(/^v/i, '').trim().slice(0, 32),
        size: asset && Number(asset.size) > 0 ? Number(asset.size) : 0,
        hasAsset: !!asset,
        page,
        date: typeof j.published_at === 'string' ? j.published_at : '',
      };
    } else if (res.status !== 404) {
      return null; // z. B. Rate-Limit: nicht cachen, einfach Standardtext lassen
    }
  } catch {
    return null; // offline / blockiert – Standardtext bleibt stehen
  }
  try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), v })); } catch { /* egal */ }
  return v;
}

function fmtSize(bytes) {
  const mb = bytes / 1048576;
  return `${mb >= 10 ? Math.round(mb) : mb.toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
}

function renderRelease(v) {
  if (!v || !v.version) return;
  const parts = [`Version ${v.version}`];
  if (v.size) parts.push(fmtSize(v.size));
  parts.push('Windows 10/11');
  const text = parts.join(' · ');
  $$('[data-release-meta]').forEach(el => { el.textContent = text; });
  if (v.date) {
    const d = new Date(v.date);
    if (!Number.isNaN(d.getTime())) {
      const nice = d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
      $$('[data-release-date]').forEach(el => { el.textContent = `Zuletzt aktualisiert am ${nice}`; el.hidden = false; });
    }
  }
  // Release existiert, aber ohne NyxSetup.exe → lieber auf die Release-Seite statt ins Leere
  if (!v.hasAsset) $$('[data-download]').forEach(a => { a.href = v.page; });
}

// ---------- Scroll-Animationen ----------
function reveal() {
  const els = $$('[data-reveal]');
  if (reduceMotion || !('IntersectionObserver' in window)) { els.forEach(e => e.classList.add('in')); return; }
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
  els.forEach(e => io.observe(e));
}

// ---------- Navigation ----------
function nav() {
  const bar = $('.nav');
  if (!bar) return;
  const upd = () => bar.classList.toggle('scrolled', scrollY > 12);
  addEventListener('scroll', upd, { passive: true });
  upd();

  const links = $$('.nav-links a[href^="#"]');
  if (!links.length || !('IntersectionObserver' in window)) return;
  const map = new Map(links.map(a => [a.getAttribute('href').slice(1), a]));
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      const a = map.get(e.target.id);
      if (a && e.isIntersecting) {
        links.forEach(l => l.removeAttribute('aria-current'));
        a.setAttribute('aria-current', 'location');
      } else if (a && !e.isIntersecting) {
        a.removeAttribute('aria-current');
      }
    }
  }, { rootMargin: '-45% 0px -50% 0px' });
  map.forEach((_, id) => { const s = document.getElementById(id); if (s) io.observe(s); });
}

// ---------- Hero-Screenshot richtet sich beim Scrollen auf ----------
function heroScroll() {
  const shot = $('[data-hero-shot]');
  if (!shot) return;
  if (reduceMotion) { shot.style.setProperty('--p', '1'); return; }
  let ticking = false;
  const upd = () => {
    ticking = false;
    const r = shot.getBoundingClientRect();
    const vh = innerHeight;
    const p = Math.min(1, Math.max(0, (vh * 0.9 - r.top) / (vh * 0.7)));
    shot.style.setProperty('--p', p.toFixed(3));
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(upd); } }, { passive: true });
  addEventListener('resize', upd);
  upd();
}

// ---------- 3D-Neigung + Lichtkegel auf Karten ----------
function tilt() {
  if (!finePointer || reduceMotion) return;
  $$('[data-tilt]').forEach(el => {
    const max = Number(el.dataset.tilt) || 6;
    let raf = 0;
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
        el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
        el.style.setProperty('--rx', `${((0.5 - y) * max).toFixed(2)}deg`);
        el.style.setProperty('--ry', `${((x - 0.5) * max * 1.3).toFixed(2)}deg`);
      });
    });
    el.addEventListener('pointerleave', () => {
      cancelAnimationFrame(raf);
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
    });
  });
}

// ---------- Tabs (Screenshots) ----------
function tabs() {
  $$('[role="tablist"]').forEach(list => {
    const all = $$('[role="tab"]', list);
    const select = (t, focus) => {
      all.forEach(x => {
        const on = x === t;
        x.setAttribute('aria-selected', String(on));
        x.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(x.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      if (focus) t.focus();
      // auf Handys aktiven Tab in die horizontale Liste scrollen
      if (list.scrollWidth > list.clientWidth) {
        list.scrollTo({ left: t.offsetLeft - (list.clientWidth - t.offsetWidth) / 2, behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    };
    // Bilder der anderen Tabs leise vorladen, damit das Umschalten sofort klappt
    const preload = () => all.forEach(x => {
      const img = document.getElementById(x.getAttribute('aria-controls'))?.querySelector('img');
      if (img) img.loading = 'eager';
    });
    if (document.readyState === 'complete') setTimeout(preload, 1500);
    else addEventListener('load', () => setTimeout(preload, 1500), { once: true });

    all.forEach((t, i) => {
      t.addEventListener('click', () => select(t, false));
      t.addEventListener('keydown', e => {
        let n = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = all[(i + 1) % all.length];
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = all[(i - 1 + all.length) % all.length];
        else if (e.key === 'Home') n = all[0];
        else if (e.key === 'End') n = all[all.length - 1];
        if (n) { e.preventDefault(); select(n, true); }
      });
    });
  });
}

// ---------- Farbthemen live ausprobieren ----------
const THEMES = {
  nebula: { name: 'Nebula', a: '#8b5cf6', b: '#d946ef', l: '#a78bfa', rgb: '139,92,246', shade: 0.15 },
  sakura: { name: 'Sakura', a: '#ec4899', b: '#a855f7', l: '#f472b6', rgb: '236,72,153', shade: 0.2 },
  inferno: { name: 'Inferno', a: '#ef4444', b: '#f97316', l: '#f87171', rgb: '239,68,68', shade: 0.28 },
  gold: { name: 'Gold', a: '#f59e0b', b: '#f97316', l: '#fbbf24', rgb: '245,158,11', shade: 0.4 },
  toxic: { name: 'Toxic', a: '#10b981', b: '#84cc16', l: '#34d399', rgb: '16,185,129', shade: 0.42 },
  frost: { name: 'Frost', a: '#06b6d4', b: '#8b5cf6', l: '#67e8f9', rgb: '6,182,212', shade: 0.35 },
  ocean: { name: 'Ocean', a: '#3b82f6', b: '#06b6d4', l: '#60a5fa', rgb: '59,130,246', shade: 0.35 },
  mono: { name: 'Mono', a: '#d4d4d8', b: '#71717a', l: '#fafafa', rgb: '212,212,216', shade: 0.5 },
};

function themes() {
  const btns = $$('[data-theme]');
  const note = $('[data-theme-note]');
  btns.forEach(b => b.addEventListener('click', () => {
    const t = THEMES[b.dataset.theme];
    if (!t) return;
    const s = document.documentElement.style;
    s.setProperty('--accent', t.a);
    s.setProperty('--accent2', t.b);
    s.setProperty('--accent-l', t.l);
    s.setProperty('--accent-rgb', t.rgb);
    s.setProperty('--shade', String(t.shade));
    btns.forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    if (note) {
      note.textContent = b.dataset.theme === 'nebula'
        ? 'Nebula – das Standard-Thema von Nyx.'
        : `Vorschau: ${t.name}. So färbt sich Nyx in diesem Thema.`;
    }
    dispatchEvent(new CustomEvent('nyx:theme'));
  }));
}

// ---------- Screenshot groß ansehen ----------
function lightbox() {
  const dlg = $('#lightbox');
  if (!dlg || typeof dlg.showModal !== 'function') return; // Fallback: Link öffnet das Bild
  const img = $('img', dlg);
  $$('[data-full]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault();
    img.src = a.getAttribute('href');
    img.alt = $('img', a)?.alt || '';
    dlg.showModal();
  }));
  dlg.addEventListener('click', e => { if (e.target === dlg || e.target === img) dlg.close(); });
  dlg.addEventListener('close', () => { img.removeAttribute('src'); });
}

// ---------- Start ----------
wireLinks();
initFx($('#fx-canvas'), { reduce: reduceMotion });
reveal();
nav();
heroScroll();
tilt();
tabs();
themes();
lightbox();
fetchRelease().then(renderRelease);
