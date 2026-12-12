// RotaBip — app principal
import { $, $$, esc, uid, fmtDist, fmtDur, fmtClock, plural, store, idb, Queue, beep, vibrate, speak, keepAwake } from './util.js';
import { parseLabel, parseTyped, classifyCode, mergeWithCEP, sameAddress, line1, line2, fullAddress, fmtCEP, onlyDigits, niceCase, UFS, U } from './parser.js';
import { lookupCEP, geocode, photonSearch, rememberPin, reverse, travelMatrix, routeLine, clearMemory, memorySize } from './geo.js';
import { Camera, CodeLoop, initOCR, onOCRStatus, readLabel, toBlob, scaleCanvas, blobToCanvas, detectInImage } from './scanner.js';
import { solveRoute, routeCost, nearestOrder } from './solver.js';
import { RouteMap } from './map.js';

const VERSION = '1.0.0';
const KEY = 'rb.state.v1';
const DEF = { startMode: 'gps', startFixed: null, endMode: 'open', order: 'best', nav: 'google', svcMin: 2, autoScan: true, sound: true, vibrate: true, speak: true, theme: 'auto' };
const ADDR = ['street', 'number', 'complement', 'neighborhood', 'city', 'state', 'cep'];
const ico = (n, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;

// ======================= estado =======================
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function loadState() {
  const s = store.get(KEY, {}) || {};
  return { v: 1, stops: Array.isArray(s.stops) ? s.stops : [], route: s.route || null, settings: { ...DEF, ...(s.settings || {}) },
    day: s.day || today(), lastPos: s.lastPos || null, homeCity: s.homeCity || null };
}
const S = loadState();
const ui = { tab: 'plan', busy: false, me: S.lastPos, map: null, editPin: null };
for (const s of S.stops) if (s.proc) { s.proc = null; if (!isFinite(s.lat) && (s.street || s.cep)) s._retry = true; }

let saveTimer = null;
function flush() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!store.set(KEY, S)) toast('Memória do navegador cheia: exporte e comece uma nova rota');
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 150);
}
let codeIdx = new Map();
function reindex() { codeIdx = new Map(); for (const s of S.stops) for (const p of s.pkgs || []) for (const c of p.codes || []) codeIdx.set(c, s.id); }
function commit() { reindex(); save(); render(); }

const getStop = id => S.stops.find(s => s.id === id);
const pickAddr = a => Object.fromEntries(ADDR.map(k => [k, a?.[k] ?? '']));
const pkgN = s => Math.max(1, s.pkgs?.length || 0);
const hasPos = s => s && isFinite(s.lat) && isFinite(s.lng) && s.lat !== null;
function makeStop(a = {}) {
  return { id: uid('s'), street: '', number: '', complement: '', neighborhood: '', city: '', state: '', cep: '', recipient: '', phone: '', notes: '',
    lat: null, lng: null, prec: null, pkgs: [], status: 'pending', reason: '', doneAt: null, num: null, ord: null, leg: null,
    priority: false, review: [], proc: null, createdAt: Date.now(), ...a };
}
function addReview(s, msg) { s.review = s.review || []; if (!s.review.includes(msg)) s.review.push(msg); }
function dropReview(s, msg) { s.review = (s.review || []).filter(r => r !== msg); }
function markDirty() { if (S.route) S.route.dirty = true; }

function pending() {
  return S.stops.filter(s => s.status === 'pending')
    .sort((a, b) => (a.ord ?? 1e9) - (b.ord ?? 1e9) || a.createdAt - b.createdAt);
}
const finished = () => S.stops.filter(s => s.status !== 'pending').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
const optimized = () => !!S.route && !S.route.dirty;

function bias() {
  if (ui.me) return ui.me;
  if (S.settings.startFixed) return S.settings.startFixed;
  const g = S.stops.filter(hasPos);
  if (g.length) return { lat: g.reduce((a, s) => a + s.lat, 0) / g.length, lng: g.reduce((a, s) => a + s.lng, 0) / g.length };
  return null;
}
function guessCity() {
  const cnt = new Map();
  for (const s of S.stops) if (s.city && s.state) { const k = s.city + '|' + s.state; cnt.set(k, (cnt.get(k) || 0) + 1); }
  let best = null, n = 0;
  for (const [k, v] of cnt) if (v > n) { best = k; n = v; }
  if (best) { const [city, state] = best.split('|'); return { city, state }; }
  return S.homeCity;
}

// tempos estimados de chegada, a partir de agora
function etas() {
  const out = new Map(); let t = Date.now();
  const svc = (S.settings.svcMin || 0) * 60000;
  let first = true;
  for (const s of pending()) {
    if (!s.leg) continue;
    t += (first && ui.tab === 'drive' && ui.me && hasPos(s) ? Math.max(s.leg.t, 0) : s.leg.t) * 1000;
    out.set(s.id, t); t += svc; first = false;
  }
  return out;
}
function remaining() {
  let d = 0, t = 0;
  for (const s of pending()) if (s.leg) { d += s.leg.d; t += s.leg.t + (S.settings.svcMin || 0) * 60; }
  if (S.route?.back && pending().length) { d += S.route.back.d; t += S.route.back.t; }
  return { d, t };
}

// ======================= camadas (voltar do Android fecha a camada) =======================
const layers = [];
let guard = false;
function ensureGuard() { if (!guard) { try { history.pushState({ rb: 1 }, ''); guard = true; } catch { /* ok */ } } }
addEventListener('popstate', () => {
  guard = false;
  const top = layers.pop();
  if (top) { top(); if (layers.length) ensureGuard(); }
});
function pushLayer(close) {
  layers.push(close); ensureGuard();
  return () => { const i = layers.lastIndexOf(close); if (i >= 0) { layers.splice(i, 1); close(); } };
}
addEventListener('keydown', e => { if (e.key === 'Escape' && layers.length) { const c = layers.pop(); c(); } });

// ======================= toast, diálogo, folha, carregando =======================
let toastT = null;
function toast(msg, { action = null, onAction = null, ms = 3200 } = {}) {
  const t = $('#toast'), b = $('#toastBtn');
  $('#toastMsg').textContent = msg;
  b.hidden = !action;
  if (action) { b.textContent = action; b.onclick = () => { t.classList.remove('on'); onAction?.(); }; }
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), action ? Math.max(ms, 5000) : ms);
}

function ask({ title, text = '', ok = 'Confirmar', cancel = 'Cancelar', danger = false }) {
  return new Promise(res => {
    const back = document.createElement('div'); back.className = 'backdrop dlgback';
    const d = document.createElement('div'); d.className = 'dialog card'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    d.innerHTML = `<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}<div class="row"><button class="btn" data-r="0">${esc(cancel)}</button><button class="btn ${danger ? 'bad' : 'primary'}" data-r="1">${esc(ok)}</button></div>`;
    document.body.append(back, d);
    requestAnimationFrame(() => { back.classList.add('on'); d.classList.add('on'); });
    let done = false;
    const close = pushLayer(() => finish(false, true));
    function finish(v, fromLayer) {
      if (done) return; done = true;
      if (!fromLayer) close();
      back.remove(); d.remove(); res(v);
    }
    back.onclick = () => finish(false);
    d.onclick = e => { const r = e.target.closest('[data-r]'); if (r) finish(r.dataset.r === '1'); };
    d.querySelector('[data-r="1"]').focus();
  });
}

let sheetClose = null;
function openSheet(title, html, onMount, { onClose } = {}) {
  closeSheet();
  const back = document.createElement('div'); back.className = 'backdrop';
  const sh = document.createElement('div'); sh.className = 'sheet'; sh.setAttribute('role', 'dialog'); sh.setAttribute('aria-modal', 'true');
  sh.innerHTML = `<div class="grab"></div><div class="hd"><h3>${title}</h3><button class="iconbtn" data-close aria-label="Fechar">${ico('x')}</button></div><div class="bd">${html}</div>`;
  document.body.append(back, sh);
  requestAnimationFrame(() => { back.classList.add('on'); sh.classList.add('on'); });
  let closed = false;
  const remove = () => {
    if (closed) return; closed = true;
    back.classList.remove('on'); sh.classList.remove('on');
    setTimeout(() => { back.remove(); sh.remove(); }, 230);
    onClose?.();
    if (sheetClose === api.close) sheetClose = null;
  };
  const pop = pushLayer(remove);
  const api = { el: sh, close: () => pop() };
  sheetClose = api.close;
  back.onclick = api.close;
  sh.querySelector('[data-close]').onclick = api.close;
  onMount?.(sh.querySelector('.bd'), api);
  return api;
}
function closeSheet() { if (sheetClose) sheetClose(); }

let busyEl = null;
function showBusy(text) {
  ui.busy = true;
  busyEl?.remove();
  busyEl = document.createElement('div'); busyEl.className = 'busy';
  busyEl.innerHTML = `<div class="card"><div class="spin"></div><div id="busyTxt" style="font-weight:700"></div><div class="progress" id="busyBar" hidden><i style="width:0"></i></div></div>`;
  document.body.append(busyEl);
  updateBusy(text);
}
function updateBusy(text, p) {
  if (!busyEl) return;
  if (text) busyEl.querySelector('#busyTxt').textContent = text;
  const bar = busyEl.querySelector('#busyBar');
  if (p == null) bar.hidden = true; else { bar.hidden = false; bar.firstElementChild.style.width = Math.round(p * 100) + '%'; }
}
function hideBusy() { ui.busy = false; busyEl?.remove(); busyEl = null; }

// ======================= GPS =======================
function gps(timeout = 9000) {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('GPS indisponível'));
    navigator.geolocation.getCurrentPosition(p => {
      const me = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
      setMe(me); res(me);
    }, rej, { enableHighAccuracy: true, timeout, maximumAge: 20000 });
  });
}
function setMe(me) {
  ui.me = me; S.lastPos = { lat: me.lat, lng: me.lng }; save();
  if (!S.homeCity) reverse(me.lat, me.lng).then(p => { if (p?.city && !S.homeCity) { S.homeCity = { city: p.city, state: p.state }; save(); } });
}
let watchId = null;
function watchGPS(on) {
  if (!navigator.geolocation) return;
  if (on && watchId == null) watchId = navigator.geolocation.watchPosition(p => { setMe({ lat: p.coords.latitude, lng: p.coords.longitude }); if (ui.tab === 'map' || wide()) renderMap(); }, () => {}, { enableHighAccuracy: true, maximumAge: 15000 });
  if (!on && watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
}
const wide = () => matchMedia('(min-width:980px)').matches;

// ======================= processamento (leitura e localização) =======================
const readQ = new Queue(1), geoQ = new Queue(2);

async function processCapture(stopId, blob, info) {
  let addr = null, raw = '';
  try {
    if (info.dm?.cep) {
      const c = await lookupCEP(info.dm.cep).catch(() => null);
      if (c && c.street) addr = { street: c.street, number: info.dm.number || '', complement: niceCase(info.dm.complement || ''), neighborhood: c.neighborhood,
        city: c.city, state: c.state, cep: info.dm.cep, phone: info.dm.phone || '', review: info.dm.number ? [] : ['Número não identificado'], _cepChecked: true };
    }
    if (!addr && blob) {
      const r = await readLabel(blob, parseLabel);
      raw = r.text;
      addr = r.parsed;
      if (info.dm) { if (!addr.cep) addr.cep = info.dm.cep; if (!addr.number && info.dm.number) { addr.number = info.dm.number; addr.review = addr.review.filter(x => x !== 'Número não identificado'); } }
      if (info.cepHint && !addr.cep) addr.cep = info.cepHint;
    }
  } catch (e) {
    console.warn('leitura falhou', e);
    addr = { review: ['Não consegui ler a etiqueta: digite o endereço'] };
  }
  const s = getStop(stopId);
  if (!s) return;
  addr = addr || { review: ['Não consegui ler a etiqueta: digite o endereço'] };
  Object.assign(s, pickAddr(addr));
  s.review = [...(addr.review || [])];
  if (addr._cepChecked) s._cepChecked = true;
  for (const k of ['recipient', 'phone', 'notes']) if (addr[k] && !s[k]) s[k] = addr[k];
  if (s.pkgs[0]) s.pkgs[0].raw = raw.slice(0, 2000);
  s.proc = (s.street || s.cep) ? 'geo' : null;
  commit();
  if (s.proc) geoQ.push(() => resolveStop(stopId));
  else scanFeedRender();
}

async function resolveStop(id) {
  let s = getStop(id);
  if (!s) return;
  s.proc = 'geo'; delete s._retry; render();
  try {
    if (s.cep && !s._cepChecked) {
      const info = await lookupCEP(s.cep).catch(() => null);
      s = getStop(id); if (!s) return;
      if (info && !info.notFound) { const m = mergeWithCEP(s, info); Object.assign(s, pickAddr(m)); s.review = m.review; s._cepChecked = true; }
      else if (info?.notFound) { addReview(s, 'CEP não existe: confira'); s._cepChecked = true; }
    }
    const cityGuessed = !s.city, g = cityGuessed ? guessCity() : null;
    if (s.street || s.cep) {
      let pos = null;
      // "Rua X, 12 - Fulano": Fulano pode ser bairro ou cidade; procura perto de você antes de supor a cidade
      if (cityGuessed && s.street && s.neighborhood && bias()) pos = await geocode({ ...s, city: '', state: '' }, bias());
      if (!pos) { if (g && !s.city) { s.city = g.city; s.state = g.state; } pos = await geocode(s, bias()); }
      s = getStop(id); if (!s) return;
      dropReview(s, 'Sem internet: localizar depois');
      if (pos) { s.lat = pos.lat; s.lng = pos.lng; s.prec = pos.prec; fixPlace(s, pos.place, cityGuessed); dropReview(s, 'Endereço não localizado no mapa'); }
      else { s.lat = null; s.lng = null; s.prec = 'none'; addReview(s, 'Endereço não localizado no mapa'); }
    }
  } catch (e) {
    s = getStop(id); if (!s) return;
    if (e.offline) { addReview(s, 'Sem internet: localizar depois'); s._retry = true; }
    else console.warn(e);
  }
  s.proc = null;
  const twin = S.stops.find(o => o !== s && o.status === 'pending' && !o.proc && sameAddress(o, s));
  if (twin) {
    twin.pkgs.push(...s.pkgs);
    for (const k of ['recipient', 'phone', 'notes']) if (!twin[k] && s[k]) twin[k] = s[k];
    if (!hasPos(twin) && hasPos(s)) Object.assign(twin, { lat: s.lat, lng: s.lng, prec: s.prec });
    S.stops = S.stops.filter(o => o !== s);
    scan.merged.set(s.id, twin.id);
  }
  markDirty();
  commit();
}
// Completa/corrige bairro, cidade e CEP com o que o mapa encontrou
const sameName = (a, b) => !!a && !!b && U(a).replace(/[^A-Z]/g, '') === U(b).replace(/[^A-Z]/g, '');
function fixPlace(s, p, cityGuessed) {
  if (p?.city && (cityGuessed || !s.city)) { if (sameName(s.neighborhood, p.city)) s.neighborhood = ''; s.city = p.city; if (p.state) s.state = p.state; }
  else if (p?.city && s.city && !sameName(s.city, p.city)) {          // "Centro Sao Jose dos Campos" → bairro + cidade
    const a = U(s.city), b = U(p.city);
    if (a.endsWith(' ' + b)) { if (!s.neighborhood) s.neighborhood = s.city.slice(0, a.length - b.length).trim(); s.city = p.city; }
  }
  if (!s.city) { const g = guessCity(); if (g) { s.city = g.city; s.state = g.state; } }
  if (sameName(s.neighborhood, s.city)) s.neighborhood = '';
  if (!s.neighborhood && p?.neighborhood && !sameName(p.neighborhood, s.city)) s.neighborhood = p.neighborhood;
  if (!s.cep && p?.cep) s.cep = p.cep;
  if (s.city) dropReview(s, 'Cidade/CEP não identificados');
}
function retryOffline() { for (const s of S.stops) if (s._retry && !s.proc) geoQ.push(() => resolveStop(s.id)); }
addEventListener('online', retryOffline);

function addStop(a, { pos = null, codes = [] } = {}) {
  const s = makeStop({ ...pickAddr(a), recipient: a.recipient || '', phone: a.phone || '', notes: a.notes || '',
    pkgs: [{ id: uid('k'), codes, at: Date.now() }], review: [] });
  const twin = S.stops.find(o => o.status === 'pending' && !o.proc && sameAddress(o, s));
  if (twin) { twin.pkgs.push(...s.pkgs); commit(); toast(`Juntado à parada existente (${plural(pkgN(twin), 'pacote', 'pacotes')})`); return twin; }
  if (pos) { s.lat = pos.lat; s.lng = pos.lng; s.prec = pos.prec || 'street'; }
  S.stops.push(s);
  markDirty();
  commit();
  if (!pos) geoQ.push(() => resolveStop(s.id));
  return s;
}

// ======================= adicionar por texto =======================
let sugSeq = 0, sugItems = [], sugSel = -1, sugT = null;
function hideSug() { $('#suggest').hidden = true; sugItems = []; sugSel = -1; }
function showSug(items) {
  sugItems = items; sugSel = items.length ? 0 : -1;
  const el = $('#suggest');
  if (!items.length) { el.hidden = true; return; }
  el.innerHTML = items.map((it, i) => `<button role="option" data-i="${i}" class="${i === 0 ? 'sel' : ''}" ${it.disabled ? 'disabled' : ''}>${ico(it.raw ? 'edit' : 'pin')}<span><div class="t">${esc(it.t)}</div><div class="s">${esc(it.s || '')}</div></span></button>`).join('');
  el.hidden = false;
}
async function suggest(q) {
  const my = ++sugSeq;
  q = q.trim();
  if (q.length < 3) return showSug([]);
  const p = parseTyped(q);
  const items = [];
  if (p.cepFirst) {
    const c = await lookupCEP(p.cep).catch(() => null);
    if (my !== sugSeq) return;
    if (c && !c.notFound) {
      items.push({ t: `${c.street || 'CEP ' + fmtCEP(p.cep)}${p.number ? ', ' + p.number : ''}`, s: [c.neighborhood, `${c.city}-${c.state}`, 'CEP ' + fmtCEP(p.cep), p.number ? '' : 'falta o número'].filter(Boolean).join(' · '),
        a: { street: c.street, number: p.number, complement: p.complement, neighborhood: c.neighborhood, city: c.city, state: c.state, cep: p.cep, _cepChecked: true } });
    } else if (c?.notFound) items.push({ t: 'CEP não encontrado', s: 'Confira os números', disabled: true });
    items.push({ t: `Adicionar “${q}”`, s: 'Usar como digitado', a: p, raw: true });
  } else {
    try {
      const res = await photonSearch(q, bias(), 7);
      if (my !== sugSeq) return;
      const seen = new Set();
      for (const r of res) {
        const street = r.street || (['street', 'house'].includes(r.type) ? r.name : '');
        if (!street) continue;
        const number = r.number || p.number || '';
        const it = { t: `${street}${number ? ', ' + number : ''}`, s: [r.neighborhood, [r.city, r.state].filter(Boolean).join('-'), r.cep ? 'CEP ' + fmtCEP(r.cep) : ''].filter(Boolean).join(' · '),
          a: { street, number, complement: p.complement || '', neighborhood: r.neighborhood, city: r.city, state: r.state, cep: r.cep },
          pos: r.number && onlyDigits(r.number) === onlyDigits(number) ? { lat: r.lat, lng: r.lng, prec: 'house' } : null };
        const k = it.t + '|' + it.s;
        if (!seen.has(k)) { seen.add(k); items.push(it); }
        if (items.length >= 5) break;
      }
    } catch { if (my !== sugSeq) return; }
    items.push({ t: `Adicionar “${q}”`, s: 'Usar como digitado (localizo depois)', a: p, raw: true });
  }
  if (my === sugSeq) showSug(items);
}
function pickSug(i) {
  const it = sugItems[i];
  if (!it || it.disabled) return;
  const a = { ...it.a };
  if (it.raw && !a.street && !a.cep) { toast('Digite rua e número ou CEP'); return; }
  const s = addStop(a, { pos: it.pos });
  if (a._cepChecked) s._cepChecked = true;
  $('#q').value = ''; hideSug();
  if (!a.number) toast('Parada adicionada sem número: toque nela para completar');
  else toast('Parada adicionada');
}
function bulkImport(text) {
  const lines = String(text).split(/\r?\n/).map(l => l.replace(/\t+/g, ', ').trim()).filter(l => l.replace(/[^\p{L}\p{N}]/gu, '').length >= 4);
  let n = 0;
  for (const l of lines) {
    const p = parseTyped(l);
    if (!p.street && !p.cep) continue;
    addStop(p); n++;
  }
  toast(n ? `${plural(n, 'endereço adicionado', 'endereços adicionados')}: localizando…` : 'Nenhum endereço reconhecido');
}

// ======================= scanner =======================
const scan = {
  mode: 'add', cam: null, loop: null, count: 0, seen: new Map(), cool: 0, last: null, feed: [], target: null, close: null, merged: new Map(), checked: new Set(), bigT: null,
};
async function openScanner(mode = 'add', target = null) {
  if (scan.close) return;
  Object.assign(scan, { mode, target, count: 0, seen: new Map(), cool: 0, last: null, feed: [], checked: new Set() });
  const el = $('#scanner');
  el.hidden = false;
  $('#camErr').hidden = true; $('#bigMsg').hidden = true; $('#scanFeed').innerHTML = '';
  const tg = target ? getStop(target) : null;
  const titles = {
    add: ['Bipar pacotes', 'Aponte para a etiqueta. Lê o código e o endereço'],
    find: ['Organizar pacotes', 'Bipe cada pacote para ver o número da parada'],
    confirm: ['Conferir pacote', tg ? `Parada ${tg.num ?? ''}: ${line1(tg)}` : ''],
  };
  $('#scanTitle').innerHTML = `${esc(titles[mode][0])}<small>${esc(titles[mode][1])}</small>`;
  $('#scanShot').hidden = mode !== 'add';
  $('#scanCountLbl').textContent = mode === 'add' ? 'pacotes' : 'bipados';
  $('#scanCount').textContent = '0';
  hint(mode === 'add' ? 'Leitura automática ao achar o código. Sem código? Toque no botão.' : 'Aponte para o código de barras ou QR');
  scan.close = pushLayer(() => stopScanner());
  keepAwake(true);
  scan.cam = new Camera($('#cam'));
  try {
    await scan.cam.start();
    if (!scan.close) { scan.cam.stop(); return; }
    $('#scanTorch').hidden = !scan.cam.canTorch;
    scan.loop = new CodeLoop(scan.cam, onCodes);
    scan.loop.start().catch(() => hint('Leitor de códigos indisponível: use o botão para capturar'));
  } catch (e) {
    const ce = $('#camErr');
    ce.hidden = false;
    ce.innerHTML = `<div><p>${esc(e.message || 'Câmera indisponível')}</p><button class="btn primary big" id="camPhoto">${ico('image')} Tirar foto da etiqueta</button></div>`;
    $('#camPhoto').onclick = () => $('#photoIn').click();
  }
  if (mode === 'add') {
    const off = onOCRStatus(m => {
      if (!scan.close || scan.mode !== 'add') return off();
      if (m.status === 'loading') hint(`Preparando leitor de texto… ${m.progress ? Math.round(m.progress * 100) + '%' : ''}`);
      else if (m.status === 'ready') { hint('Pronto. Aponte para a etiqueta'); off(); }
      else if (m.status === 'error') { hint('Leitor de texto indisponível (sem internet?). Códigos continuam funcionando.'); off(); }
    });
    initOCR().catch(() => {});
  }
}
function stopScanner() {
  scan.loop?.stop(); scan.loop = null;
  scan.cam?.stop(); scan.cam = null;
  $('#scanner').hidden = true;
  scan.close = null;
  clearTimeout(scan.bigT);
  if (ui.tab !== 'drive') keepAwake(false);
  render();
}
function closeScanner() { scan.close?.(); }
function hint(t) { $('#scanHint').textContent = t; }
function flash() { const el = $('#scanner'); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 180); }
function feedback(kind) { if (S.settings.sound) beep(kind); if (S.settings.vibrate) vibrate(kind === 'err' ? [80, 60, 80] : kind === 'dup' ? [30, 40, 30] : 40); }
function bigMsg(html, cls = '', ms = 2600) {
  const b = $('#bigMsg'); b.className = 'bigmsg ' + cls; b.innerHTML = html; b.hidden = false;
  clearTimeout(scan.bigT); scan.bigT = setTimeout(() => { b.hidden = true; }, ms);
}

function classify(codes) {
  const cls = codes.map(c => classifyCode(c.raw, c.format)).filter(c => c && c.kind !== 'product');
  const ids = [...new Set(cls.filter(c => c.id).map(c => c.id))];
  const dm = cls.find(c => c.kind === 'correios')?.dm || null;
  const cepHint = cls.find(c => c.kind === 'cep')?.cep || dm?.cep || null;
  return { ids, dm, cepHint };
}

function onCodes(codes) {
  const info = classify(codes);
  const now = Date.now();
  if (info.ids.length || info.cepHint) scan.last = { ...info, at: now };
  if (!info.ids.length) return;
  const fresh = info.ids.filter(id => now - (scan.seen.get(id) || 0) > 3500);
  info.ids.forEach(id => scan.seen.set(id, now));
  if (!fresh.length || now < scan.cool) return;
  if (scan.mode === 'add') {
    const known = info.ids.map(id => codeIdx.get(id)).find(Boolean);
    if (known) {
      const s = getStop(known); feedback('dup');
      addFeed({ text: `Já bipado: ${s ? (s.num ? s.num + ' · ' : '') + line1(s) : ''}`, cls: 'warn', icon: 'alert' });
      scan.cool = now + 1200;
      return;
    }
    if (!S.settings.autoScan) { hint('Código lido. Toque no botão para capturar.'); return; }
    scan.cool = now + 1400;
    capture(info);
  } else {
    scan.cool = now + 700;
    handleFindCode(info.ids);
  }
}

function handleFindCode(ids) {
  const sid = ids.map(id => codeIdx.get(id)).find(Boolean);
  const s = sid ? getStop(sid) : null;
  scan.count++; $('#scanCount').textContent = scan.count;
  if (scan.mode === 'find') {
    if (!s) { feedback('err'); bigMsg(`<div class="a">Pacote não está na rota</div><div class="s">${esc(ids[0])}</div>`, 'bad'); return; }
    feedback('find');
    const n = s.num ?? '?';
    bigMsg(`<div class="n num">${esc(n)}</div><div class="a">${esc(line1(s))}</div><div class="s">${esc(line2(s))}${pkgN(s) > 1 ? ' · ' + pkgN(s) + ' pacotes' : ''}${s.status !== 'pending' ? ' · já finalizada' : ''}</div>`, s.status === 'pending' ? '' : 'bad', 3200);
    if (S.settings.speak) speak(`${n}`);
    return;
  }
  // conferir na entrega
  const tg = getStop(scan.target);
  if (!s) { feedback('err'); bigMsg('<div class="a">Pacote não está na rota</div>', 'bad'); return; }
  if (s.id !== scan.target) {
    feedback('err');
    bigMsg(`<div class="a">Este pacote é da parada ${esc(s.num ?? '?')}</div><div class="s">${esc(line1(s))}</div>`, 'bad', 3500);
    if (S.settings.speak) speak(`Atenção, pacote da parada ${s.num ?? ''}`);
    return;
  }
  ids.forEach(id => scan.checked.add(id));
  const withCodes = tg.pkgs.filter(p => p.codes?.length);
  const ok = withCodes.filter(p => p.codes.some(c => scan.checked.has(c))).length;
  feedback('ok');
  bigMsg(`<div class="a">Pacote certo ${ico('check')}</div><div class="s">${ok} de ${withCodes.length || 1} conferido(s)</div>`, 'ok');
  if (ok >= withCodes.length) {
    setTimeout(async () => {
      closeScanner();
      if (await ask({ title: 'Tudo conferido', text: 'Marcar esta parada como entregue?', ok: 'Entregue' })) setStatus(tg.id, 'done');
    }, 900);
  }
}

async function capture(info, canvas = null) {
  const frame = canvas || scan.cam?.frame(1920);
  if (!frame) { toast('Câmera ainda não está pronta'); return; }
  flash(); feedback('ok');
  scan.count++; $('#scanCount').textContent = scan.count;
  const blob = await toBlob(frame, 'image/jpeg', 0.9);
  const thumb = await toBlob(scaleCanvas(frame, 800), 'image/jpeg', 0.6);
  const pk = { id: uid('k'), codes: info.ids || [], at: Date.now(), photo: !!thumb };
  if (thumb) idb.set('ph:' + pk.id, thumb);
  const s = makeStop({ proc: 'read', pkgs: [pk] });
  S.stops.push(s);
  markDirty();
  commit();
  addFeed({ stopId: s.id });
  readQ.push(() => processCapture(s.id, blob, info));
}
function shutter() {
  const l = scan.last && Date.now() - scan.last.at < 2000 ? scan.last : { ids: [], dm: null, cepHint: null };
  const known = (l.ids || []).map(id => codeIdx.get(id)).find(Boolean);
  if (known) { feedback('dup'); addFeed({ text: 'Esse pacote já foi bipado', cls: 'warn', icon: 'alert' }); return; }
  (l.ids || []).forEach(id => scan.seen.set(id, Date.now()));
  scan.cool = Date.now() + 1400;
  capture(l);
}
async function fromPhoto(file) {
  if (!file) return;
  try {
    const c = await blobToCanvas(file);
    const codes = await detectInImage(c);
    const info = classify(codes);
    if (scan.mode !== 'add') { if (info.ids.length) handleFindCode(info.ids); else toast('Nenhum código encontrado na foto'); return; }
    const known = info.ids.map(id => codeIdx.get(id)).find(Boolean);
    if (known) { toast('Esse pacote já foi bipado'); return; }
    await capture(info, c);
  } catch { toast('Não consegui abrir a foto'); }
}

function addFeed(item) { scan.feed.unshift(item); scan.feed = scan.feed.slice(0, 3); scanFeedRender(); }
function scanFeedRender() {
  if (!scan.close) return;
  const q = readQ.size;
  $('#scanFeed').innerHTML = scan.feed.map(it => {
    if (!it.stopId) return `<div class="feed">${ico(it.icon || 'alert', 'i ' + (it.cls || ''))}<span class="t">${esc(it.text)}</span></div>`;
    let s = getStop(it.stopId), merged = false;
    if (!s && scan.merged.has(it.stopId)) { s = getStop(scan.merged.get(it.stopId)); merged = true; }
    if (!s) return '';
    if (s.proc === 'read') return `<div class="feed"><span class="spin"></span><span class="t">Lendo etiqueta…${q > 1 ? ` (${q} na fila)` : ''}</span></div>`;
    if (s.proc === 'geo') return `<div class="feed"><span class="spin"></span><span class="t">${esc(line1(s))}</span></div>`;
    const warn = s.review?.length;
    return `<div class="feed">${ico(warn ? 'alert' : 'check', 'i ' + (warn ? 'warn' : 'ok'))}<span class="t">${esc(line1(s))}${merged ? ` · junto (${pkgN(s)} pac.)` : ''}${warn ? ' · conferir' : ''}</span></div>`;
  }).join('');
}

// ======================= otimização =======================
let worker = null;
function solveAsync(payload) {
  const local = () => { const r = solveRoute(payload); r.baseline = routeCost(payload.matrix, payload.start, nearestOrder(payload.matrix, payload.start, payload.stops), payload.end); return r; };
  return new Promise(res => {
    try {
      if (!worker) worker = new Worker(new URL('./solver-worker.js', import.meta.url), { type: 'module' });
      const id = Math.random();
      const t = setTimeout(() => { worker?.terminate(); worker = null; res(local()); }, (payload.timeMs || 1500) + 8000);
      worker.onmessage = e => { if (e.data?.id !== id) return; clearTimeout(t); e.data.error ? res(local()) : res(e.data.result); };
      worker.onerror = () => { clearTimeout(t); worker = null; res(local()); };
      worker.postMessage({ id, payload });
    } catch { res(local()); }
  });
}

async function startPoint() {
  const st = S.settings;
  if (st.startMode === 'fixed' && st.startFixed) return st.startFixed;
  try { const p = await gps(9000); return { lat: p.lat, lng: p.lng, label: 'Minha localização' }; }
  catch {
    if (st.startFixed) { toast('Sem GPS: saindo do endereço fixo'); return st.startFixed; }
    toast('Sem GPS: a rota começa pela parada mais conveniente');
    return null;
  }
}

async function optimize() {
  if (ui.busy) return;
  const procN = S.stops.filter(s => s.proc).length;
  if (procN && !(await ask({ title: 'Ainda lendo etiquetas', text: `${plural(procN, 'pacote ainda está', 'pacotes ainda estão')} sendo processado(s). Otimizar agora? Eles entram no fim da lista.`, ok: 'Otimizar' }))) return;
  const pend = S.stops.filter(s => s.status === 'pending' && !s.proc);
  const geo = pend.filter(hasPos), nogeo = pend.filter(s => !hasPos(s));
  if (!geo.length) { toast('Nenhuma parada localizada no mapa ainda'); return; }
  showBusy('Pegando sua localização…');
  try {
    const start = await startPoint();
    const pts = (start ? [start] : []).concat(geo);
    const off = start ? 1 : 0;
    updateBusy('Calculando trajetos pelas ruas…', 0);
    const mx = await travelMatrix(pts.map(p => ({ lat: p.lat, lng: p.lng })), p => updateBusy(null, p));
    updateBusy('Encontrando a melhor ordem…');
    const stops = geo.map((_, i) => i + off);
    const priority = geo.map((s, i) => (s.priority ? i + off : -1)).filter(i => i >= 0);
    const end = start && S.settings.endMode === 'return' ? 0 : -1;
    let res;
    if (S.settings.order === 'near' && start) {
      // "do mais perto pro mais longe": sempre a parada mais próxima de onde você está (prioridades primeiro)
      const rest = stops.filter(i => !priority.includes(i));
      const o1 = nearestOrder(mx.dur, 0, priority);
      const order = [...o1, ...nearestOrder(mx.dur, o1.length ? o1[o1.length - 1] : 0, rest)];
      res = { order, cost: routeCost(mx.dur, 0, order, end), baseline: 0 };
    } else res = await solveAsync({ matrix: mx.dur, start: start ? 0 : -1, end, stops, priority, timeMs: Math.min(2500, 400 + geo.length * 12) });
    const base = Math.max(0, ...S.stops.filter(s => s.status !== 'pending' && s.num).map(s => s.num));
    let prev = start ? 0 : -1, totD = 0, totT = 0;
    res.order.forEach((mi, k) => {
      const s = geo[mi - off];
      s.ord = k + 1; s.num = base + k + 1;
      const t = prev >= 0 ? mx.dur[prev][mi] : 0, d = prev >= 0 ? mx.dist[prev][mi] : 0;
      s.leg = { t, d }; totT += t; totD += d; prev = mi;
    });
    let back = null;
    if (end === 0 && prev > 0) { back = { t: mx.dur[prev][0], d: mx.dist[prev][0] }; totT += back.t; totD += back.d; }
    nogeo.forEach((s, k) => { s.ord = geo.length + k + 1; s.num = base + geo.length + k + 1; s.leg = null; });
    S.route = { at: Date.now(), start: start ? { lat: start.lat, lng: start.lng, label: start.label || '' } : null, endMode: S.settings.endMode,
      dist: totD, dur: totT, back, source: mx.source, gain: res.baseline > 0 ? Math.max(0, 1 - res.cost / res.baseline) : 0, line: null, dirty: false };
    commit();
    hideBusy();
    toast(`Rota pronta: ${fmtDist(totD)} · ${fmtDur(totT)} rodando${mx.source !== 'osrm' ? ' (estimativa sem internet)' : ''}`);
    if (nogeo.length) setTimeout(() => toast(`${plural(nogeo.length, 'parada sem localização ficou', 'paradas sem localização ficaram')} no fim: confira`), 3400);
    const seq = [...(start ? [start] : []), ...pending().filter(hasPos), ...(end === 0 ? [start] : [])];
    routeLine(seq).then(r => { if (r && S.route && !S.route.dirty) { S.route.line = r.line; save(); renderMap(); } }).catch(() => {});
  } catch (e) {
    hideBusy();
    toast('Não foi possível otimizar: ' + (e.message || e));
  }
}

// ======================= ações de parada =======================
function setStatus(id, status, reason = '') {
  const s = getStop(id);
  if (!s) return;
  const prev = { status: s.status, reason: s.reason, doneAt: s.doneAt };
  s.status = status; s.reason = reason; s.doneAt = status === 'pending' ? null : Date.now();
  commit();
  if (S.settings.vibrate) vibrate(30);
  toast(status === 'done' ? `Parada ${s.num ?? ''} entregue` : status === 'failed' ? `Parada ${s.num ?? ''}: não entregue` : 'Parada reaberta',
    { action: 'Desfazer', onAction: () => { Object.assign(s, prev); commit(); } });
}
function failSheet(id) {
  const reasons = ['Ninguém em casa', 'Endereço não encontrado', 'Destinatário recusou', 'Local fechado', 'Sem acesso / área de risco', 'Pacote avariado'];
  openSheet('Por que não entregou?', `<div class="menu">${reasons.map(r => `<button data-r="${esc(r)}">${ico('alert')}${esc(r)}</button>`).join('')}</div>
    <label class="f" for="failOther">Outro motivo</label><div class="row"><input class="in" id="failOther" maxlength="80" style="flex:3"><button class="btn primary" id="failOk">Salvar</button></div>`,
  (bd, sh) => {
    bd.addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) { sh.close(); setStatus(id, 'failed', b.dataset.r); } });
    $('#failOk', bd).onclick = () => { const v = $('#failOther', bd).value.trim(); sh.close(); setStatus(id, 'failed', v || 'Outro'); };
  });
}
function doNext(id) {
  const s = getStop(id); if (!s) return;
  const min = Math.min(...pending().map(x => x.ord ?? 1e9));
  s.ord = (isFinite(min) ? min : 1) - 1;
  recalcLegs(); commit(); toast(`Parada ${s.num ?? ''} é a próxima`);
}
function skip(id) {
  const s = getStop(id); if (!s) return;
  const max = Math.max(0, ...pending().map(x => x.ord ?? 0));
  s.ord = max + 1;
  recalcLegs(); commit(); toast(`Parada ${s.num ?? ''} foi para o fim`, { action: 'Desfazer', onAction: () => { s.ord = Math.min(...pending().map(x => x.ord ?? 1e9)) - 1; recalcLegs(); commit(); } });
}
// após mudar a ordem manualmente, refaz os trechos por estimativa
function recalcLegs() {
  let prev = S.route?.start || null;
  for (const s of pending()) {
    if (!hasPos(s)) { s.leg = null; continue; }
    if (prev && hasPos(prev)) {
      const d = Math.hypot((s.lat - prev.lat) * 111000, (s.lng - prev.lng) * 111000 * Math.cos(s.lat * Math.PI / 180)) * 1.35;
      if (!s.leg || s._legFrom !== (prev.id || 'start')) s.leg = { t: d / (24 / 3.6) + 20, d };
    }
    s._legFrom = prev?.id || 'start';
    prev = s;
  }
}
async function removeStop(id) {
  const s = getStop(id); if (!s) return;
  if (!(await ask({ title: 'Excluir parada?', text: line1(s), ok: 'Excluir', danger: true }))) return;
  const idx = S.stops.indexOf(s);
  S.stops.splice(idx, 1); markDirty(); commit();
  toast('Parada excluída', { action: 'Desfazer', onAction: () => { S.stops.splice(Math.min(idx, S.stops.length), 0, s); commit(); } });
  setTimeout(() => { if (!getStop(id)) s.pkgs.forEach(p => idb.del('ph:' + p.id)); }, 8000);
}
function navUrl(s) {
  const addr = fullAddress(s);
  const ll = hasPos(s) ? `${s.lat.toFixed(6)},${s.lng.toFixed(6)}` : '';
  // Endereço completo → o app de navegação acha a entrada certa da rua; pino ajustado à mão ou sem rua/número → coordenadas
  const useLL = ll && (s.prec === 'manual' || !s.street || !s.number);
  switch (S.settings.nav) {
    case 'waze': return useLL ? `https://waze.com/ul?ll=${ll}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(addr)}&navigate=yes`;
    case 'apple': return `https://maps.apple.com/?daddr=${encodeURIComponent(useLL ? ll : addr)}&dirflg=d`;
    default: return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(useLL ? ll : addr)}&travelmode=driving`;
  }
}
const telUrl = p => 'tel:' + onlyDigits(p);

// ======================= folha da parada (ver / editar) =======================
const PREC = { house: ['ok', 'Local exato (número)'], manual: ['ok', 'Local ajustado por você'], street: ['warn', 'Aproximado (rua)'], cep: ['warn', 'Aproximado (CEP)'], none: ['bad', 'Não localizado'] };
function openStop(id) {
  const s = getStop(id);
  if (!s) return;
  const urls = [];
  const prec = PREC[s.prec] || (s.proc ? ['', 'Localizando…'] : PREC.none);
  const codes = s.pkgs.flatMap(p => p.codes || []);
  const raw = s.pkgs.map(p => p.raw).filter(Boolean).join('\n——\n');
  const title = s.num ? `Parada ${s.num}` : 'Parada';
  const ufOpts = ['', ...UFS].map(u => `<option ${u === s.state ? 'selected' : ''}>${u}</option>`).join('');
  const html = `
    ${s.status !== 'pending' ? `<div class="banner ${s.status === 'done' ? '' : 'warn'}">${ico(s.status === 'done' ? 'check' : 'alert')}<span class="grow">${s.status === 'done' ? 'Entregue' : 'Não entregue'}${s.reason ? ': ' + esc(s.reason) : ''}${s.doneAt ? ' às ' + fmtClock(s.doneAt) : ''}</span></div>` : ''}
    ${s.review?.length ? `<div class="banner warn">${ico('alert')}<span class="grow">${s.review.map(esc).join('<br>')}</span></div>` : ''}
    <div class="photos" id="ph"></div>
    <form id="stopForm" autocomplete="off">
      <label class="f" for="f-street">Rua</label><input class="in" id="f-street" value="${esc(s.street)}" autocapitalize="words">
      <div class="grid3"><div><label class="f" for="f-number">Número</label><input class="in" id="f-number" value="${esc(s.number)}" inputmode="text"></div>
        <div><label class="f" for="f-complement">Complemento</label><input class="in" id="f-complement" value="${esc(s.complement)}"></div></div>
      <div class="grid2"><div><label class="f" for="f-neighborhood">Bairro</label><input class="in" id="f-neighborhood" value="${esc(s.neighborhood)}"></div>
        <div><label class="f" for="f-cep">CEP</label><div class="row" style="flex-wrap:nowrap"><input class="in" id="f-cep" value="${esc(fmtCEP(s.cep))}" inputmode="numeric" maxlength="9"><button type="button" class="btn" id="cepGo" aria-label="Buscar CEP" style="padding:0 12px">${ico('search')}</button></div></div></div>
      <div class="grid3" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)"><div><label class="f" for="f-city">Cidade</label><input class="in" id="f-city" value="${esc(s.city)}"></div>
        <div><label class="f" for="f-state">UF</label><select class="in" id="f-state">${ufOpts}</select></div></div>
      <div class="grid2"><div><label class="f" for="f-recipient">Destinatário</label><input class="in" id="f-recipient" value="${esc(s.recipient)}"></div>
        <div><label class="f" for="f-phone">Telefone</label><input class="in" id="f-phone" value="${esc(s.phone)}" inputmode="tel"></div></div>
      <label class="f" for="f-notes">Observações</label><textarea class="in" id="f-notes" rows="2">${esc(s.notes)}</textarea>
      <div class="switch"><span>Pacotes nesta parada${codes.length ? `<small>${codes.map(esc).join(' · ')}</small>` : ''}</span>
        <div class="stepper"><button type="button" id="pkMinus" aria-label="Menos um pacote">−</button><output id="pkN" class="num">${pkgN(s)}</output><button type="button" id="pkPlus" aria-label="Mais um pacote">+</button></div></div>
      <label class="switch"><span>Prioridade<small>Entregar antes das outras</small></span><input type="checkbox" id="f-priority" ${s.priority ? 'checked' : ''}></label>
      <div class="switch"><span>Localização<small><span class="chip ${prec[0]}">${prec[1]}</span></small></span><button type="button" class="btn" id="pinGo">${ico('pin')} Ajustar no mapa</button></div>
      <div class="row" style="margin-top:14px"><button class="btn primary big" type="submit">Salvar</button></div>
    </form>
    <div class="menu" style="margin-top:10px">
      ${hasPos(s) || s.street ? `<a href="${esc(navUrl(s))}" target="_blank" rel="noopener">${ico('nav')} Navegar até aqui</a>` : ''}
      ${s.phone ? `<a href="${esc(telUrl(s.phone))}">${ico('phone')} Ligar ${esc(s.phone)}</a>` : ''}
      ${s.status === 'pending' ? `<button data-a="next">${ico('skip')} Fazer esta a seguir</button><button data-a="done">${ico('check')} Marcar entregue</button><button data-a="fail">${ico('x')} Não entregue</button>`
        : `<button data-a="reopen">${ico('undo')} Reabrir parada</button>`}
      <button data-a="del" class="danger">${ico('trash')} Excluir parada</button>
    </div>
    ${raw ? `<details class="raw"><summary>Texto lido da etiqueta</summary><pre>${esc(raw)}</pre></details>` : ''}`;
  openSheet(esc(title), html, (bd, sh) => {
    // fotos
    const ph = $('#ph', bd);
    s.pkgs.filter(p => p.photo).forEach(async p => {
      const b = await idb.get('ph:' + p.id);
      if (!b) return;
      const u = URL.createObjectURL(b); urls.push(u);
      const img = document.createElement('img'); img.src = u; img.alt = 'Foto da etiqueta';
      img.onclick = () => viewPhoto(u);
      ph.append(img);
    });
    let n = pkgN(s);
    $('#pkMinus', bd).onclick = () => { n = Math.max(1, n - 1); $('#pkN', bd).textContent = n; };
    $('#pkPlus', bd).onclick = () => { n = Math.min(99, n + 1); $('#pkN', bd).textContent = n; };
    $('#cepGo', bd).onclick = async () => {
      const c = await lookupCEP($('#f-cep', bd).value).catch(() => null);
      if (!c || c.notFound) { toast(c?.notFound ? 'CEP não encontrado' : 'Sem resposta do CEP agora'); return; }
      if (c.street) $('#f-street', bd).value = c.street;
      if (c.neighborhood) $('#f-neighborhood', bd).value = c.neighborhood;
      $('#f-city', bd).value = c.city; $('#f-state', bd).value = c.state;
      toast('Endereço do CEP preenchido');
    };
    const read = () => Object.fromEntries([...ADDR, 'recipient', 'phone', 'notes'].map(k => [k, ($('#f-' + k, bd)?.value || '').trim()]));
    const apply = () => {
      const v = read(); v.cep = onlyDigits(v.cep);
      const st = getStop(id); if (!st) return null;
      const changed = ADDR.some(k => String(st[k] || '') !== String(v[k] || ''));
      if (String(st.cep) !== v.cep) delete st._cepChecked;
      Object.assign(st, v, { priority: $('#f-priority', bd).checked });
      while (st.pkgs.length < n) st.pkgs.push({ id: uid('k'), codes: [], at: Date.now() });
      while (st.pkgs.length > n) { const i = st.pkgs.map(p => !p.codes?.length && !p.photo).lastIndexOf(true); if (i < 0) break; st.pkgs.splice(i, 1); }
      if (changed) {
        dropReview(st, 'Rua não identificada'); dropReview(st, 'Número não identificado'); dropReview(st, 'Cidade/CEP não identificados');
        dropReview(st, 'Rua lida difere da rua do CEP'); dropReview(st, 'Não consegui ler a etiqueta: digite o endereço');
        if (st.prec !== 'manual') { st.lat = null; st.lng = null; st.prec = null; }
        markDirty();
      }
      if (st.priority !== s.priority) markDirty();
      commit();
      if (changed && st.prec !== 'manual') geoQ.push(() => resolveStop(id));
      return st;
    };
    $('#stopForm', bd).onsubmit = e => { e.preventDefault(); apply(); sh.close(); toast('Parada salva'); };
    $('#pinGo', bd).onclick = () => { apply(); sh.close(); startPinEdit(id); };
    bd.addEventListener('click', async e => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'del') { sh.close(); removeStop(id); }
      else if (a === 'next') { sh.close(); doNext(id); }
      else if (a === 'done') { sh.close(); setStatus(id, 'done'); }
      else if (a === 'fail') { sh.close(); failSheet(id); }
      else if (a === 'reopen') { sh.close(); setStatus(id, 'pending'); }
    });
  }, { onClose: () => setTimeout(() => urls.forEach(u => URL.revokeObjectURL(u)), 500) });
}
function viewPhoto(url) {
  const v = document.createElement('div'); v.className = 'photoview';
  v.innerHTML = `<img src="${url}" alt="Foto da etiqueta"><button class="iconbtn" aria-label="Fechar">${ico('x')}</button>`;
  document.body.append(v);
  const close = pushLayer(() => v.remove());
  v.querySelector('button').onclick = e => { e.stopPropagation(); close(); };
  v.querySelector('img').onclick = () => v.classList.toggle('zoom');
}

// ======================= mapa =======================
async function ensureMap() {
  if (!ui.map) ui.map = new RouteMap($('#map'));
  try { await ui.map.init(); } catch (e) {
    console.warn('mapa', e);
    if (!ui.map.map) $('#map').innerHTML = `<div style="padding:24px;text-align:center">Não foi possível abrir o mapa${navigator.onLine ? '' : ' (sem internet)'}.</div>`;
    ui.map = null; return null;
  }
  return ui.map;
}
async function renderMap(fit = false) {
  if (!(ui.tab === 'map' || wide())) return;
  const m = await ensureMap(); if (!m) return;
  m.invalidate();
  const cur = pending()[0];
  m.render({
    stops: S.stops.map(s => ({ id: s.id, lat: s.lat, lng: s.lng, num: s.num ?? (s.status === 'pending' ? '' : ''), status: s.status, label: line1(s), current: ui.tab === 'drive' ? false : false, review: !!s.review?.length && s.status === 'pending' }))
      .map(x => ({ ...x, current: cur && x.id === cur.id && optimized() })),
    start: S.route?.start || null, line: optimized() ? S.route?.line : null, me: ui.me, onPick: id => openStop(id), fit,
    bottom: wide() ? 0 : ($('#actions')?.offsetHeight || 0),
  });
}
async function startPinEdit(id) {
  const s = getStop(id); if (!s) return;
  setTab('map');
  const m = await ensureMap(); if (!m) return;
  m.invalidate();
  const b = bias();
  m.editPin(hasPos(s) ? s.lat : b?.lat, hasPos(s) ? s.lng : b?.lng);
  const ban = $('#mapBanner');
  ban.hidden = false;
  ban.innerHTML = `<span class="grow"><b>Arraste o pino</b> ou toque no mapa no local certo de<br>${esc(line1(s))}</span><button class="btn" id="pinCancel">Cancelar</button><button class="btn primary" id="pinOk">Salvar</button>`;
  document.body.classList.add('pinedit');
  const close = pushLayer(() => { m.stopEdit(); ban.hidden = true; document.body.classList.remove('pinedit'); });
  $('#pinCancel').onclick = () => close();
  $('#pinOk').onclick = () => {
    const p = m.editPos(); const st = getStop(id);
    if (p && st) {
      Object.assign(st, { lat: p.lat, lng: p.lng, prec: 'manual' });
      dropReview(st, 'Endereço não localizado no mapa'); dropReview(st, 'Sem internet: localizar depois');
      rememberPin(st, p.lat, p.lng); markDirty(); commit();
      toast('Local salvo. O app vai lembrar deste endereço');
    }
    close();
  };
}

// ======================= telas =======================
function setTab(t) {
  ui.tab = t;
  $('#app').dataset.tab = t;
  $$('.tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  $('#v-plan').hidden = t === 'drive';
  $('#v-drive').hidden = t !== 'drive';
  keepAwake(t === 'drive');
  watchGPS(t === 'drive' || t === 'map' || wide());
  if (t === 'drive' && !ui.me) gps(8000).catch(() => {});
  render();
  if (t === 'map') renderMap();
  $('#panel').scrollTop = 0;
}

function render() {
  renderHeader();
  if (ui.tab === 'drive') renderDrive(); else renderPlan();
  renderActions();
  if (ui.tab === 'map' || wide()) renderMap();
  scanFeedRender();
}

function renderHeader() {
  const pend = pending(), pk = pend.reduce((a, s) => a + pkgN(s), 0);
  const el = $('#summary');
  if (!S.stops.length) { el.innerHTML = 'Nenhuma parada'; return; }
  if (!pend.length) { const d = S.stops.filter(s => s.status === 'done').length; el.innerHTML = `<strong>Rota concluída</strong><br>${plural(d, 'entrega', 'entregas')}`; return; }
  const r = optimized() ? remaining() : null;
  el.innerHTML = `<strong>${plural(pend.length, 'parada', 'paradas')}</strong><br>${plural(pk, 'pacote', 'pacotes')}${r && pend.length ? ' · ' + fmtDist(r.d) : ''}`;
}

const EMPTY_SVG = `<svg viewBox="0 0 260 150" aria-hidden="true">
  <path d="M26 118C80 118 64 44 126 44s70 66 108-14" fill="none" stroke="var(--brand)" stroke-width="5" stroke-linecap="round" stroke-dasharray="1 11"/>
  <g font-family="system-ui,sans-serif" font-weight="800" font-size="13" text-anchor="middle" fill="#fff">
    <path d="M26 122s-14-12-14-24a14 14 0 0 1 28 0c0 12-14 24-14 24z" fill="var(--ink)"/><text x="26" y="103">1</text>
    <path d="M126 48s-14-12-14-24a14 14 0 0 1 28 0c0 12-14 24-14 24z" fill="var(--brand)"/><text x="126" y="29">2</text>
    <path d="M234 34s-14-12-14-24a14 14 0 0 1 28 0c0 12-14 24-14 24z" fill="var(--brand)"/><text x="234" y="15">3</text>
  </g>
  <g transform="translate(150 86)"><rect width="74" height="54" rx="6" fill="#C8955F"/><rect x="8" y="10" width="40" height="30" rx="3" fill="#fff"/>
    <path d="M13 15v20M17 15v20M20 15v20M25 15v20M28 15v20M33 15v20M37 15v20M42 15v20" stroke="#1C1917" stroke-width="2"/><path d="M0 22h74" stroke="#A97743" stroke-width="3"/></g>
</svg>`;

function renderPlan() {
  const el = $('#planBody');
  if (!S.stops.length) {
    el.innerHTML = `<div class="empty">${EMPTY_SVG}<h2>Bipe os pacotes e saia rodando</h2>
      <p>A câmera lê o código e o endereço da etiqueta. O RotaBip monta a ordem que gasta menos tempo e te guia parada por parada.</p>
      <div class="steps"><div><b>1</b>Bipe cada pacote (ou digite rua e número / CEP)</div><div><b>2</b>Toque em <strong>&nbsp;Otimizar rota</strong></div><div><b>3</b>Entregue seguindo a ordem, com um toque para navegar</div></div></div>`;
    return;
  }
  const pend = pending(), fin = finished(), eta = optimized() ? etas() : new Map();
  let h = '';
  if (S.day !== today()) h += `<div class="banner warn">${ico('clock')}<span class="grow">Estas paradas são de outro dia.</span><button class="btn" data-act="keepday">Manter</button><button class="btn primary" data-act="newroute">Nova rota</button></div>`;
  const st = S.settings;
  const startTxt = st.startMode === 'fixed' && st.startFixed ? st.startFixed.label : 'Minha localização (GPS)';
  h += `<button class="card startcard" data-act="settings">${ico('gps')}<span style="flex:1"><span class="k">Saída</span><br><span class="v">${esc(startTxt)}</span></span><span style="flex:1"><span class="k">Fim</span><br><span class="v">${st.endMode === 'return' ? 'Volta para a saída' : 'Na última entrega'}</span></span>${ico('chev')}</button>`;
  if (optimized() && pend.length) {
    const r = remaining(), end = Date.now() + r.t * 1000;
    h += `<div class="stats"><div class="card stat"><div class="k">Distância</div><div class="v num">${fmtDist(r.d)}</div></div><div class="card stat"><div class="k">Tempo total</div><div class="v num">${fmtDur(r.t)}</div></div><div class="card stat"><div class="k">Termina</div><div class="v num">~${fmtClock(end)}</div></div></div>`;
    if (S.route.gain > 0.02) h += `<div class="save">${ico('route', 'i')} Rota ${Math.round(S.route.gain * 100)}% mais rápida que ir sempre no mais próximo</div>`;
  } else if (S.route?.dirty && pend.length) {
    h += `<div class="banner">${ico('route')}<span class="grow">A lista mudou. Otimize de novo para atualizar a ordem.</span></div>`;
  }
  const rev = pend.filter(s => s.review?.length && !s.proc).length;
  if (rev) h += `<div class="banner warn">${ico('alert')}<span class="grow">${plural(rev, 'endereço precisa', 'endereços precisam')} de conferência. Toque para corrigir.</span></div>`;
  const pk = pend.reduce((a, s) => a + pkgN(s), 0);
  h += `<div class="sec"><span>${plural(pend.length, 'parada', 'paradas')} · ${plural(pk, 'pacote', 'pacotes')}</span>${optimized() && pend.some(s => s.pkgs.some(p => p.codes?.length)) ? `<button class="btn ghost" data-act="sortpk" style="min-height:36px;padding:0 6px">${ico('sort')} Organizar pacotes</button>` : ''}</div>`;
  h += `<div class="list">${pend.map((s, i) => stopRow(s, i, eta)).join('')}</div>`;
  if (fin.length) h += `<div class="sec"><span>Finalizadas (${fin.length})</span></div><div class="list">${fin.map((s, i) => stopRow(s, i, eta)).join('')}</div>`;
  el.innerHTML = h;
}

function stopRow(s, i, eta) {
  let badge;
  if (s.proc) badge = `<span class="badge proc"><span class="spin"></span></span>`;
  else if (s.status === 'done') badge = `<span class="badge done">${ico('check')}</span>`;
  else if (s.status === 'failed') badge = `<span class="badge failed">${ico('x')}</span>`;
  else if (s.num != null && optimized()) badge = `<span class="badge num">${s.num}</span>`;
  else badge = `<span class="badge new num">${s.num ?? i + 1}</span>`;
  const l1 = s.proc === 'read' ? 'Lendo etiqueta…' : line1(s);
  const l2 = s.proc === 'geo' ? 'Localizando no mapa…' : (line2(s) || (s.cep ? 'CEP ' + fmtCEP(s.cep) : ''));
  const chips = [];
  if (pkgN(s) > 1) chips.push(`<span class="chip brand">${ico('box')}${pkgN(s)} pacotes</span>`);
  if (s.priority && s.status === 'pending') chips.push(`<span class="chip brand">${ico('star')}Prioridade</span>`);
  if (s.status === 'pending' && !s.proc && s.review?.length) chips.push(`<span class="chip warn">${ico('alert')}${esc(s.review[0])}</span>`);
  else if (s.status === 'pending' && !s.proc && !hasPos(s)) chips.push(`<span class="chip bad">${ico('pin')}Sem localização</span>`);
  if (s.status === 'failed' && s.reason) chips.push(`<span class="chip bad">${esc(s.reason)}</span>`);
  if (s.recipient && s.status === 'pending') chips.push(`<span class="chip">${ico('user')}${esc(s.recipient.split(' ')[0])}</span>`);
  let side = '';
  if (s.status === 'pending' && eta.has(s.id)) side = `<div class="side"><strong class="num">${fmtClock(eta.get(s.id))}</strong>${s.leg ? fmtDist(s.leg.d) : ''}</div>`;
  else if (s.status !== 'pending' && s.doneAt) side = `<div class="side num">${fmtClock(s.doneAt)}</div>`;
  return `<button class="stop ${s.status}" data-act="stop" data-id="${s.id}">${badge}<span class="main"><span class="l1">${esc(l1)}</span><span class="l2" style="display:block">${esc(l2)}</span>${chips.length ? `<span class="meta">${chips.join('')}</span>` : ''}</span>${side}</button>`;
}

function renderDrive() {
  const el = $('#v-drive');
  const pend = pending(), total = S.stops.length;
  if (!total) {
    el.innerHTML = `<div class="empty">${EMPTY_SVG}<h2>Nenhuma parada ainda</h2><p>Bipe os pacotes ou digite os endereços na aba Paradas.</p><button class="btn primary big" data-act="scan">${ico('scan')} Bipar pacotes</button></div>`;
    return;
  }
  const done = S.stops.filter(s => s.status === 'done').length, failed = S.stops.filter(s => s.status === 'failed').length;
  const pct = Math.round(((done + failed) / total) * 100);
  if (!pend.length) {
    const first = Math.min(...finished().map(s => s.doneAt || Date.now())), last = Math.max(...finished().map(s => s.doneAt || 0));
    el.innerHTML = `<div class="card done-all">${EMPTY_SVG}<h2>Rota concluída</h2><p>${plural(done, 'entrega feita', 'entregas feitas')}${failed ? ` · ${plural(failed, 'não entregue', 'não entregues')}` : ''}${last > first ? ` · ${fmtDur((last - first) / 1000)} entre a primeira e a última` : ''}</p>
      <div class="row"><button class="btn" data-act="export">${ico('down')} Exportar planilha</button><button class="btn primary" data-act="newroute">Nova rota</button></div></div>`;
    return;
  }
  const cur = pend[0], eta = optimized() ? etas() : new Map(), r = optimized() ? remaining() : null;
  const codes = cur.pkgs.flatMap(p => p.codes || []);
  let h = '';
  if (!optimized()) h += `<div class="banner">${ico('route')}<span class="grow">A ordem ainda não foi otimizada.</span><button class="btn primary" data-act="optimize">Otimizar</button></div>`;
  h += `<div style="display:flex;justify-content:space-between;font-size:14px;font-weight:650"><span>${done + failed} de ${total} finalizadas</span><span class="num">${r ? `faltam ${fmtDist(r.d)} · ${fmtDur(r.t)}` : ''}</span></div>
    <div class="progress" aria-label="Progresso ${pct}%"><i style="width:${pct}%"></i></div>`;
  h += `<div class="card next">
    <div class="k"><span>${cur.num != null ? 'PARADA ' + cur.num : 'PRÓXIMA PARADA'}</span><span class="num">${eta.has(cur.id) ? 'chegada ~' + fmtClock(eta.get(cur.id)) : ''}</span></div>
    <h2>${esc(line1(cur))}</h2><div class="sub">${esc(line2(cur) || (cur.cep ? 'CEP ' + fmtCEP(cur.cep) : ''))}</div>
    <div class="info">
      ${cur.recipient ? `<div>${ico('user')}<span>${esc(cur.recipient)}</span></div>` : ''}
      <div>${ico('box')}<span>${plural(pkgN(cur), 'pacote', 'pacotes')}${codes.length ? ' · ' + codes.map(esc).join(', ') : ''}</span></div>
      ${cur.notes ? `<div>${ico('note')}<span>${esc(cur.notes)}</span></div>` : ''}
      ${cur.review?.length ? `<div style="color:var(--warn)">${ico('alert')}<span>${cur.review.map(esc).join(' · ')}</span></div>` : ''}
      ${hasPos(cur) && cur.prec !== 'house' && cur.prec !== 'manual' ? `<div style="color:var(--muted);font-size:13px">${ico('pin')}<span>Posição aproximada no mapa: o app de navegação busca pelo endereço.</span></div>` : ''}
    </div>
    <a class="btn primary big" style="width:100%" href="${esc(navUrl(cur))}" target="_blank" rel="noopener" data-act="navigate">${ico('nav')} Navegar</a>
    <div class="row" style="margin-top:8px"><button class="btn ok big" data-act="done" data-id="${cur.id}">${ico('check')} Entregue</button><button class="btn bad big" data-act="fail" data-id="${cur.id}">${ico('x')} Não entregue</button></div>
    <div class="tools">
      ${codes.length ? `<button class="btn" data-act="confirm" data-id="${cur.id}">${ico('scan')} Conferir</button>` : ''}
      ${cur.phone ? `<a class="btn" href="${esc(telUrl(cur.phone))}">${ico('phone')} Ligar</a>` : ''}
      <button class="btn" data-act="skip" data-id="${cur.id}">${ico('skip')} Pular</button>
      <button class="btn" data-act="stop" data-id="${cur.id}">${ico('edit')} Detalhes</button>
    </div>
  </div>`;
  const next = pend.slice(1, 6);
  if (next.length) h += `<div class="sec"><span>Depois</span><button class="btn ghost" data-act="optimize" style="min-height:36px;padding:0 6px">${ico('route')} Reotimizar daqui</button></div><div class="list">${next.map((s, i) => stopRow(s, i + 1, eta)).join('')}</div>`;
  if (pend.length > 6) h += `<p style="text-align:center;color:var(--muted);font-size:14px">+ ${plural(pend.length - 6, 'parada', 'paradas')} na aba Paradas</p>`;
  el.innerHTML = h;
}

function renderActions() {
  const el = $('#actions');
  if (ui.tab === 'drive') { el.innerHTML = ''; return; }
  const pend = pending();
  if (!S.stops.length) { el.innerHTML = `<button class="btn primary big" data-act="scan" style="padding:0 28px">${ico('scan')} Bipar pacotes</button>`; return; }
  let main = '';
  if (pend.length && !optimized()) main = `<button class="btn primary big wide" data-act="optimize">${ico('route')} Otimizar rota</button>`;
  else if (pend.length) main = `<button class="btn dark big wide" data-act="go">${ico('go')} Começar entregas</button>`;
  el.innerHTML = `${main}<button class="btn ${main ? '' : 'primary'} big fab" data-act="scan" aria-label="Bipar pacotes">${ico('scan')}${main ? '' : ' Bipar'}</button>`;
}

// ======================= ajustes =======================
function settingsSheet() {
  const st = S.settings;
  const seg = (k, opts) => `<div class="seg" data-k="${k}">${opts.map(([v, t]) => `<button type="button" data-v="${v}" aria-pressed="${st[k] === v}">${t}</button>`).join('')}</div>`;
  const sw = (k, t, sub) => `<label class="switch"><span>${t}${sub ? `<small>${sub}</small>` : ''}</span><input type="checkbox" data-sw="${k}" ${st[k] ? 'checked' : ''}></label>`;
  const html = `
    <div class="group">SAÍDA</div>
    ${seg('startMode', [['gps', 'Minha localização'], ['fixed', 'Endereço fixo']])}
    <div id="fixedBox" ${st.startMode === 'fixed' ? '' : 'hidden'}>
      <label class="f" for="fixedIn">Endereço de saída (depósito, casa…)</label>
      <div class="row" style="flex-wrap:nowrap"><input class="in" id="fixedIn" value="${esc(st.startFixed?.label || '')}" placeholder="Rua, número, cidade ou CEP"><button class="btn" id="fixedGo">${ico('search')}</button></div>
      <div id="fixedRes" style="font-size:13px;color:var(--muted);margin-top:6px">${st.startFixed ? 'Salvo.' : ''}</div>
    </div>
    <div class="group">FIM DA ROTA</div>
    ${seg('endMode', [['open', 'Na última entrega'], ['return', 'Voltar à saída']])}
    <div class="group">ORDEM DAS PARADAS</div>
    ${seg('order', [['best', 'Mais rápida'], ['near', 'Mais perto primeiro']])}
    <p style="font-size:13px;color:var(--muted);margin:6px 2px 0">Mais rápida: a ordem que gasta menos tempo no total (recomendado). Mais perto primeiro: vai sempre na parada mais próxima de onde você está.</p>
    <div class="group">NAVEGAR COM</div>
    ${seg('nav', [['google', 'Google Maps'], ['waze', 'Waze'], ['apple', 'Apple Mapas']])}
    <div class="switch"><span>Tempo em cada parada<small>Para calcular os horários de chegada</small></span><div class="stepper"><button type="button" id="svcM">−</button><output id="svcN" class="num">${st.svcMin} min</output><button type="button" id="svcP">+</button></div></div>
    <div class="group">LEITURA DE PACOTES</div>
    ${sw('autoScan', 'Captura automática', 'Captura a etiqueta assim que lê o código')}
    ${sw('sound', 'Som do bip')}
    ${sw('vibrate', 'Vibrar')}
    ${sw('speak', 'Falar o número da parada', 'Ao organizar os pacotes no carro')}
    <div class="group">APARÊNCIA</div>
    ${seg('theme', [['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Escuro']])}
    <div class="group">DADOS</div>
    <div class="menu">
      <button data-a="share">${ico('share')} Compartilhar lista da rota</button>
      <button data-a="export">${ico('down')} Exportar planilha (CSV)</button>
      <button data-a="paste">${ico('paste')} Colar lista de endereços</button>
      <button data-a="install" id="installBtn" ${installEvt ? '' : 'hidden'}>${ico('down')} Instalar o app no celular</button>
      <button data-a="forget">${ico('pin')} Esquecer endereços aprendidos (${memorySize()})</button>
      <button data-a="new" class="danger">${ico('trash')} Nova rota (apagar paradas)</button>
    </div>
    <p style="font-size:12px;color:var(--muted);margin-top:16px">RotaBip ${VERSION}. Mapas © OpenStreetMap. Trajetos OSRM. CEP: ViaCEP, BrasilAPI. Leitura de texto: Tesseract (no aparelho). Seus dados ficam só neste aparelho.
    ${/iphone|ipad/i.test(navigator.userAgent) && !navigator.standalone ? '<br>No iPhone: Compartilhar → Adicionar à Tela de Início para instalar.' : ''}</p>`;
  openSheet('Ajustes', html, (bd, sh) => {
    bd.addEventListener('click', e => {
      const b = e.target.closest('.seg [data-v]');
      if (b) {
        const k = b.parentElement.dataset.k;
        st[k] = b.dataset.v;
        $$('[data-v]', b.parentElement).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        if (k === 'startMode') $('#fixedBox', bd).hidden = st.startMode !== 'fixed';
        if (k === 'theme') applyTheme();
        if (k === 'endMode' || k === 'startMode' || k === 'order') markDirty();
        commit();
      }
      const a = e.target.closest('.menu [data-a]');
      if (a) {
        const act = a.dataset.a;
        if (act === 'share') shareList();
        else if (act === 'export') exportCSV();
        else if (act === 'paste') { sh.close(); setTimeout(pasteSheet, 250); }
        else if (act === 'install') installApp();
        else if (act === 'forget') { clearMemory(); a.innerHTML = `${ico('pin')} Esquecer endereços aprendidos (0)`; toast('Memória de endereços apagada'); }
        else if (act === 'new') { sh.close(); newRoute(); }
      }
    });
    bd.addEventListener('change', e => { const k = e.target.dataset.sw; if (k) { st[k] = e.target.checked; commit(); } });
    const svc = d => { st.svcMin = Math.max(0, Math.min(30, st.svcMin + d)); $('#svcN', bd).textContent = st.svcMin + ' min'; commit(); };
    $('#svcM', bd).onclick = () => svc(-1); $('#svcP', bd).onclick = () => svc(1);
    $('#fixedGo', bd).onclick = async () => {
      const q = $('#fixedIn', bd).value.trim(); if (q.length < 4) return;
      const out = $('#fixedRes', bd); out.textContent = 'Procurando…';
      const p = parseTyped(q);
      let a = p;
      if (p.cepFirst) { const c = await lookupCEP(p.cep).catch(() => null); if (c && !c.notFound) a = { ...p, street: c.street, neighborhood: c.neighborhood, city: c.city, state: c.state }; }
      let pos = null;
      try { pos = await geocode({ ...a, city: a.city || guessCity()?.city || '', state: a.state || guessCity()?.state || '' }, bias()); } catch { /* sem internet */ }
      if (!pos) { try { const r = await photonSearch(q, bias(), 1); if (r[0]) pos = r[0]; } catch { /* segue */ } }
      if (!pos) { out.textContent = 'Não encontrei esse endereço.'; return; }
      st.startFixed = { lat: pos.lat, lng: pos.lng, label: a.street ? `${line1(a)}${a.city ? ' - ' + a.city : ''}` : q };
      markDirty(); commit();
      out.textContent = 'Salvo: ' + st.startFixed.label;
    };
  });
}
function pasteSheet() {
  openSheet('Colar lista de endereços', `<p style="margin:0 0 8px;color:var(--muted);font-size:14px">Um endereço por linha (pode copiar de planilha ou mensagem). Ex.: <em>Rua das Flores, 120 - Centro, Campinas</em> ou <em>01310-100, 1578</em>.</p>
    <textarea class="in" id="pasteIn" rows="8" placeholder="Rua..., número&#10;CEP, número"></textarea><div class="row" style="margin-top:10px"><button class="btn primary big" id="pasteOk">Adicionar</button></div>`,
  (bd, sh) => { $('#pasteOk', bd).onclick = () => { const t = $('#pasteIn', bd).value; sh.close(); bulkImport(t); }; setTimeout(() => $('#pasteIn', bd).focus(), 250); });
}
function addMoreSheet() {
  openSheet('Adicionar paradas', `<div class="menu">
    <button data-a="scan">${ico('scan')} Bipar etiquetas com a câmera</button>
    <button data-a="photo">${ico('image')} Foto de uma etiqueta</button>
    <button data-a="paste">${ico('paste')} Colar lista de endereços</button>
    <button data-a="type">${ico('keyboard')} Digitar endereço ou CEP</button></div>`,
  (bd, sh) => bd.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    sh.close();
    setTimeout(() => {
      if (a === 'scan') openScanner('add');
      else if (a === 'photo') { scan.mode = 'add'; $('#photoIn').click(); }
      else if (a === 'paste') pasteSheet();
      else if (a === 'type') $('#q').focus();
    }, 250);
  }));
}
async function newRoute() {
  if (S.stops.length && !(await ask({ title: 'Começar nova rota?', text: 'Todas as paradas e fotos desta rota serão apagadas deste aparelho.', ok: 'Apagar e começar', danger: true }))) return;
  S.stops = []; S.route = null; S.day = today();
  idb.clear(); commit(); setTab('plan'); toast('Nova rota. Bipe os pacotes!');
}
function routeText() {
  return pending().map(s => `${s.num ?? '-'}. ${line1(s)}${line2(s) ? ' - ' + line2(s) : ''}${pkgN(s) > 1 ? ` (${pkgN(s)} pacotes)` : ''}`).join('\n');
}
async function shareList() {
  const text = 'Rota de entregas\n' + routeText();
  if (navigator.share) { try { await navigator.share({ title: 'Rota de entregas', text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Lista copiada'); } catch { toast('Não foi possível copiar'); }
}
function exportCSV() {
  const rows = [['ordem', 'parada', 'status', 'motivo', 'rua', 'numero', 'complemento', 'bairro', 'cidade', 'uf', 'cep', 'destinatario', 'telefone', 'observacoes', 'pacotes', 'codigos', 'latitude', 'longitude', 'finalizada_em']];
  [...pending(), ...finished().reverse()].forEach((s, i) => rows.push([i + 1, s.num ?? '', { pending: 'pendente', done: 'entregue', failed: 'não entregue' }[s.status], s.reason, s.street, s.number, s.complement, s.neighborhood, s.city, s.state, fmtCEP(s.cep),
    s.recipient, s.phone, s.notes, pkgN(s), s.pkgs.flatMap(p => p.codes || []).join(' '), hasPos(s) ? s.lat.toFixed(6) : '', hasPos(s) ? s.lng.toFixed(6) : '', s.doneAt ? new Date(s.doneAt).toLocaleString('pt-BR') : '']));
  const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `rotabip-${today()}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ======================= tema, instalação, service worker =======================
function applyTheme() {
  const t = S.settings.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1C1A18' : '#F25A1D');
}
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; const b = $('#installBtn'); if (b) b.hidden = false; });
async function installApp() { if (!installEvt) return; installEvt.prompt(); try { await installEvt.userChoice; } catch { /* ok */ } installEvt = null; }
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// ======================= eventos =======================
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const a = t.dataset.act, id = t.dataset.id;
  switch (a) {
    case 'stop': openStop(id); break;
    case 'scan': openScanner('add'); break;
    case 'sortpk': openScanner('find'); break;
    case 'confirm': openScanner('confirm', id); break;
    case 'optimize': optimize(); break;
    case 'go': setTab('drive'); break;
    case 'done': setStatus(id, 'done'); break;
    case 'fail': failSheet(id); break;
    case 'skip': skip(id); break;
    case 'settings': settingsSheet(); break;
    case 'newroute': newRoute(); break;
    case 'keepday': S.day = today(); commit(); break;
    case 'export': exportCSV(); break;
    case 'navigate': break;
  }
});
$$('.tabs [data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
$('#btnSettings').onclick = settingsSheet;
$('#btnAddMore').onclick = addMoreSheet;

const q = $('#q');
q.addEventListener('input', () => { clearTimeout(sugT); const v = q.value; if (v.trim().length < 3) { hideSug(); return; } sugT = setTimeout(() => suggest(v), 320); });
q.addEventListener('keydown', async e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sugItems.length) return;
    e.preventDefault();
    sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + sugItems.length) % sugItems.length;
    $$('#suggest button').forEach((b, i) => b.classList.toggle('sel', i === sugSel));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (!sugItems.length) { clearTimeout(sugT); await suggest(q.value); }
    pickSug(Math.max(0, sugSel));
  } else if (e.key === 'Escape') hideSug();
});
q.addEventListener('paste', e => {
  const t = e.clipboardData?.getData('text') || '';
  if (/\n/.test(t.trim())) { e.preventDefault(); bulkImport(t); }
});
$('#suggest').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) pickSug(+b.dataset.i); });
document.addEventListener('click', e => { if (!e.target.closest('.addbar')) hideSug(); });

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR) {
  const mic = $('#btnMic');
  mic.hidden = false;
  mic.onclick = () => {
    try {
      const r = new SR(); r.lang = 'pt-BR'; r.interimResults = false; r.maxAlternatives = 1;
      mic.style.color = 'var(--brand)';
      r.onresult = ev => { q.value = ev.results[0][0].transcript.replace(/\bnúmero\b/gi, ''); suggest(q.value); };
      r.onend = () => { mic.style.color = ''; };
      r.onerror = () => { mic.style.color = ''; toast('Não entendi. Tente de novo'); };
      r.start();
    } catch { toast('Ditado indisponível'); }
  };
}

$('#scanClose').onclick = closeScanner;
$('#scanDone').onclick = closeScanner;
$('#scanShot').onclick = shutter;
$('#scanTorch').onclick = async () => { const on = !scan.cam?.torchOn; if (await scan.cam?.setTorch(on)) $('#scanTorch').setAttribute('aria-pressed', String(on)); };
$('#scanType').onclick = () => {
  openSheet('Digitar código do pacote', `<input class="in" id="codeIn" autocomplete="off" placeholder="Código de rastreio / número do pacote"><div class="row" style="margin-top:10px"><button class="btn primary big" id="codeOk">Confirmar</button></div>`, (bd, sh) => {
    const go = () => {
      const v = $('#codeIn', bd).value.trim(); if (!v) return;
      sh.close();
      const info = classify([{ raw: v, format: 'manual' }]);
      if (!info.ids.length) { toast('Código inválido'); return; }
      if (scan.mode === 'add') {
        const known = info.ids.map(id => codeIdx.get(id)).find(Boolean);
        if (known) { toast('Esse pacote já foi bipado'); return; }
        info.ids.forEach(id => scan.seen.set(id, Date.now()));
        capture(info);
      } else handleFindCode(info.ids);
    };
    $('#codeOk', bd).onclick = go;
    $('#codeIn', bd).onkeydown = e => { if (e.key === 'Enter') go(); };
    setTimeout(() => $('#codeIn', bd).focus(), 250);
  });
};
$('#photoIn').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; fromPhoto(f); });

readQ.onchange = () => scanFeedRender();
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (saveTimer) flush(); return; } render(); if (ui.tab === 'drive') keepAwake(true); });
addEventListener('pagehide', () => { if (saveTimer) flush(); });
matchMedia('(min-width:980px)').addEventListener?.('change', () => { render(); renderMap(true); });
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

// ======================= início =======================
applyTheme();
reindex();
setTab('plan');
if (wide()) renderMap(true);
retryOffline();
try { navigator.permissions?.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') gps(10000).catch(() => {}); }).catch(() => {}); } catch { /* ok */ }

// para testes automatizados
window.__rotabip = { S, optimize, openScanner, closeScanner, onCodes, setTab, addStop, version: VERSION };
