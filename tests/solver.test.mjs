// Testes do otimizador: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveRoute, routeCost, nearestOrder, __test } from '../js/solver.js';
const { buildW, solvePath, heldKarp, localSearch, nearestNeighbor, rngFrom } = __test;

function pts(n, seed) { const r = rngFrom(seed); return Array.from({ length: n }, () => [r() * 10000, r() * 10000]); }
function euclid(P) { return P.map(a => P.map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))); }
function asym(P, seed) { const r = rngFrom(seed); return P.map(a => P.map(b => Math.hypot(a[0] - b[0], a[1] - b[1]) * (1 + 0.6 * r()) + (a === b ? 0 : 30 * r()))); }
function permutations(arr) { if (arr.length <= 1) return [arr]; const out = []; arr.forEach((x, i) => { for (const p of permutations([...arr.slice(0, i), ...arr.slice(i + 1)])) out.push([x, ...p]); }); return out; }
function brute(M, start, stops, end) { let best = Infinity, bo = null; for (const p of permutations(stops)) { const c = routeCost(M, start, p, end); if (c < best) { best = c; bo = p; } } return { cost: best, order: bo }; }
function validPerm(order, stops) { assert.equal(order.length, stops.length); assert.deepEqual([...order].sort((a, b) => a - b), [...stops].sort((a, b) => a - b)); }

test('exato (Held-Karp) = força bruta, simétrico e assimétrico, todos os modos de fim', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const n = 3 + (seed % 6); // 3..8 paradas
    const P = pts(n + 2, seed);
    for (const M of [euclid(P), asym(P, seed * 7)]) {
      const stops = Array.from({ length: n }, (_, i) => i + 1);
      for (const [start, end] of [[0, -1], [0, 0], [0, n + 1], [-1, -1]]) {
        const r = solveRoute({ matrix: M, start, end, stops });
        validPerm(r.order, stops);
        const b = brute(M, start, stops, end);
        assert.ok(Math.abs(r.cost - b.cost) < 1e-6, `seed ${seed} start ${start} end ${end}: ${r.cost} vs ${b.cost}`);
      }
    }
  }
});

test('heurística chega no ótimo exato em instâncias de 12 paradas', () => {
  let worst = 0;
  for (let seed = 1; seed <= 15; seed++) {
    const P = pts(13, 100 + seed), M = seed % 2 ? euclid(P) : asym(P, seed);
    const stops = Array.from({ length: 12 }, (_, i) => i + 1);
    const { W, K } = buildW(M, 0, stops, -1);
    const exact = routeCostSeq(W, heldKarp(W, K));
    // força heurística chamando a busca local iterada diretamente
    const rnd = rngFrom(seed);
    let best = localSearch(W, nearestNeighbor(W, K, rnd)), bc = routeCostSeq(W, best);
    for (let k = 0; k < 400; k++) { const s = localSearch(W, db(best, rnd)); const c = routeCostSeq(W, s); if (c < bc) { best = s; bc = c; } }
    worst = Math.max(worst, bc / exact - 1);
  }
  assert.ok(worst < 0.005, `pior diferença ${(worst * 100).toFixed(2)}%`);
});
function routeCostSeq(W, seq) { let c = 0; for (let i = 1; i < seq.length; i++) c += W[seq[i - 1]][seq[i]]; return c; }
function db(seq, rnd) { const m = seq.length - 2, cuts = new Set(); while (cuts.size < 3) cuts.add(1 + Math.floor(rnd() * m)); const [a, b, c] = [...cuts].sort((x, y) => x - y); return [...seq.slice(0, a), ...seq.slice(b, c), ...seq.slice(a, b), ...seq.slice(c)]; }

test('pontos num círculo: volta completa ótima (perímetro)', () => {
  const n = 60, R = 3000;
  const P = Array.from({ length: n + 1 }, (_, i) => [R * Math.cos((i * 2 * Math.PI) / (n + 1)), R * Math.sin((i * 2 * Math.PI) / (n + 1))]);
  // embaralha os índices das paradas para não entregar a resposta pronta
  const M = euclid(P);
  const stops = Array.from({ length: n }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
  const r = solveRoute({ matrix: M, start: 0, end: 0, stops, timeMs: 1500 });
  const perim = (n + 1) * 2 * R * Math.sin(Math.PI / (n + 1));
  assert.ok(r.cost <= perim * 1.0001, `custo ${r.cost.toFixed(1)} vs perímetro ${perim.toFixed(1)}`);
});

test('pontos numa linha: do mais perto ao mais longe', () => {
  const P = Array.from({ length: 30 }, (_, i) => [i * 100, 0]);
  const stops = Array.from({ length: 29 }, (_, i) => i + 1).reverse();
  const r = solveRoute({ matrix: euclid(P), start: 0, end: -1, stops });
  assert.deepEqual(r.order, Array.from({ length: 29 }, (_, i) => i + 1));
});

test('200 paradas: rápido e bem melhor que "ir no mais perto"', () => {
  const P = pts(201, 42), M = euclid(P);
  const stops = Array.from({ length: 200 }, (_, i) => i + 1);
  const t0 = Date.now();
  const r = solveRoute({ matrix: M, start: 0, end: -1, stops, timeMs: 2000 });
  const ms = Date.now() - t0;
  validPerm(r.order, stops);
  const nn = routeCost(M, 0, nearestOrder(M, 0, stops), -1);
  console.log(`   200 paradas: ${ms} ms, otimizada ${(r.cost / 1000).toFixed(1)} km vs mais-perto ${(nn / 1000).toFixed(1)} km (-${((1 - r.cost / nn) * 100).toFixed(1)}%)`);
  assert.ok(ms < 3500, `demorou ${ms} ms`);
  assert.ok(r.cost < nn * 0.92);
});

test('assimétrico (mão única) com 80 paradas: custo coerente e melhor que o guloso', () => {
  const P = pts(81, 9), M = asym(P, 3);
  const stops = Array.from({ length: 80 }, (_, i) => i + 1);
  const r = solveRoute({ matrix: M, start: 0, end: 0, stops, timeMs: 1200 });
  validPerm(r.order, stops);
  assert.ok(Math.abs(r.cost - routeCost(M, 0, r.order, 0)) < 1e-6);
  const nn = routeCost(M, 0, nearestOrder(M, 0, stops), 0);
  assert.ok(r.cost < nn * 0.95, `${r.cost} vs ${nn}`);
});

test('prioridades vêm primeiro', () => {
  const P = pts(41, 5), M = euclid(P);
  const stops = Array.from({ length: 40 }, (_, i) => i + 1), priority = [7, 33, 21, 2];
  const r = solveRoute({ matrix: M, start: 0, end: -1, stops, priority });
  validPerm(r.order, stops);
  assert.deepEqual([...r.order.slice(0, 4)].sort((a, b) => a - b), [...priority].sort((a, b) => a - b));
});

test('casos pequenos e valores inválidos', () => {
  const M = [[0, 5, 9], [5, 0, Infinity], [9, NaN, 0]];
  assert.deepEqual(solveRoute({ matrix: M, start: 0, end: -1, stops: [] }).order, []);
  assert.deepEqual(solveRoute({ matrix: M, start: 0, end: -1, stops: [2] }).order, [2]);
  const r = solveRoute({ matrix: M, start: 0, end: -1, stops: [1, 2] });
  validPerm(r.order, [1, 2]);
});
