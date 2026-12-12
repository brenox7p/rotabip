// RotaBip — CEP, geocodificação e trajetos reais (serviços gratuitos, sem chave)
//  ViaCEP / BrasilAPI: CEP -> rua, bairro, cidade
//  AwesomeAPI CEP: CEP -> coordenada aproximada
//  Photon (komoot) e Nominatim (OpenStreetMap): endereço -> coordenada
//  OSRM: tempos e distâncias reais de carro entre as paradas
import { haversine, sleep, store } from './util.js';
import { U, onlyDigits, streetSimilarity, ufFromName, UF_NOME, expandStreet, geoKey } from './parser.js';

export const API = {
  viacep: cep => `https://viacep.com.br/ws/${cep}/json/`,
  brasilapi: cep => `https://brasilapi.com.br/api/cep/v2/${cep}`,
  awesome: cep => `https://cep.awesomeapi.com.br/json/${cep}`,
  photon: 'https://photon.komoot.io/api/',
  photonRev: 'https://photon.komoot.io/reverse',
  nominatim: 'https://nominatim.openstreetmap.org/search',
  osrm: 'https://router.project-osrm.org',
};

class Throttle {
  constructor(ms) { this.ms = ms; this.next = 0; this.chain = Promise.resolve(); }
  run(fn) {
    const p = this.chain.then(async () => {
      const wait = this.next - Date.now();
      if (wait > 0) await sleep(wait);
      this.next = Date.now() + this.ms;
      return fn();
    });
    this.chain = p.catch(() => {});
    return p;
  }
}
const T = { cep: new Throttle(120), photon: new Throttle(250), nominatim: new Throttle(1100), osrm: new Throttle(1000), other: new Throttle(150) };

export async function fetchJSON(url, timeout = 9000) {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ac?.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ac?.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(t); }
}

// ---------- caches persistentes ("o app aprende os endereços") ----------
const cepCache = store.get('rb.cep', {});
const geoCache = store.get('rb.geo', {});
let saveT = null;
function saveCaches() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    for (const [name, c, max] of [['rb.cep', cepCache, 3000], ['rb.geo', geoCache, 5000]]) {
      const keys = Object.keys(c);
      if (keys.length > max) keys.sort((a, b) => (c[a].ts || 0) - (c[b].ts || 0)).slice(0, keys.length - max).forEach(k => delete c[k]);
      store.set(name, c);
    }
  }, 500);
}
export function clearMemory() { for (const k of Object.keys(cepCache)) delete cepCache[k]; for (const k of Object.keys(geoCache)) delete geoCache[k]; store.del('rb.cep'); store.del('rb.geo'); }
export function memorySize() { return Object.keys(geoCache).length; }

// ---------- CEP ----------
export async function lookupCEP(cep) {
  cep = onlyDigits(cep);
  if (cep.length !== 8) return null;
  const c = cepCache[cep];
  if (c && c.city && Date.now() - (c.ts || 0) < 120 * 864e5) return c;
  let r = null, notFound = false;
  try {
    const j = await T.cep.run(() => fetchJSON(API.viacep(cep), 7000));
    if (j && !j.erro) r = { street: j.logradouro || '', neighborhood: j.bairro || '', city: j.localidade || '', state: j.uf || '' };
    else notFound = true;
  } catch { /* tenta a próxima fonte */ }
  if (!r) {
    try {
      const j = await T.other.run(() => fetchJSON(API.brasilapi(cep), 7000));
      if (j && j.city) {
        r = { street: j.street || '', neighborhood: j.neighborhood || '', city: j.city || '', state: j.state || '' };
        const co = j.location?.coordinates;
        if (co && +co.latitude && +co.longitude) { r.lat = +co.latitude; r.lng = +co.longitude; }
      }
    } catch (e) { if (e.status === 404) notFound = true; }
  }
  if (r) { r.cep = cep; r.ts = Date.now(); cepCache[cep] = { ...(c || {}), ...r }; saveCaches(); return cepCache[cep]; }
  return notFound ? { notFound: true } : null;
}

// Coordenada aproximada do CEP (centro do trecho da rua)
export async function cepPoint(cep) {
  cep = onlyDigits(cep);
  if (cep.length !== 8) return null;
  const c = cepCache[cep];
  if (c && isFinite(c.lat)) return { lat: c.lat, lng: c.lng };
  if (c && c.noPoint && Date.now() - c.noPoint < 7 * 864e5) return null;
  try {
    const j = await T.other.run(() => fetchJSON(API.awesome(cep), 7000));
    const lat = +j.lat, lng = +j.lng;
    if (lat && lng && Math.abs(lat) <= 35 && lng < -30) {
      cepCache[cep] = { ...(cepCache[cep] || { ts: Date.now() }), lat, lng };
      saveCaches();
      return { lat, lng };
    }
    cepCache[cep] = { ...(cepCache[cep] || { ts: Date.now() }), noPoint: Date.now() };
  } catch (e) {
    if (e.status === 404 || e.status === 400) cepCache[cep] = { ...(cepCache[cep] || { ts: Date.now() }), noPoint: Date.now() };
  }
  return null;
}

// ---------- busca de endereços ----------
function photonPlace(f) {
  const p = f.properties || {};
  const [lng, lat] = f.geometry?.coordinates || [];
  const isStreet = p.osm_key === 'highway' || p.type === 'street';
  const ext = p.extent; // [minLon, maxLat, maxLon, minLat]
  return {
    lat, lng, name: p.name || '', street: p.street || (isStreet ? p.name || '' : ''), number: p.housenumber || '',
    neighborhood: p.district || p.locality || p.suburb || '', city: p.city || p.county || '', state: ufFromName(p.state || ''),
    cep: onlyDigits(p.postcode || '').slice(0, 8), type: p.type || '', country: p.countrycode || '',
    box: ext ? { s: ext[3], n: ext[1], w: ext[0], e: ext[2] } : null,
  };
}
export async function photonSearch(q, bias, limit = 6) {
  const u = new URL(API.photon);
  u.searchParams.set('q', q);
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('bbox', '-74.1,-33.9,-34.7,5.4');
  if (bias && isFinite(bias.lat)) { u.searchParams.set('lat', bias.lat.toFixed(4)); u.searchParams.set('lon', bias.lng.toFixed(4)); }
  const j = await T.photon.run(() => fetchJSON(u.href));
  return (j.features || []).map(photonPlace).filter(p => isFinite(p.lat) && (!p.country || p.country === 'BR'));
}
export async function nominatimSearch(addr) {
  const u = new URL(API.nominatim);
  const set = (k, v) => v && u.searchParams.set(k, v);
  set('format', 'jsonv2'); set('addressdetails', '1'); set('limit', '5'); set('countrycodes', 'br'); set('accept-language', 'pt-BR');
  set('street', ((addr.number && /\d/.test(addr.number) ? addr.number + ' ' : '') + (addr.street || '')).trim());
  set('city', addr.city); set('state', UF_NOME[addr.state] || addr.state);
  const j = await T.nominatim.run(() => fetchJSON(u.href));
  return (Array.isArray(j) ? j : []).map(r => {
    const a = r.address || {}, bb = (r.boundingbox || []).map(Number);
    return {
      lat: +r.lat, lng: +r.lon, street: a.road || a.pedestrian || a.footway || a.residential || '', number: a.house_number || '',
      neighborhood: a.suburb || a.neighbourhood || a.quarter || a.city_district || '', city: a.city || a.town || a.village || a.municipality || '',
      state: ufFromName(a.state || ''), cep: onlyDigits(a.postcode || '').slice(0, 8), type: r.addresstype || r.type || '',
      box: bb.length === 4 ? { s: bb[0], n: bb[1], w: bb[2], e: bb[3] } : null,
    };
  });
}

function boxSize(b) { return b ? haversine({ lat: b.s, lng: b.w }, { lat: b.n, lng: b.e }) : 0; }
function inBox(p, b, marginM) {
  if (!b) return false;
  const dLat = marginM / 111000, dLng = marginM / (111000 * Math.cos(p.lat * Math.PI / 180));
  return p.lat >= b.s - dLat && p.lat <= b.n + dLat && p.lng >= b.w - dLng && p.lng <= b.e + dLng;
}
function sameCity(a, b) { const x = U(a).replace(/[^A-Z]/g, ''), y = U(b).replace(/[^A-Z]/g, ''); return !x || !y || x === y || x.includes(y) || y.includes(x); }

// Avalia um resultado de busca frente ao endereço lido.
function judge(r, addr, bias) {
  if (addr.city && r.city && !sameCity(addr.city, r.city)) return null;
  if (addr.state && r.state && r.state !== addr.state) return null;
  let sim = 1;
  if (addr.street) {
    sim = Math.max(streetSimilarity(addr.street, r.street || ''), r.street ? 0 : streetSimilarity(addr.street, r.name || ''));
    if (sim < 0.5) return null;
  } else if (!['house', 'street'].includes(r.type) && !r.street) return null;
  const num = onlyDigits(addr.number), rnum = onlyDigits(r.number);
  const len = boxSize(r.box);
  let prec, rank;
  if (num && rnum && num === rnum) { prec = 'house'; rank = 4; }
  else if (rnum) { prec = 'street'; rank = 2.2; }                 // outra casa da mesma rua
  else { prec = 'street'; rank = len && len < 700 ? 2 : 1; }      // rua curta = boa posição
  const dist = bias && isFinite(bias.lat) ? haversine(bias, r) : 0;
  if (!addr.city && dist > 150000) return null;                    // sem cidade: só perto de você
  return { lat: r.lat, lng: r.lng, prec, rank: rank + sim * 0.1, dist, len, box: r.box,
    place: { city: r.city || '', state: r.state || '', neighborhood: r.neighborhood || '', cep: r.cep?.length === 8 ? r.cep : '' } };
}

/** Endereço -> {lat, lng, prec: 'house'|'street'|'cep'|'manual'} ou null */
export async function geocode(addr, bias) {
  const key = geoKey(addr);
  const hit = geoCache[key];
  if (hit && isFinite(hit.lat)) { hit.ts = Date.now(); return { lat: hit.lat, lng: hit.lng, prec: hit.prec, cached: true }; }
  const street = addr.street ? expandStreet(addr.street) : '';
  const num = addr.number && /\d/.test(addr.number) ? addr.number : '';
  const a = { ...addr, street, number: num };
  let best = null, online = false;
  const consider = list => { online = true; for (const r of list) { const j = judge(r, a, bias); if (j && (!best || j.rank > best.rank || (j.rank === best.rank && j.dist < best.dist))) best = j; } };
  if (street) {
    const q = [street + (num ? ' ' + num : ''), addr.city || addr.neighborhood, addr.state].filter(Boolean).join(', ');
    try { consider(await photonSearch(q, bias, 6)); } catch { /* tenta OSM */ }
    if (!best || best.prec !== 'house') {
      try { consider(await nominatimSearch(a)); } catch { /* segue */ }
    }
  }
  if ((!best || best.prec !== 'house') && addr.cep) {
    const p = await cepPoint(addr.cep);
    if (p) {
      online = true;
      if (!best) best = { ...p, prec: 'cep', rank: 1.5 };
      else if (best.rank < 2 && (!best.box || inBox(p, best.box, 400))) best = { ...p, prec: 'cep', rank: 2.1 };
    }
  }
  if (!best) {
    if (!online) { const e = new Error('offline'); e.offline = true; throw e; }
    return null;
  }
  geoCache[key] = { lat: best.lat, lng: best.lng, prec: best.prec, ts: Date.now() };
  saveCaches();
  return { lat: best.lat, lng: best.lng, prec: best.prec, place: best.place || null };
}

// Correção manual do pino fica salva para as próximas vezes
export function rememberPin(addr, lat, lng) {
  geoCache[geoKey(addr)] = { lat, lng, prec: 'manual', ts: Date.now() };
  saveCaches();
}

export async function reverse(lat, lng) {
  try {
    const u = new URL(API.photonRev); u.searchParams.set('lat', lat.toFixed(6)); u.searchParams.set('lon', lng.toFixed(6));
    const j = await T.photon.run(() => fetchJSON(u.href, 6000));
    const p = j.features?.[0] ? photonPlace(j.features[0]) : null;
    return p;
  } catch { return null; }
}

// ---------- tempos e distâncias de carro ----------
function estDur(m) { const kmh = m < 1500 ? 18 : m < 6000 ? 24 : m < 20000 ? 34 : 50; return m / (kmh / 3.6) + 20; }
function coord(p) { return `${(+p.lng).toFixed(6)},${(+p.lat).toFixed(6)}`; }

/** Matriz de tempos (s) e distâncias (m). Usa OSRM; sem internet, estima pela distância em linha reta. */
export async function travelMatrix(points, onProgress) {
  const n = points.length;
  const dur = [], dist = [];
  for (let i = 0; i < n; i++) {
    dur.push(new Array(n).fill(0)); dist.push(new Array(n).fill(0));
    for (let j = 0; j < n; j++) if (i !== j) { const d = haversine(points[i], points[j]) * 1.35; dist[i][j] = d; dur[i][j] = estDur(d); }
  }
  if (n < 2) return { dur, dist, source: 'osrm' };
  const B = n <= 100 ? n : 50;
  const blocks = [];
  for (let s = 0; s < n; s += B) blocks.push(Array.from({ length: Math.min(n, s + B) - s }, (_, k) => s + k));
  const pairs = [];
  for (const a of blocks) for (const b of blocks) pairs.push([a, b]);
  let ok = 0;
  for (const [src, dst] of pairs) {
    const idx = [...new Set([...src, ...dst])];
    const pos = new Map(idx.map((v, k) => [v, k]));
    let url = `${API.osrm}/table/v1/driving/${idx.map(i => coord(points[i])).join(';')}?annotations=duration,distance`;
    if (pairs.length > 1) url += `&sources=${src.map(i => pos.get(i)).join(';')}&destinations=${dst.map(i => pos.get(i)).join(';')}`;
    try {
      const j = await T.osrm.run(() => fetchJSON(url, 25000));
      if (j.code !== 'Ok') throw new Error(j.code);
      src.forEach((i, a) => dst.forEach((k, b) => {
        const du = j.durations?.[a]?.[b], di = j.distances?.[a]?.[b];
        if (i !== k && du != null && di != null) { dur[i][k] = du; dist[i][k] = di; }
      }));
      ok++;
    } catch (e) {
      if (!ok) return { dur, dist, source: 'estimate', error: String(e.message || e) };
    }
    onProgress?.((ok) / pairs.length);
  }
  return { dur, dist, source: ok === pairs.length ? 'osrm' : 'partial' };
}

/** Desenho da rota pelas ruas (para o mapa). */
export async function routeLine(points) {
  if (points.length < 2) return null;
  const line = []; let dist = 0, dur = 0;
  const CH = 80;
  for (let s = 0; s < points.length - 1; s += CH - 1) {
    const chunk = points.slice(s, s + CH);
    const j = await T.osrm.run(() => fetchJSON(`${API.osrm}/route/v1/driving/${chunk.map(coord).join(';')}?overview=full&geometries=geojson&steps=false`, 25000));
    if (j.code !== 'Ok' || !j.routes?.[0]) throw new Error('rota indisponível');
    const g = j.routes[0].geometry.coordinates;
    for (let k = line.length ? 1 : 0; k < g.length; k++) line.push([+g[k][1].toFixed(5), +g[k][0].toFixed(5)]);
    dist += j.routes[0].distance; dur += j.routes[0].duration;
  }
  // afina a linha (pontos a cada ~10 m bastam)
  const thin = [line[0]];
  for (let k = 1; k < line.length; k++) {
    const p = thin[thin.length - 1], q = line[k];
    if (k === line.length - 1 || haversine({ lat: p[0], lng: p[1] }, { lat: q[0], lng: q[1] }) > 10) thin.push(q);
  }
  return { line: thin, dist, dur };
}
