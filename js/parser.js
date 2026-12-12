// RotaBip — leitura de etiquetas e endereços brasileiros.
// Funções puras (sem DOM): usadas no app e nos testes em Node.

export const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
const UF_SET = new Set(UFS);
export const UF_NOME = {
  AC:'Acre', AL:'Alagoas', AP:'Amapá', AM:'Amazonas', BA:'Bahia', CE:'Ceará', DF:'Distrito Federal',
  ES:'Espírito Santo', GO:'Goiás', MA:'Maranhão', MT:'Mato Grosso', MS:'Mato Grosso do Sul',
  MG:'Minas Gerais', PA:'Pará', PB:'Paraíba', PR:'Paraná', PE:'Pernambuco', PI:'Piauí',
  RJ:'Rio de Janeiro', RN:'Rio Grande do Norte', RS:'Rio Grande do Sul', RO:'Rondônia',
  RR:'Roraima', SC:'Santa Catarina', SP:'São Paulo', SE:'Sergipe', TO:'Tocantins'
};
const NOME_UF = {};
for (const [uf, nome] of Object.entries(UF_NOME)) NOME_UF[deaccent(nome).toUpperCase()] = uf;

export function deaccent(s) { return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, ''); }
// Maiúsculas sem acento. Mantém o mesmo comprimento do texto NFC de entrada (posições batem).
export function U(s) { return deaccent(String(s ?? '').normalize('NFC')).toUpperCase(); }
export function onlyDigits(s) { return String(s ?? '').replace(/\D/g, ''); }

export function ufFromName(s) {
  const k = U(s).replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (UF_SET.has(k)) return k;
  return NOME_UF[k] || '';
}

// Distância de edição com limite (para comparar palavras lidas com erro).
export function lev(a, b, max = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array(b.length + 1), cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i; let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

// ---------- correções típicas de OCR ----------
const TO_DIGIT = { O:'0', Q:'0', D:'0', U:'0', I:'1', L:'1', '|':'1', '!':'1', Z:'2', S:'5', B:'8', G:'6', T:'7' };
const TO_LETTER = { '0':'O', '1':'I', '5':'S', '8':'B', '4':'A', '6':'G', '2':'Z' };

// Em "palavras" que são majoritariamente números, troca letras confundidas por dígitos.
// Mantém o comprimento (posições continuam alinhadas).
export function fixDigitsLine(su) {
  return su.replace(/[A-Z0-9|!]+(?:[-.][A-Z0-9|!]+)*/g, tok => {
    const alnum = tok.replace(/[^A-Z0-9|!]/g, '');
    const dig = alnum.replace(/[^0-9]/g, '').length;
    if (alnum.length >= 3 && dig / alnum.length >= 0.5) return tok.replace(/[OQDUILZSBGT|!]/g, c => TO_DIGIT[c] || c);
    return tok;
  });
}
function fixLettersWord(t) {
  const dig = t.replace(/[^0-9]/g, '').length;
  if (dig && dig / t.length < 0.4) return t.replace(/[0-9]/g, c => TO_LETTER[c] || c);
  return t;
}

// ---------- CEP ----------
const CEP_RE = /(^|[^0-9])(\d{2})\.?\s?(\d{3})\s?[-–.]?\s?(\d{3})(?![0-9])/g;
export function findCEPs(su) {
  const out = []; const d = fixDigitsLine(su);
  CEP_RE.lastIndex = 0; let m;
  while ((m = CEP_RE.exec(d))) {
    const start = m.index + m[1].length;
    const cep = m[2] + m[3] + m[4];
    if (!/^0{5}/.test(cep)) out.push({ cep, start, end: m.index + m[0].length });
    CEP_RE.lastIndex = m.index + m[0].length;
  }
  return out;
}
export function fmtCEP(c) { c = onlyDigits(c); return c.length === 8 ? c.slice(0, 5) + '-' + c.slice(5) : c; }

const PHONE_RE = /(^|[^0-9])\(?(\d{2})\)?\s?(9?\d{4})\s?[-.]?\s?(\d{4})(?![0-9])/g;
function phoneSpans(d) {
  const out = []; PHONE_RE.lastIndex = 0; let m;
  while ((m = PHONE_RE.exec(d))) { out.push({ start: m.index + m[1].length, end: m.index + m[0].length, v: m[2] + m[3] + m[4] }); }
  return out;
}

// ---------- tipos de logradouro e abreviações ----------
const TYPE_FULL = ['RUA','AVENIDA','ALAMEDA','TRAVESSA','ESTRADA','RODOVIA','PRACA','LARGO','VIELA','BECO','PASSAGEM',
  'LADEIRA','VIA','SERVIDAO','CAMINHO','ACESSO','CORREDOR','BOULEVARD','RUELA','QUADRA','TRAVESSAO','VIADUTO','PONTE'];
const TYPE_ABBR = { R:'Rua', AV:'Avenida', AVN:'Avenida', AVEN:'Avenida', AL:'Alameda', TV:'Travessa', TRAV:'Travessa',
  TR:'Travessa', EST:'Estrada', ESTR:'Estrada', ROD:'Rodovia', PC:'Praça', PCA:'Praça', PRC:'Praça', LGO:'Largo',
  LG:'Largo', BC:'Beco', PSG:'Passagem', LAD:'Ladeira', SERV:'Servidão', CAM:'Caminho', QD:'Quadra', VLA:'Viela' };
const TYPE_NICE = { RUA:'Rua', AVENIDA:'Avenida', ALAMEDA:'Alameda', TRAVESSA:'Travessa', ESTRADA:'Estrada', RODOVIA:'Rodovia',
  PRACA:'Praça', LARGO:'Largo', VIELA:'Viela', BECO:'Beco', PASSAGEM:'Passagem', LADEIRA:'Ladeira', VIA:'Via',
  SERVIDAO:'Servidão', CAMINHO:'Caminho', ACESSO:'Acesso', CORREDOR:'Corredor', BOULEVARD:'Boulevard', RUELA:'Ruela',
  QUADRA:'Quadra', TRAVESSAO:'Travessão', VIADUTO:'Viaduto', PONTE:'Ponte' };
const TITLE_ABBR = { DR:'Doutor', DRA:'Doutora', PROF:'Professor', PROFA:'Professora', ENG:'Engenheiro', CEL:'Coronel',
  GAL:'General', GEN:'General', PRES:'Presidente', STA:'Santa', STO:'Santo', MAL:'Marechal', CAP:'Capitão',
  TEN:'Tenente', SGT:'Sargento', VER:'Vereador', DEP:'Deputado', SEN:'Senador', GOV:'Governador', PE:'Padre',
  BRIG:'Brigadeiro', ALM:'Almirante', CMTE:'Comandante', DES:'Desembargador', MIN:'Ministro', MONS:'Monsenhor',
  VISC:'Visconde', CONS:'Conselheiro', SRA:'Senhora', SR:'Senhor', NSA:'Nossa', N:'Nossa', JD:'Jardim', PQ:'Parque',
  VL:'Vila', CONJ:'Conjunto', RES:'Residencial', COND:'Condomínio' };

const STREET_START = new RegExp(
  '^(?:(' + TYPE_FULL.join('|') + ')(?![A-Z0-9])\\.?|(' + Object.keys(TYPE_ABBR).filter(k => k !== 'R').join('|') +
  ')(?:\\.\\s*|\\s+)(?=[A-Z0-9])|(R)(?:\\.\\s*|\\s+)(?=[A-Z]))');

const COMPL_RE = /^(AP|APT|APTO|APART|APARTAMENTO|BL|BLC|BLOCO|CASA|CS|FUNDOS|FDS|FUNDO|FRENTE|SALA|SL|SALAS|LOJA|LJ|LOTE|LT|QUADRA|QD|ANDAR|CONJ|CJ|TORRE|BOX|GALPAO|SOBRADO|SOB|KM|PREDIO|EDIFICIO|EDIF|ED|CONDOMINIO|COND|PORTARIA|TERREO|SUBSOLO|CHACARA|SITIO|UNIDADE|UNID|GARAGEM|ESQUINA|ESQ|PROXIMO|PROX|PERTO|DEPOSITO|GALERIA|PISO|ALA|ESCRITORIO|ESC|LOTEAMENTO|KITNET|KIT|QUITINETE|BLOCOS|PAVIMENTO|PAV|CX|CAIXA)(?![A-Z])\.?/;

const BAD_WORDS = /\b(LTDA|CNPJ|CPF|PEDIDO|NOTA FISCAL|NF-?E?|PESO|VOLUME|REMETENTE|DANFE|SERIE|CHAVE|CONTRATO|DECLARACAO|AUTORIZACAO|SEDEX|PAC|TRANSPORTADORA|EMISSAO)\b/;

function hasWordFuzzy(su, words, maxDist) {
  for (let t of su.replace(/[^A-Z0-9]+/g, ' ').trim().split(' ')) {
    t = fixLettersWord(t);
    for (const w of words) if (t.length >= w.length - maxDist && t.length <= w.length + maxDist && lev(t, w, maxDist) <= maxDist) return true;
  }
  return false;
}
function isDestLine(su) {
  return hasWordFuzzy(su, ['DESTINATARIO', 'DESTINATARIA'], 2) || hasWordFuzzy(su, ['RECEBEDOR'], 1) ||
    /(^|\s)(DEST|PARA|ENTREGAR (A|PARA)|ENTREGA PARA|SHIP TO|DELIVER TO)\s*[:.]/.test(su) || /ENDERECO DE ENTREGA/.test(su);
}
function isRemLine(su) {
  return hasWordFuzzy(su, ['REMETENTE'], 2) || hasWordFuzzy(su, ['EXPEDIDOR'], 1) ||
    /^\s*(DE|FROM|ORIGEM|REMET)\s*[:.]/.test(su) || /\bDEVOLUCAO\s*:/.test(su);
}

// ---------- formatação ----------
const SMALL = new Set(['da','das','de','do','dos','e','em','na','nas','no','nos','a','o','à','ao','aos','com','sem','por']);
export function titleCase(s) {
  const words = String(s ?? '').toLocaleLowerCase('pt-BR').split(/(\s+|-|\/)/);
  let first = true;
  return words.map(w => {
    if (!w.trim() || w === '-' || w === '/') return w;
    const wu = U(w);
    let r;
    if (/^(I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII|XV|XX)$/.test(wu)) r = wu;
    else if (/^s\/n/.test(w)) r = 'S/N';
    else if (/^\d/.test(w)) r = w.toUpperCase();
    else if (!first && SMALL.has(w)) r = w;
    else r = w.charAt(0).toLocaleUpperCase('pt-BR') + w.slice(1);
    first = false;
    return r;
  }).join('');
}

// "R. DR. JOAO" -> "Rua Doutor Joao" (título e tipo por extenso, ajuda geocodificação e comparação)
export function expandStreet(s) {
  let str = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!str) return '';
  const wasUpper = str === str.toUpperCase() || str === str.toLowerCase();
  const su = U(str);
  let out = str;
  const m = STREET_START.exec(su);
  if (m) {
    const t = m[1] ? TYPE_NICE[m[1]] : TYPE_ABBR[m[2] || m[3]];
    out = t + ' ' + str.slice(m[0].length).replace(/^[\s.:]+/, '');
  }
  out = out.replace(/(^|\s)([A-Za-zÀ-ÿ]{1,5})\.(?=\s|[A-Za-zÀ-ÿ])/g, (all, sp, ab) => {
    const k = U(ab); return TITLE_ABBR[k] ? sp + TITLE_ABBR[k] + ' ' : all;
  });
  // abreviações sem ponto (só em texto MAIÚSCULO, típico de etiqueta)
  out = out.replace(/(^|\s)(DR|DRA|PROF|ENG|CEL|GAL|PRES|STA|STO|MAL|CAP|TEN|SGT|VER|DEP|SEN|GOV|BRIG|ALM|CMTE|DES|VISC|JD|PQ|VL)(?=\s+\S)/g,
    (all, sp, ab) => sp + TITLE_ABBR[ab]);
  out = out.replace(/(^|\s)N\.?\s?(SRA|SENHORA)(?=\s|$)/gi, '$1Nossa Senhora').replace(/(^|\s)NSA\.?\s?SRA\.?(?=\s|$)/gi, '$1Nossa Senhora');
  out = out.replace(/\s+/g, ' ').trim();
  return wasUpper ? titleCase(out) : out;
}

// Bairro/cidade: "JD. SAO PAULO" -> "Jardim São Paulo" (sem trocar acentos)
export function expandPlace(s) {
  let str = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!str) return '';
  const wasUpper = str === str.toUpperCase() || str === str.toLowerCase();
  str = str.replace(/^(JD|JARD|PQ|PRQ|VL|CJ|CONJ|RES|COND|STA|STO|N\.?\s?SRA|PRES|DR|PROF|ENG|CEL)(\.\s*|\s+)/i, (all, ab) => {
    const k = U(ab).replace(/[.\s]/g, '');
    const map = { JD:'Jardim', JARD:'Jardim', PQ:'Parque', PRQ:'Parque', VL:'Vila', CJ:'Conjunto', CONJ:'Conjunto', RES:'Residencial',
      COND:'Condomínio', STA:'Santa', STO:'Santo', NSRA:'Nossa Senhora', PRES:'Presidente', DR:'Doutor', PROF:'Professor', ENG:'Engenheiro', CEL:'Coronel' };
    return (map[k] || ab) + ' ';
  });
  return wasUpper ? titleCase(str) : str;
}

// Palavras com dígitos trocados ("ANT0NIO" -> "ANTONIO"), preservando números de verdade.
export function fixLetters(s) {
  return String(s ?? '').split(' ').map(w => {
    const dig = w.replace(/[^0-9]/g, '').length, let_ = w.replace(/[^A-Za-zÀ-ÿ]/g, '').length;
    if (dig && let_ >= 3 && dig / (dig + let_) < 0.4) {
      const lower = w === w.toLowerCase();
      const r = w.replace(/[0-9]/g, c => TO_LETTER[c] || c);
      return lower ? r.toLowerCase() : r;
    }
    return w;
  }).join(' ');
}

const STOP = new Set(['DE','DA','DO','DAS','DOS','E','A','O','EM','NA','NO']);
const TYPE_TOKENS = new Set([...TYPE_FULL, ...Object.keys(TYPE_ABBR)]);
export function streetTokens(s) {
  return U(expandStreet(s)).replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(t => t && !STOP.has(t) && !TYPE_TOKENS.has(t));
}
export function streetSimilarity(a, b) {
  const A = streetTokens(a), B = streetTokens(b);
  if (!A.length || !B.length) return 0;
  const used = new Set(); let match = 0;
  for (const t of A) {
    for (let j = 0; j < B.length; j++) {
      if (used.has(j)) continue;
      const u = B[j];
      const ok = t === u || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u)) ||
        (t.length >= 4 && u.length >= 4 && lev(t, u, 1) <= 1) || (t.length >= 6 && u.length >= 6 && lev(t, u, 2) <= 2);
      if (ok) { match++; used.add(j); break; }
    }
  }
  return match / Math.max(A.length, B.length);
}

function cleanPiece(s) { return String(s ?? '').replace(/^[\s,;:.\-–|]+|[\s,;:\-–|]+$/g, '').replace(/\s+/g, ' ').trim(); }
function letterRatio(s) { const a = s.replace(/[^A-Za-zÀ-ÿ]/g, '').length; const t = s.replace(/\s/g, '').length; return t ? a / t : 0; }

// ---------- número da casa ----------
function findHouseNumber(vu, from, blocked) {
  const d = fixDigitsLine(vu);
  const NUM = /(\d{1,6})(?:\s?-?\s?([A-Z])(?![A-Z0-9]))?(?![0-9])/g;
  NUM.lastIndex = from;
  const cands = []; let m;
  while ((m = NUM.exec(d))) {
    const start = m.index, end = start + m[0].length;
    if (blocked.some(b => start < b.end && end > b.start)) continue;
    const prevCh = d[start - 1] || ' ';
    if (/[A-Z0-9]/.test(prevCh) && !/[º°O]/.test(prevCh)) continue;
    const before = d.slice(from, start);
    const prevTok = (before.match(/([A-Z0-9º°]+)\W*$/) || [])[1] || '';
    const nextTok = (d.slice(end).match(/^\W*([A-Z0-9]+)/) || [])[1] || '';
    const sep = /(,|;|N[º°O]?\.?|NUMERO|NUM\.?|NRO\.?|NR\.?)\s*:?\s*$/.test(before);
    let score = 0;
    if (sep) score += 3;
    if (/^(DE|DA|DO|DAS|DOS)$/.test(nextTok)) score -= 5;
    if (COMPL_RE.test(prevTok) && !sep) score -= 6;
    if (!before.trim()) score -= 4;
    if (m[1].length > 5) score -= 2;
    if (prevTok === 'KM') score -= 1;
    let value = String(parseInt(m[1], 10));
    if (m[2] && !/[A-Z]{2}/.test(d.slice(end - 1, end + 1))) value += m[2];
    cands.push({ start, end, value, score });
  }
  const SN = /(^|[\s,.\-])(S\s?\/\s?N[º°O]?|SN|SEM\s+NUMERO|SEM\s+N[º°O]\.?)(?![A-Z0-9])/g;
  SN.lastIndex = from;
  while ((m = SN.exec(d))) cands.push({ start: m.index + m[1].length, end: m.index + m[0].length, value: 'S/N', score: 1 });
  const ok = cands.filter(c => c.score > -3).sort((a, b) => b.score - a.score || a.start - b.start);
  return ok[0] || null;
}

// Divide o resto da linha (depois do número) em complemento/bairro/cidade/UF/CEP.
const CITY_STATE_SAME = new Set(['SAO PAULO', 'RIO DE JANEIRO']);
function parseRest(rest, out) {
  let r = rest;
  const ceps = findCEPs(U(r));
  if (ceps.length) {
    if (!out.cep) out.cep = ceps[0].cep;
    for (const c of ceps.slice().reverse()) r = r.slice(0, c.start) + ' , ' + r.slice(c.end);
  }
  r = r.replace(/\bCEP\b\s*:?/gi, ',');
  const parts = r.split(/\s*[,;|]\s*|\s+[-–]\s+|\s+[-–](?=[A-Za-zÀ-ÿ])/).map(cleanPiece).filter(Boolean);
  // do fim para o começo: UF, "Cidade/UF", estado por extenso, cidade
  let gotState = false;
  if (parts.length) {
    const last = parts[parts.length - 1], lu = U(last);
    const mm = /^(.*?[A-Z].*?)\s*(?:\/|-|–)\s*([A-Z]{2})\.?$/.exec(lu);
    const sp = /^([A-Z][A-Z ']*[A-Z])\s+([A-Z]{2})$/.exec(lu);   // "Campinas SP"
    if (UF_SET.has(lu)) { if (!out.state) out.state = lu; parts.pop(); gotState = true; }
    else if (sp && UF_SET.has(sp[2]) && !COMPL_RE.test(lu) && !/^(RUA|AV|AVENIDA|TRAVESSA|ALAMEDA|ESTRADA|RODOVIA)\b/.test(lu)) {
      if (!out.city) out.city = cleanPiece(last.slice(0, sp[1].length));
      if (!out.state) out.state = sp[2];
      parts.pop(); gotState = 'city';
    }
    else if (mm && UF_SET.has(mm[2]) && !COMPL_RE.test(lu)) {
      if (!out.city) out.city = cleanPiece(last.slice(0, mm[1].length));
      if (!out.state) out.state = mm[2];
      parts.pop(); gotState = 'city';
    } else if (parts.length >= 2 && ufFromName(lu) && lu.length > 2) {
      if (!out.state) out.state = ufFromName(lu);
      if (CITY_STATE_SAME.has(lu.replace(/[^A-Z ]/g, '').trim()) && (parts.length < 3 || /\d/.test(parts[parts.length - 2]) || COMPL_RE.test(U(parts[parts.length - 2])))) {
        if (!out.city) out.city = last; gotState = 'city';
      }
      parts.pop(); if (!gotState) gotState = true;
    }
  }
  if (gotState === true && parts.length) {
    const c = parts[parts.length - 1], cu = U(c);
    if (letterRatio(c) >= 0.7 && !COMPL_RE.test(cu)) { if (!out.city) out.city = c; parts.pop(); }
  }
  for (const p of parts) {
    const pu = U(p);
    if (COMPL_RE.test(pu)) { out._compl.push(p); continue; }
    if (/^\d{1,5}[A-Z]?$/.test(pu) && out._compl.length) { out._compl[out._compl.length - 1] += ' ' + p; continue; }
    if (letterRatio(p) < 0.5) { out._compl.push(p); continue; }
    if (!out.neighborhood) out.neighborhood = p;
    else if (!out.city) out.city = p;
    else out._compl.push(p);
  }
}

// Interpreta uma linha de logradouro: "R. das Flores, 120 - Apto 3 - Centro"
export function parseStreetLine(v, out = null) {
  v = String(v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  out = out || { street: '', number: '', neighborhood: '', city: '', state: '', cep: '', _compl: [] };
  const vu = U(v);
  const d = fixDigitsLine(vu);
  const blocked = [...findCEPs(vu), ...phoneSpans(d)];
  const tm = STREET_START.exec(vu);
  const from = tm ? tm[0].length : 0;
  const hn = findHouseNumber(vu, from, blocked);
  let streetPart, rest = '';
  if (hn) {
    streetPart = v.slice(0, hn.start);
    rest = v.slice(hn.end);
    out.number = hn.value;
  } else {
    // sem número: o nome vai até o primeiro separador forte
    const cut = vu.slice(from).search(/\s*[,;|]\s*|\s+[-–]\s+/);
    if (cut >= 0) { streetPart = v.slice(0, from + cut); rest = v.slice(from + cut); }
    else streetPart = v;
  }
  streetPart = streetPart.replace(/[\s,;:\-–]*(N[º°oO]?\.?|N[uú]mero|NUM\.?|NRO\.?|NR\.?)?\s*:?\s*$/i, '');
  out.street = cleanPiece(streetPart);
  if (rest) parseRest(rest, out);
  return out;
}

// ---------- campos rotulados ("Bairro: Centro") ----------
const LABELS = [
  ['street', 'ENDERECO DE ENTREGA|ENDERECO|ENDEREC0|LOGRADOURO|END'],
  ['number', 'NUMERO|NUM|NRO|N[º°O]'],
  ['complement', 'COMPLEMENTO|COMPL|COMP'],
  ['neighborhood', 'BAIRRO|BRO|DISTRITO'],
  ['city', 'CIDADE|MUNICIPIO|LOCALIDADE'],
  ['state', 'ESTADO|UF'],
  ['cep', 'CEP'],
  ['notes', 'PONTO DE REFERENCIA|REFERENCIA|REF|OBSERVACAO|OBSERVACOES|OBS'],
  ['name', 'DESTINATARIO|DESTINATARIA|NOME|RECEBEDOR|PARA|DEST'],
  ['phone', 'TELEFONE|CELULAR|FONE|TEL|CEL|WHATSAPP|CONTATO'],
];
const LABEL_RE = new RegExp('(^|[\\s,;|])(' + LABELS.map(l => l[1]).join('|') + ')\\s*[:]', 'g');
function labelField(lbl) {
  const u = lbl.replace(/\s+/g, ' ');
  for (const [f, alt] of LABELS) if (new RegExp('^(' + alt + ')$').test(u)) return f;
  return null;
}
function labeledFields(line) {
  const su = U(line);
  const hits = []; let m;
  LABEL_RE.lastIndex = 0;
  while ((m = LABEL_RE.exec(su))) hits.push({ field: labelField(m[2]), start: m.index + m[1].length, vstart: m.index + m[0].length });
  return hits.map((h, i) => ({ field: h.field, value: cleanPiece(line.slice(h.vstart, i + 1 < hits.length ? hits[i + 1].start : line.length)), start: h.start }))
    .filter(h => h.field);
}

// ---------- etiqueta completa ----------
export function parseLabel(text) {
  const lines = String(text ?? '').normalize('NFC').split(/\r?\n/)
    .map(l => l.replace(/[“”"`´^~_=*•·]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(l => l.replace(/[^A-Za-z0-9À-ÿ]/g, '').length >= 2);
  const L = lines.map(o => ({ o, u: U(o) }));
  const res = { street: '', number: '', complement: '', neighborhood: '', city: '', state: '', cep: '',
    recipient: '', phone: '', notes: '', confidence: 'low', review: [] };
  if (!L.length) { res.review.push('Etiqueta sem texto legível'); return res; }

  // 1) seção do destinatário (descarta o bloco do remetente)
  const dest = L.findIndex(x => isDestLine(x.u));
  const rems = L.map((x, i) => (isRemLine(x.u) && !isDestLine(x.u) ? i : -1)).filter(i => i >= 0);
  const remBlock = new Set();
  for (const r of rems) {
    if (dest >= 0 && r < dest) {
      for (let i = r; i < dest; i++) remBlock.add(i);
      continue;
    }
    let end = Math.min(L.length - 1, r + 4);
    for (let i = r; i <= Math.min(L.length - 1, r + 6); i++) { if (dest > r && i >= dest) break; if (findCEPs(L[i].u).length) { end = i; break; } }
    for (let i = r; i <= end; i++) if (!(dest > r && i >= dest)) remBlock.add(i);
  }
  let sec = L.map((_, i) => i).filter(i => !remBlock.has(i) && (dest < 0 || i >= dest));
  if (!sec.length) sec = L.map((_, i) => i);

  // 2) campos rotulados
  const F = {};
  for (const i of sec) for (const f of labeledFields(L[i].o)) { if (!F[f.field] && f.value) F[f.field] = { ...f, line: i }; }

  // 3) linha do logradouro
  let best = null;
  for (const i of sec) {
    const lf = labeledFields(L[i].o);
    let v = L[i].o, bonus = 0;
    const st = lf.find(f => f.field === 'street');
    if (st) { v = st.value; bonus = 4; }
    else if (lf.length && lf[0].start <= 1) continue; // linha rotulada com outro campo
    v = v.replace(/^[\s\-–:.,]+/, '');
    let vu = U(v);
    let tm = STREET_START.exec(vu), score = bonus;
    if (!tm) { // tipo de logradouro no meio da linha ("Maria Silva, Rua X 10")
      const mid = /[,:]\s*((?:RUA|AVENIDA|AV|ALAMEDA|TRAVESSA|ESTRADA|RODOVIA|PRACA)(?![A-Z]))/.exec(vu);
      if (mid && !bonus) { v = v.slice(mid.index + mid[0].length - mid[1].length); vu = U(v); tm = STREET_START.exec(vu); score -= 1; }
    }
    if (tm) score += (tm[1] ? 3 : 2);
    else if (!bonus) continue;
    if (BAD_WORDS.test(vu)) score -= 4;
    if (dest >= 0 && i === dest && !st) score -= 1;
    const probe = parseStreetLine(v);
    if (probe.number) score += 2;
    if (letterRatio(probe.street) < 0.5) score -= 3;
    if (!best || score > best.score) best = { i, v, score };
  }
  // fallback: "Nome da rua 123" sem tipo
  if (!best) {
    for (const i of sec) {
      const x = L[i];
      if (isDestLine(x.u) || isRemLine(x.u) || BAD_WORDS.test(x.u) || labeledFields(x.o).length) continue;
      const m = /^([A-Z][A-Z .'-]{3,}?)\s*,?\s*(?:N[º°O]?\.?\s*)?(\d{1,5}[A-Z]?)(?![0-9])/.exec(fixDigitsLine(x.u));
      if (m && !findCEPs(x.u).some(c => c.start <= m[0].length)) { best = { i, v: x.o, score: 0 }; break; }
    }
  }

  const out = { street: '', number: '', neighborhood: '', city: '', state: '', cep: '', _compl: [] };
  const usedLines = new Set(best ? [best.i] : []);
  if (best) {
    // endereço numa linha só, separado por vírgulas, que quebrou na etiqueta: junta a continuação
    let v = best.v;
    for (let j = best.i + 1, k = 0; k < 2 && sec.includes(j) && (v.match(/,/g) || []).length >= 2; j++, k++) {
      const x = L[j];
      if (labeledFields(x.o).length || isRemLine(x.u) || isDestLine(x.u) || STREET_START.test(x.u) || COMPL_RE.test(x.u)) break;
      if (!/,/.test(x.o) && !findCEPs(x.u).length && !/(^|[\s,\/-])[A-Z]{2}\s*$/.test(x.u)) break;
      v += ' ' + x.o; usedLines.add(j);
    }
    best.v = v;
    parseStreetLine(v, out);
  }

  // 4) linhas seguintes: complemento / número / bairro
  if (best) {
    const after = sec.filter(i => i > best.i && !usedLines.has(i)).slice(0, 3);
    for (const i of after) {
      const x = L[i];
      if (labeledFields(x.o).length || isRemLine(x.u)) break;
      if (findCEPs(x.u).length) break;
      if (/(\/|-|–)\s*[A-Z]{2}\s*$/.test(x.u) && UF_SET.has(x.u.trim().slice(-2))) break;
      const c = cleanPiece(x.o), cu = U(c);
      if (!out.number) {
        const nm = /^(?:N[º°O]?\.?\s*|NUMERO\s*:?\s*)?(\d{1,6}[A-Z]?)(?![0-9])\s*[,\-–]?\s*(.*)$/.exec(fixDigitsLine(cu));
        if (nm) { out.number = String(parseInt(nm[1], 10)) + nm[1].replace(/^\d+/, ''); if (nm[2]) parseRest(c.slice(c.length - nm[2].length), out); usedLines.add(i); continue; }
      }
      if (COMPL_RE.test(cu)) { parseRest(c, out); usedLines.add(i); continue; }
      if (letterRatio(c) >= 0.7 && !out.neighborhood && c.length <= 45 && !BAD_WORDS.test(cu)) {
        // "Centro, São Paulo" ou "Vila Nova - Campinas/SP" também passam por aqui
        parseRest(c, out); usedLines.add(i); continue;
      }
      break;
    }
  }

  // 5) campos rotulados prevalecem
  if (F.number && !out.number) { const n = /(\d{1,6}[A-Z]?)|S\s?\/\s?N/i.exec(fixDigitsLine(U(F.number.value))); if (n) out.number = n[1] ? String(parseInt(n[1], 10)) + n[1].replace(/^\d+/, '') : 'S/N'; }
  if (F.complement) out._compl.unshift(F.complement.value);
  if (F.neighborhood) out.neighborhood = F.neighborhood.value.replace(/\s*(CEP|Cidade).*$/i, '');
  if (F.city) {
    const cv = F.city.value, cu = U(cv);
    const mm = /^(.*?[A-Z].*?)\s*(?:\/|-|–|,)\s*([A-Z]{2}|[A-Z ]{4,})\.?$/.exec(cu);
    if (mm && ufFromName(mm[2])) { out.city = cleanPiece(cv.slice(0, mm[1].length)); out.state = ufFromName(mm[2]); }
    else out.city = cleanPiece(cv);
  }
  if (F.state) { const uf = ufFromName(F.state.value.split(/[\s,\-–/]+/)[0]) || ufFromName(F.state.value); if (uf) out.state = uf; }

  // 6) CEP: rotulado > na seção > em qualquer lugar
  let cep = '';
  if (F.cep) { const c = findCEPs(U(F.cep.value)); if (c.length) cep = c[0].cep; else { const dd = onlyDigits(fixDigitsLine(U(F.cep.value))); if (dd.length === 8) cep = dd; } }
  if (!cep && out.cep) cep = out.cep;
  if (!cep) {
    let bestC = null;
    for (const i of sec) {
      for (const c of findCEPs(L[i].u)) {
        let s = 0;
        if (/CEP\s*:?\s*$/.test(L[i].u.slice(Math.max(0, c.start - 8), c.start))) s += 3;
        if (/[A-Z]{3,}\s*(\/|-|–)\s*[A-Z]{2}\b/.test(L[i].u)) s += 2;
        if (best && i >= best.i) s += 1;
        if (!bestC || s > bestC.s) bestC = { cep: c.cep, s, i };
      }
    }
    if (!bestC) for (let i = 0; i < L.length; i++) if (!remBlock.has(i)) { const c = findCEPs(L[i].u); if (c.length) { bestC = { cep: c[0].cep, i }; break; } }
    if (bestC) cep = bestC.cep;
  }
  out.cep = cep;

  // 7) cidade/UF em linha própria ("01310-100 São Paulo/SP", "Campinas - SP")
  if (!out.city || !out.state) {
    const order = best ? sec.filter(i => i >= best.i).concat(sec.filter(i => i < best.i)) : sec;
    for (const i of order) {
      if (i === best?.i && out.city) continue;
      let s = L[i].o;
      const cs = findCEPs(L[i].u);
      for (const c of cs.slice().reverse()) s = s.slice(0, c.start) + ' '.repeat(c.end - c.start) + s.slice(c.end);
      s = s.replace(/\bCEP\b\s*:?/gi, '   ');
      const su = U(s);
      const re = /([A-Z][A-Z .'’-]*?[A-Z])\s*(?:\/|-|–|,)\s*([A-Z]{2})(?![A-Z])/g; let mm, hit = null;
      while ((mm = re.exec(su))) if (UF_SET.has(mm[2])) hit = mm;
      if (!hit && cs.length) { const m3 = /([A-Z][A-Z .'’-]*?[A-Z]{3})[I1L|]([A-Z]{2})\s*$/.exec(su); if (m3 && UF_SET.has(m3[2])) hit = m3; }
      if (!hit && cs.length) { const m2 = /([A-Z][A-Z .'’-]*?[A-Z])\s+([A-Z]{2})\s*[.,]?\s*(BR|BRASIL|BRAZIL)?\s*$/.exec(su); if (m2 && UF_SET.has(m2[2])) hit = m2; }
      if (hit) {
        let city = cleanPiece(s.slice(hit.index, hit.index + hit[1].length));
        const pre = cleanPiece(s.slice(0, hit.index));
        // "Centro - São Paulo/SP": a parte antes pode ser bairro
        const cityParts = city.split(/\s{3,}|\s+[-–]\s+|,\s*/).map(cleanPiece).filter(Boolean);
        if (cityParts.length > 1) { city = cityParts.pop(); if (!out.neighborhood && i !== best?.i) out.neighborhood = cityParts.join(' '); }
        if (BAD_WORDS.test(U(city)) || isRemLine(U(city))) continue;
        if (!out.city) out.city = city;
        if (!out.state) out.state = hit[2];
        if (pre && !out.neighborhood && i !== best?.i && letterRatio(pre) > 0.7 && !isDestLine(U(pre)) && !labeledFields(pre).length) out.neighborhood = pre;
        break;
      }
      // "São Paulo, São Paulo" (estado por extenso)
      const parts = su.split(/\s*,\s*|\s+[-–]\s+/);
      if (parts.length >= 2) {
        const uf = ufFromName(parts[parts.length - 1]);
        if (uf && parts[parts.length - 2].trim().length >= 3 && !/\d/.test(parts[parts.length - 2])) {
          const raw = s.split(/\s*,\s*|\s+[-–]\s+/);
          if (!out.city) out.city = cleanPiece(raw[raw.length - 2]);
          if (!out.state) out.state = uf;
          break;
        }
      }
    }
  }

  // 8) destinatário, telefone, referência
  if (F.name && F.name.value && letterRatio(F.name.value) > 0.6) res.recipient = F.name.value;
  else if (dest >= 0) {
    const after = L[dest].o.replace(/^.*?(destinat[aá]ri[oa]|recebedor|para|dest)\s*[:.]?\s*/i, '');
    if (after && after !== L[dest].o && letterRatio(after) > 0.7 && after.length > 3) res.recipient = after;
    else {
      const nx = L[dest + 1];
      if (nx && (!best || best.i !== dest + 1) && letterRatio(nx.o) > 0.75 && !labeledFields(nx.o).length && !STREET_START.test(nx.u) && !findCEPs(nx.u).length) res.recipient = nx.o;
    }
  }
  res.recipient = titleCase(cleanPiece(res.recipient.replace(/\(.*?\)|\[.*?\]/g, ''))).slice(0, 48);
  if (F.phone) { const p = phoneSpans(fixDigitsLine(U(F.phone.value))); if (p.length) res.phone = p[0].v; else res.phone = onlyDigits(F.phone.value).slice(0, 13); }
  if (!res.phone) for (const i of sec) { if (!/TEL|FONE|CEL|\(\d{2}\)/.test(L[i].u)) continue; const p = phoneSpans(fixDigitsLine(L[i].u)); if (p.length) { res.phone = p[0].v; break; } }
  if (F.notes) res.notes = F.notes.value.slice(0, 120);

  // 9) normalização final
  res.street = out.street ? expandStreet(fixLetters(out.street)) : '';
  res.number = out.number;
  res.complement = titleCaseIfUpper(cleanPiece(out._compl.join(' ').replace(/\s*[-–]\s*$/, ''))).slice(0, 60);
  res.neighborhood = expandPlace(titleCaseIfUpper(fixLetters(cleanPiece(out.neighborhood)))).slice(0, 48);
  res.city = titleCaseIfUpper(fixLetters(cleanPiece(out.city))).slice(0, 48);
  res.state = out.state || '';
  res.cep = out.cep || '';
  if (res.neighborhood && U(res.neighborhood) === U(res.city)) res.neighborhood = '';

  if (!res.street) res.review.push('Rua não identificada');
  if (!res.number) res.review.push('Número não identificado');
  if (!res.cep && !res.city) res.review.push('Cidade/CEP não identificados');
  res.confidence = res.street && res.number && (res.cep || res.city) ? 'high' : res.street && res.number ? 'medium' : 'low';
  return res;
}
function titleCaseIfUpper(s) { return s && (s === s.toUpperCase() || s === s.toLowerCase()) && /[A-Za-z]/.test(deaccent(s)) ? titleCase(s) : s; }
export const niceCase = titleCaseIfUpper;

// Texto digitado: "01310-100 1578", "av paulista 1578 sp", "Rua X, 10 - Centro, Campinas"
export function parseTyped(text) {
  const t = String(text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const tu = U(t);
  const ceps = findCEPs(tu);
  if (ceps.length && ceps[0].start <= 2) {
    const rest = t.slice(ceps[0].end);
    const m = /^\s*[,;\-–]?\s*(?:N[º°o]?\.?\s*|n[uú]mero\s*)?(\d{1,6}[A-Za-z]?|s\/?n)?\s*[,;\-–]?\s*(.*)$/i.exec(rest);
    return { street: '', number: m && m[1] ? (/^s/i.test(m[1]) ? 'S/N' : m[1].toUpperCase()) : '', complement: m ? cleanPiece(m[2]) : '',
      neighborhood: '', city: '', state: '', cep: ceps[0].cep, cepFirst: true };
  }
  const r = parseLabel(t);
  if (!r.street) {
    const m = /^(.*?[A-Za-zÀ-ÿ].*?)\s*,?\s*(\d{1,6}[A-Za-z]?)(?![0-9])\s*(.*)$/.exec(t);
    if (m) { r.street = titleCaseIfUpper(cleanPiece(m[1])); r.number = m[2].toUpperCase(); }
    else r.street = titleCaseIfUpper(t);
  }
  return r;
}

// ---------- códigos de barras ----------
// DataMatrix dos Correios: CEP destino(8) + nº(5) + CEP origem(8) + nº(5) + validador(1) + IDV(2) + etiqueta(13) ...
export function cepCheckDigit(cep) {
  const s = onlyDigits(cep).split('').reduce((a, b) => a + +b, 0);
  return (10 - (s % 10)) % 10;
}
export function parseCorreiosDM(raw) {
  const s = String(raw ?? '');
  if (!/^\d{27}/.test(s)) return null;
  const cep = s.slice(0, 8);
  const trk = (s.slice(29, 42).match(/^[A-Z]{2}\d{9}[A-Z]{2}$/) || s.match(/[A-Z]{2}\d{9}[A-Z]{2}/) || [])[0] || '';
  const validOk = +s[26] === cepCheckDigit(cep);
  if (!trk && !validOk) return null;
  let num = parseInt(s.slice(8, 13), 10) || 0;
  if (!num && s.length >= 76) num = parseInt(s.slice(71, 76), 10) || 0;
  const compl = s.length >= 96 ? s.slice(76, 96).trim() : '';
  const phone = s.length >= 113 ? onlyDigits(s.slice(101, 113)).replace(/^0+/, '') : '';
  return { cep, number: num ? String(num) : '', complement: compl, tracking: trk, phone: phone.length >= 10 ? phone : '' };
}

const PRODUCT_FORMATS = new Set(['ean_13', 'ean_8', 'upc_a', 'upc_e']);
// Classifica um código lido: identificador do pacote, dica de CEP etc.
export function classifyCode(raw, format = '') {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const dm = parseCorreiosDM(s);
  if (dm) return { kind: 'correios', id: dm.tracking || s.slice(0, 42), dm };
  if (PRODUCT_FORMATS.has(format)) return { kind: 'product' };
  if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(s)) return { kind: 'tracking', id: s };
  if (s[0] === '{') {
    try {
      const o = JSON.parse(s);
      const id = o.id ?? o.tracking ?? o.tracking_number ?? o.shipment_id ?? o.code ?? o.codigo;
      if (id != null) return { kind: 'json', id: String(id) };
    } catch { /* segue */ }
  }
  if (/^\d{8}$/.test(s) && format !== 'qr_code' && !/^0{5}/.test(s)) return { kind: 'cep', cep: s };
  if (s.length < 5) return null;
  return { kind: 'generic', id: s.replace(/\s+/g, ' ').slice(0, 64) };
}

// ---------- utilidades de endereço ----------
export function sameAddress(a, b) {
  if (!a || !b || !a.street || !b.street) return false;
  if (U(a.number || '').replace(/\W/g, '') !== U(b.number || '').replace(/\W/g, '')) return false;
  if (U(a.complement || '').replace(/\W/g, '') !== U(b.complement || '').replace(/\W/g, '')) return false;
  const ca = onlyDigits(a.cep), cb = onlyDigits(b.cep);
  if (ca && cb && ca !== cb) return false;
  if (!(ca && cb) && a.city && b.city && U(a.city) !== U(b.city)) return false;
  return streetSimilarity(a.street, b.street) >= 0.85;
}
export function geoKey(a) {
  return [streetTokens(a.street).join(' '), U(a.number || '').replace(/\W/g, ''), U(a.city || '').replace(/[^A-Z]/g, ''), a.state || '', onlyDigits(a.cep)].join('|');
}
export function line1(a) { return [a.street || 'Endereço sem rua', a.number ? a.number : 'S/N'].join(', '); }
export function line2(a) {
  return [a.complement, a.neighborhood, [a.city, a.state].filter(Boolean).join('-')].filter(Boolean).join(' · ');
}
export function fullAddress(a, withCep = true) {
  const p1 = [a.street, a.number && a.number !== 'S/N' ? a.number : ''].filter(Boolean).join(', ');
  const p2 = [a.neighborhood, [a.city, a.state].filter(Boolean).join(' - ')].filter(Boolean).join(', ');
  return [p1, p2, withCep && a.cep ? fmtCEP(a.cep) : '', a.street ? 'Brasil' : ''].filter(Boolean).join(', ');
}

// Junta o que foi lido com o que o CEP diz (ViaCEP). Retorna endereço corrigido e avisos.
export function mergeWithCEP(parsed, info) {
  const out = { ...parsed, review: [...(parsed.review || [])] };
  if (!info) return out;
  if (info.city) out.city = info.city;
  if (info.state) out.state = info.state;
  if (info.street) {
    const sim = parsed.street ? streetSimilarity(parsed.street, info.street) : 0;
    if (!parsed.street || sim >= 0.34) out.street = info.street;
    else out.review.push('Rua lida difere da rua do CEP');
    if (info.neighborhood && (!parsed.street || sim >= 0.34)) out.neighborhood = info.neighborhood;
  } else if (info.neighborhood && !out.neighborhood) out.neighborhood = info.neighborhood;
  out.review = out.review.filter(r => !(r === 'Rua não identificada' && out.street) && !(r === 'Cidade/CEP não identificados' && (out.city || out.cep)));
  out.confidence = out.street && out.number && out.city ? 'high' : out.street && out.number ? 'medium' : 'low';
  return out;
}
