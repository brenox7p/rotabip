// RotaBip — mapa (Leaflet + OpenStreetMap)
import { loadScript, esc } from './util.js';

let Lp = null;
export function loadLeaflet() {
  if (!Lp) Lp = (async () => {
    if (!window.L) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'vendor/leaflet/leaflet.css'; document.head.appendChild(l);
      await loadScript('vendor/leaflet/leaflet.js');
    }
    return window.L;
  })().catch(e => { Lp = null; throw e; });
  return Lp;
}

export class RouteMap {
  constructor(el) { this.el = el; this.map = null; this.markers = new Map(); this.editMarker = null; this.fitted = false; }
  // Uma única inicialização, mesmo se várias telas pedirem o mapa ao mesmo tempo
  init() {
    if (!this._init) this._init = (async () => {
      const L = this.L = await loadLeaflet();
      this.map = L.map(this.el, { zoomControl: false, attributionControl: true, preferCanvas: true, zoomSnap: 0.5 }).setView([-15.78, -47.93], 4);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(this.map);
      L.control.zoom({ position: 'topright' }).addTo(this.map);
      this.lineLayer = L.layerGroup().addTo(this.map);
      this.pinLayer = L.layerGroup().addTo(this.map);
      this.meLayer = L.layerGroup().addTo(this.map);
      return this;
    })().catch(e => { this._init = null; throw e; });
    return this._init;
  }
  invalidate() { this.map?.invalidateSize(); }

  /** stops: [{id, lat, lng, num, status, label, current}] ; start {lat,lng} ; line [[lat,lng]] ; me {lat,lng} */
  render({ stops = [], start = null, line = null, me = null, onPick = null, fit = false, bottom = 0 }) {
    if (!this.map) return;
    const L = this.L;
    this.pinLayer.clearLayers(); this.lineLayer.clearLayers(); this.meLayer.clearLayers();
    const pts = [];
    const pend = stops.filter(s => s.status === 'pending' && isFinite(s.lat));
    if (line?.length > 1) L.polyline(line, { color: getVar('--route'), weight: 5, opacity: 0.85 }).addTo(this.lineLayer);
    else if (pend.length) {
      const seq = [start, ...pend].filter(p => p && isFinite(p.lat)).map(p => [p.lat, p.lng]);
      if (seq.length > 1) L.polyline(seq, { color: getVar('--route'), weight: 3, opacity: 0.6, dashArray: '6 8' }).addTo(this.lineLayer);
    }
    if (start && isFinite(start.lat)) {
      L.marker([start.lat, start.lng], { icon: L.divIcon({ className: '', html: '<div class="mpin mstart" title="Saída"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), keyboard: false }).addTo(this.pinLayer);
      pts.push([start.lat, start.lng]);
    }
    for (const s of stops) {
      if (!isFinite(s.lat)) continue;
      const cls = `mpin m-${s.status}${s.current ? ' m-cur' : ''}${s.review ? ' m-rev' : ''}`;
      const m = L.marker([s.lat, s.lng], {
        icon: L.divIcon({ className: '', html: `<div class="${cls}"><span>${esc(s.num ?? '•')}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
        zIndexOffset: s.current ? 1000 : s.status === 'pending' ? 500 : 0, title: s.label,
      }).addTo(this.pinLayer);
      if (onPick) m.on('click', () => onPick(s.id));
      pts.push([s.lat, s.lng]);
    }
    if (me && isFinite(me.lat)) {
      L.circleMarker([me.lat, me.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(this.meLayer);
    }
    if ((fit || !this.fitted) && pts.length) {
      this.fitted = true;
      if (pts.length === 1) this.map.setView(pts[0], 16);
      else this.map.fitBounds(pts, { paddingTopLeft: [36, 36], paddingBottomRight: [36, 36 + bottom], maxZoom: 16 });
    }
  }
  focus(lat, lng, z = 17) { this.map?.setView([lat, lng], Math.max(this.map.getZoom(), z)); }

  // Modo de ajuste do pino (arrastar)
  editPin(lat, lng) {
    const L = this.L;
    this.stopEdit();
    const p = isFinite(lat) ? [lat, lng] : this.map.getCenter();
    this.editMarker = L.marker(p, { draggable: true, autoPan: true, zIndexOffset: 2000,
      icon: L.divIcon({ className: '', html: '<div class="mpin m-edit"><span>✥</span></div>', iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(this.map);
    this.map.setView(p, Math.max(this.map.getZoom(), 17));
    this.onMapClick = e => this.editMarker?.setLatLng(e.latlng);
    this.map.on('click', this.onMapClick);
  }
  editPos() { const ll = this.editMarker?.getLatLng(); return ll ? { lat: ll.lat, lng: ll.lng } : null; }
  stopEdit() {
    if (this.editMarker) { this.editMarker.remove(); this.editMarker = null; }
    if (this.onMapClick) { this.map.off('click', this.onMapClick); this.onMapClick = null; }
  }
}
function getVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || '#f25a1d'; }
