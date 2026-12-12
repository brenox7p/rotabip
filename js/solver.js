// RotaBip — otimizador de rota.
// Problema: sair de um ponto, visitar todas as paradas e terminar (em qualquer lugar, de volta ou num ponto fixo)
// gastando o menor tempo total. Matriz de custos pode ser assimétrica (mão única, tempos reais de trânsito).
//  - até 12 paradas: solução exata (Held-Karp)
//  - acima disso: vizinho mais próximo + 2-opt + Or-opt + busca local iterada (double-bridge) com limite de tempo
// Paradas prioritárias são visitadas antes das demais.

const BIG = 1e9;
const EPS = 1e-7;

function rngFrom(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function pathCost(W, seq) { let c = 0; for (let k = 1; k < seq.length; k++) c += W[seq[k - 1]][seq[k]]; return c; }

// W: matriz (K x K) onde 0 = início, K-1 = fim, 1..K-2 = paradas. Retorna sequência completa [0, ..., K-1].
function heldKarp(W, K) {
  const m = K - 2, FULL = 1 << m, E = K - 1;
  const dp = new Float64Array(FULL * m).fill(Infinity);
  const par = new Int8Array(FULL * m).fill(-1);
  for (let j = 0; j < m; j++) dp[(1 << j) * m + j] = W[0][j + 1];
  for (let mask = 1; mask < FULL; mask++) {
    for (let j = 0; j < m; j++) {
      if (!(mask & (1 << j))) continue;
      const v = dp[mask * m + j];
      if (v === Infinity) continue;
      const row = W[j + 1];
      for (let k = 0; k < m; k++) {
        if (mask & (1 << k)) continue;
        const nm = mask | (1 << k), nv = v + row[k + 1];
        if (nv < dp[nm * m + k]) { dp[nm * m + k] = nv; par[nm * m + k] = j; }
      }
    }
  }
  let best = Infinity, bj = 0;
  for (let j = 0; j < m; j++) { const v = dp[(FULL - 1) * m + j] + W[j + 1][E]; if (v < best) { best = v; bj = j; } }
  const order = []; let mask = FULL - 1, j = bj;
  while (j >= 0) { order.push(j + 1); const p = par[mask * m + j]; mask &= ~(1 << j); j = p; }
  order.reverse();
  return [0, ...order, E];
}

function nearestNeighbor(W, K, rnd, noise = 0) {
  const seq = [0], used = new Uint8Array(K); used[0] = 1; used[K - 1] = 1;
  let cur = 0;
  for (let step = 0; step < K - 2; step++) {
    let best = -1, bv = Infinity;
    for (let j = 1; j < K - 1; j++) {
      if (used[j]) continue;
      const v = W[cur][j] * (noise ? 1 + noise * rnd() : 1);
      if (v < bv) { bv = v; best = j; }
    }
    seq.push(best); used[best] = 1; cur = best;
  }
  seq.push(K - 1);
  return seq;
}

// 2-opt assimétrico: custo do trecho invertido calculado em O(1) com somas prefixadas.
function twoOpt(W, seq) {
  const n = seq.length;
  if (n < 4) return false;
  const F = new Float64Array(n), B = new Float64Array(n);
  const prefix = from => { for (let k = Math.max(1, from); k < n; k++) { F[k] = F[k - 1] + W[seq[k - 1]][seq[k]]; B[k] = B[k - 1] + W[seq[k]][seq[k - 1]]; } };
  prefix(1);
  let any = false, improved = true;
  while (improved) {
    improved = false;
    for (let i = 1; i < n - 2; i++) {
      for (let j = i + 1; j < n - 1; j++) {
        const a = seq[i - 1], b = seq[i], c = seq[j], d = seq[j + 1];
        const delta = W[a][c] + W[b][d] + (B[j] - B[i]) - W[a][b] - W[c][d] - (F[j] - F[i]);
        if (delta < -EPS) {
          for (let x = i, y = j; x < y; x++, y--) { const t = seq[x]; seq[x] = seq[y]; seq[y] = t; }
          prefix(i);
          improved = any = true;
        }
      }
    }
  }
  return any;
}

// Or-opt: move blocos de 1 a 3 paradas para outra posição (também invertidos).
function orOpt(W, seq) {
  let any = false, improved = true;
  while (improved) {
    improved = false;
    const n = seq.length;
    for (let L = 1; L <= 3; L++) {
      for (let i = 1; i + L - 1 <= n - 2; i++) {
        const sF = seq[i], sL = seq[i + L - 1], p = seq[i - 1], q = seq[i + L];
        const gain = W[p][sF] + W[sL][q] - W[p][q];
        if (gain <= EPS) continue;
        let fwd = 0, rev = 0;
        for (let t = i; t < i + L - 1; t++) { fwd += W[seq[t]][seq[t + 1]]; rev += W[seq[t + 1]][seq[t]]; }
        let bestD = -EPS, bestJ = -1, bestRev = false;
        for (let j = 0; j < n - 1; j++) {
          if (j >= i - 1 && j <= i + L - 1) continue;
          const x = seq[j], y = seq[j + 1], wxy = W[x][y];
          const dF = W[x][sF] + W[sL][y] - wxy - gain;
          if (dF < bestD) { bestD = dF; bestJ = j; bestRev = false; }
          if (L > 1) {
            const dR = W[x][sL] + W[sF][y] - wxy + (rev - fwd) - gain;
            if (dR < bestD) { bestD = dR; bestJ = j; bestRev = true; }
          }
        }
        if (bestJ >= 0) {
          const seg = seq.splice(i, L);
          if (bestRev) seg.reverse();
          const pos = bestJ < i ? bestJ + 1 : bestJ + 1 - L;
          seq.splice(pos, 0, ...seg);
          improved = any = true;
        }
      }
    }
  }
  return any;
}

function localSearch(W, seq) {
  let guard = 0;
  while (guard++ < 1000) {
    const a = twoOpt(W, seq);
    const b = orOpt(W, seq);
    if (!a && !b) break;
  }
  return seq;
}

function doubleBridge(seq, rnd) {
  const m = seq.length - 2; // internos em 1..m
  const cuts = new Set();
  while (cuts.size < 3) cuts.add(1 + Math.floor(rnd() * m));
  const [p1, p2, p3] = [...cuts].sort((a, b) => a - b);
  return [...seq.slice(0, p1), ...seq.slice(p2, p3), ...seq.slice(p1, p2), ...seq.slice(p3)];
}

// Resolve o caminho com extremos fixos em W (0 e K-1).
function solvePath(W, K, timeMs, rnd) {
  const m = K - 2;
  if (m <= 0) return [0, K - 1];
  if (m === 1) return [0, 1, K - 1];
  if (m <= 12) return heldKarp(W, K);
  const t0 = now();
  let best = localSearch(W, nearestNeighbor(W, K, rnd));
  let bestC = pathCost(W, best);
  // alguns inícios aleatorizados ajudam em instâncias "difíceis"
  for (let r = 0; r < 3 && now() - t0 < timeMs * 0.25; r++) {
    const s = localSearch(W, nearestNeighbor(W, K, rnd, 0.35));
    const c = pathCost(W, s);
    if (c < bestC - EPS) { best = s; bestC = c; }
  }
  let stall = 0;
  const maxStall = 300 + 8 * m;
  while (now() - t0 < timeMs && stall < maxStall) {
    const s = localSearch(W, doubleBridge(best, rnd));
    const c = pathCost(W, s);
    if (c < bestC - EPS) { best = s; bestC = c; stall = 0; } else stall++;
  }
  return best;
}

// Monta a matriz W do subproblema: início (índice da matriz ou -1 = livre), paradas, fim (índice, -1 = aberto).
function buildW(M, start, nodes, end) {
  const K = nodes.length + 2;
  const ids = [start, ...nodes, end];
  const W = new Array(K);
  for (let a = 0; a < K; a++) {
    W[a] = new Float64Array(K);
    for (let b = 0; b < K; b++) {
      const ia = ids[a], ib = ids[b];
      let v;
      if (a === b) v = 0;
      else if (a === 0 && ia < 0) v = 0;            // início livre
      else if (b === K - 1 && ib < 0) v = 0;        // fim aberto
      else if (a === K - 1 || b === 0) v = BIG;     // nunca sai do fim nem volta ao início
      else { v = M[ia][ib]; if (!(v >= 0) || !isFinite(v)) v = BIG / 1000; }
      W[a][b] = v;
    }
  }
  return { W, K, ids };
}

/**
 * @param {object} p
 * @param {number[][]} p.matrix custos (ex.: segundos) entre todos os pontos
 * @param {number} p.start índice do ponto de partida (-1 = livre)
 * @param {number} p.end índice do ponto final (-1 = terminar na última parada; use = start para voltar)
 * @param {number[]} p.stops índices das paradas a visitar
 * @param {number[]} [p.priority] índices (subconjunto de stops) que devem vir primeiro
 * @param {number} [p.timeMs] tempo máximo de otimização
 * @returns {{order:number[], cost:number}}
 */
export function solveRoute({ matrix, start = 0, end = -1, stops, priority = [], timeMs = 1500, seed = 7 }) {
  const rnd = rngFrom(seed);
  const pr = stops.filter(s => priority.includes(s));
  const rest = stops.filter(s => !priority.includes(s));
  const t = Math.max(50, timeMs);
  let order = [];
  if (pr.length && rest.length) {
    const share = Math.max(0.2, pr.length / stops.length);
    const a = buildW(matrix, start, pr, -1);
    const seqA = solvePath(a.W, a.K, t * share, rnd);
    const ordA = seqA.slice(1, -1).map(k => a.ids[k]);
    const b = buildW(matrix, ordA[ordA.length - 1], rest, end);
    const seqB = solvePath(b.W, b.K, t * (1 - share), rnd);
    order = [...ordA, ...seqB.slice(1, -1).map(k => b.ids[k])];
  } else {
    const a = buildW(matrix, start, stops, end);
    order = solvePath(a.W, a.K, t, rnd).slice(1, -1).map(k => a.ids[k]);
  }
  return { order, cost: routeCost(matrix, start, order, end) };
}

export function routeCost(M, start, order, end = -1) {
  let c = 0, prev = start;
  for (const s of order) { if (prev >= 0) c += M[prev][s]; prev = s; }
  if (end >= 0 && prev >= 0) c += M[prev][end];
  return c;
}

// Ordem simples "do mais perto para o mais longe" a partir do início (para comparação).
export function nearestOrder(M, start, stops) {
  const left = new Set(stops), order = []; let cur = start;
  while (left.size) {
    let best = -1, bv = Infinity;
    for (const s of left) { const v = cur >= 0 ? M[cur][s] : 0; if (v < bv) { bv = v; best = s; } }
    order.push(best); left.delete(best); cur = best;
  }
  return order;
}

// usado só pelos testes
export const __test = { heldKarp, nearestNeighbor, localSearch, buildW, solvePath, rngFrom };
