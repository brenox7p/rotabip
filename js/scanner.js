// RotaBip — câmera, leitura de códigos de barras/QR/DataMatrix e OCR das etiquetas
import { loadScript } from './util.js';

const FORMATS = ['qr_code', 'code_128', 'data_matrix', 'code_39', 'code_93', 'itf', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'pdf417', 'aztec', 'codabar'];
const abs = p => new URL(p, document.baseURI).href;

// ---------- leitor de códigos (nativo no Android; WebAssembly nos demais) ----------
let detP = null;
export function getDetector() {
  if (!detP) detP = (async () => {
    if ('BarcodeDetector' in window) {
      try {
        const sup = await window.BarcodeDetector.getSupportedFormats();
        const f = FORMATS.filter(x => sup.includes(x));
        if (f.length) return { det: new window.BarcodeDetector({ formats: f }), native: true };
      } catch { /* usa o alternativo */ }
    }
    if (!window.BarcodeDetectionAPI) await loadScript('vendor/barcode/barcode-ponyfill.js');
    const api = window.BarcodeDetectionAPI;
    const wasm = abs('vendor/barcode/zxing_reader.wasm');
    api.setZXingModuleOverrides({ locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasm : prefix + path) });
    const sup = await api.BarcodeDetector.getSupportedFormats();
    return { det: new api.BarcodeDetector({ formats: FORMATS.filter(x => sup.includes(x)) }), native: false };
  })().catch(e => { detP = null; throw e; });
  return detP;
}

// ---------- câmera ----------
export class Camera {
  constructor(video) { this.video = video; this.stream = null; this.track = null; this.canTorch = false; this.torchOn = false; }
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador não libera a câmera. Abra o app pelo Chrome ou Safari (https).');
    const tries = [
      { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } },
      { audio: false, video: { facingMode: 'environment' } },
      { audio: false, video: true },
    ];
    let err = null;
    for (const c of tries) {
      try { this.stream = await navigator.mediaDevices.getUserMedia(c); break; }
      catch (e) { err = e; if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; }
    }
    if (!this.stream) {
      const e = new Error(err?.name === 'NotAllowedError' ? 'Permissão da câmera negada. Libere a câmera nas configurações do navegador.' : 'Não foi possível abrir a câmera.');
      e.cause = err; throw e;
    }
    const v = this.video;
    v.setAttribute('playsinline', ''); v.muted = true; v.srcObject = this.stream;
    try { await v.play(); } catch { /* alguns navegadores tocam sozinhos */ }
    this.track = this.stream.getVideoTracks()[0];
    try {
      const caps = this.track.getCapabilities?.() || {};
      this.canTorch = !!caps.torch;
      if (caps.focusMode?.includes?.('continuous')) await this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    } catch { /* sem ajustes avançados */ }
    const t0 = Date.now();
    while (!v.videoWidth && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 50));
  }
  stop() {
    try { this.stream?.getTracks().forEach(t => t.stop()); } catch { /* já parada */ }
    this.stream = null; this.track = null; this.torchOn = false;
    if (this.video) this.video.srcObject = null;
  }
  async setTorch(on) {
    try { await this.track.applyConstraints({ advanced: [{ torch: on }] }); this.torchOn = on; return true; } catch { return false; }
  }
  frame(maxSide = 1920) {
    const v = this.video, w = v?.videoWidth, h = v?.videoHeight;
    if (!w || !h) return null;
    const k = Math.min(1, maxSide / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c;
  }
}

// Laço de detecção contínua de códigos
export class CodeLoop {
  constructor(cam, onCodes) { this.cam = cam; this.onCodes = onCodes; this.running = false; this.busy = false; this.small = null; }
  async start() {
    this.running = true;
    try { this.d = await getDetector(); } catch (e) { this.running = false; throw e; }
    this.tick();
  }
  stop() { this.running = false; clearTimeout(this.t); }
  async tick() {
    if (!this.running) return;
    const v = this.cam.video;
    if (!this.busy && v && v.readyState >= 2 && v.videoWidth) {
      this.busy = true;
      try {
        let src = v;
        if (!this.d.native) {
          const k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
          src = this.small || (this.small = document.createElement('canvas'));
          src.width = Math.round(v.videoWidth * k); src.height = Math.round(v.videoHeight * k);
          src.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0, src.width, src.height);
        }
        const codes = await this.d.det.detect(src);
        if (codes?.length && this.running) this.onCodes(codes.map(c => ({ raw: c.rawValue, format: c.format })));
      } catch { /* ignora este quadro */ }
      this.busy = false;
    }
    this.t = setTimeout(() => this.tick(), this.d.native ? 110 : 200);
  }
}

// Lê códigos de uma foto (quando a câmera ao vivo não está disponível)
export async function detectInImage(canvas) {
  try { const d = await getDetector(); return (await d.det.detect(canvas)).map(c => ({ raw: c.rawValue, format: c.format })); } catch { return []; }
}

// ---------- OCR (Tesseract, português, roda no aparelho) ----------
let ocrP = null, ocrListeners = new Set();
export function onOCRStatus(fn) { ocrListeners.add(fn); return () => ocrListeners.delete(fn); }
export function initOCR() {
  if (!ocrP) ocrP = (async () => {
    const emit = m => ocrListeners.forEach(f => { try { f(m); } catch { /* ok */ } });
    emit({ status: 'loading', progress: 0 });
    if (!window.Tesseract) await loadScript('vendor/tess/tesseract.min.js');
    const w = await window.Tesseract.createWorker('por', 1, {
      workerPath: abs('vendor/tess/worker.min.js'), corePath: abs('vendor/tess/core'), langPath: abs('vendor/tess/lang'),
      workerBlobURL: false, gzip: true,
      logger: m => { if (/load|init/i.test(m.status || '')) emit({ status: 'loading', progress: m.progress }); },
    });
    await w.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1', user_defined_dpi: '300' });
    emit({ status: 'ready', progress: 1 });
    return w;
  })().catch(e => { ocrP = null; ocrListeners.forEach(f => f({ status: 'error', error: e })); throw e; });
  return ocrP;
}

// Escala, gira e melhora o contraste antes do OCR
export function prepCanvas(src, rotate = 0, maxSide = 1800) {
  const sw = src.width, sh = src.height;
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.round(sw * k), h = Math.round(sh * k);
  const c = document.createElement('canvas');
  const side = rotate % 180 !== 0;
  c.width = side ? h : w; c.height = side ? w : h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.translate(c.width / 2, c.height / 2); g.rotate((rotate * Math.PI) / 180); g.drawImage(src, -w / 2, -h / 2, w, h);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const y = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; d[i] = y; hist[y]++; }
  const total = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > total * 0.01) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > total * 0.05) { hi = v; break; } }
  const span = Math.max(24, hi - lo);
  for (let i = 0; i < d.length; i += 4) { let y = ((d[i] - lo) * 255) / span; y = y < 0 ? 0 : y > 255 ? 255 : y; d[i] = d[i + 1] = d[i + 2] = y; }
  g.putImageData(img, 0, 0);
  return c;
}

export async function blobToCanvas(blob) {
  if ('createImageBitmap' in window) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0); bmp.close?.();
    return c;
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
export function scaleCanvas(src, maxSide) {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = document.createElement('canvas'); c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}
export const toBlob = (canvas, type = 'image/jpeg', q = 0.85) => new Promise(res => canvas.toBlob(b => res(b), type, q));

const confScore = p => ({ high: 3, medium: 2, low: 1 }[p.confidence] || 0) + (p.cep ? 0.5 : 0) + (p.street ? 0.3 : 0);

/** OCR da etiqueta; tenta girar 90°/270° se não encontrar endereço. parse(texto) -> endereço */
export async function readLabel(source, parse) {
  const w = await initOCR();
  const base = source instanceof Blob ? await blobToCanvas(source) : source;
  let best = null;
  for (const rot of [0, 90, 270]) {
    const { data } = await w.recognize(prepCanvas(base, rot));
    const parsed = parse(data.text || '');
    const score = confScore(parsed);
    if (!best || score > best.score) best = { text: data.text || '', parsed, score, rot };
    if (parsed.confidence === 'high' || (rot === 0 && parsed.confidence === 'medium')) break;
  }
  return best;
}
