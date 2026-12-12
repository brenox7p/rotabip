// RotaBip — utilidades gerais
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function haversine(a, b) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function fmtDist(m) {
  if (!isFinite(m)) return '–';
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 20000 ? 1 : 0).replace('.', ',')} km`;
}
export function fmtDur(s) {
  if (!isFinite(s)) return '–';
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}
export function fmtClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function plural(n, um, varios) { return `${n} ${n === 1 ? um : varios}`; }

// localStorage seguro
export const store = {
  get(k, def = null) { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* sem armazenamento */ } },
};

// IndexedDB mínimo (fotos das etiquetas)
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    if (!('indexedDB' in self)) return rej(new Error('sem IndexedDB'));
    const r = indexedDB.open('rotabip', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('kv', mode), st = t.objectStore('kv');
    const r = fn(st);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const idb = {
  get: k => tx('readonly', s => s.get(k)).catch(() => undefined),
  set: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => undefined),
  del: k => tx('readwrite', s => s.delete(k)).catch(() => undefined),
  clear: () => tx('readwrite', s => s.clear()).catch(() => undefined),
};

export function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('Falha ao carregar ' + src));
    document.head.appendChild(s);
  });
}

// Fila assíncrona com concorrência limitada
export class Queue {
  constructor(concurrency = 1) { this.c = concurrency; this.running = 0; this.q = []; this.onchange = null; }
  get size() { return this.q.length + this.running; }
  push(fn) {
    return new Promise((res, rej) => { this.q.push({ fn, res, rej }); this.pump(); });
  }
  pump() {
    this.onchange?.(this.size);
    while (this.running < this.c && this.q.length) {
      const { fn, res, rej } = this.q.shift();
      this.running++;
      Promise.resolve().then(fn).then(res, rej).finally(() => { this.running--; this.pump(); });
    }
  }
}

// Sons curtos (sem arquivos)
let actx = null;
export function beep(kind = 'ok') {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    const seq = kind === 'ok' ? [[1760, 0.07]] : kind === 'dup' ? [[520, 0.08], [0, 0.05], [520, 0.08]] : kind === 'err' ? [[220, 0.25]] : [[1320, 0.05], [0, 0.03], [1760, 0.07]];
    let t = actx.currentTime;
    for (const [f, d] of seq) {
      if (f) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'square'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g).connect(actx.destination); o.start(t); o.stop(t + d + 0.02);
      }
      t += d;
    }
  } catch { /* sem áudio */ }
}
export function vibrate(p = 40) { try { navigator.vibrate?.(p); } catch { /* sem vibração */ } }
export function speak(text) {
  try {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'pt-BR'; u.rate = 1.1;
    speechSynthesis.speak(u);
  } catch { /* sem voz */ }
}

// Mantém a tela ligada (escaneando / dirigindo)
let wakeLock = null;
export async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener?.('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}
