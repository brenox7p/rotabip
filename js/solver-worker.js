// Roda o otimizador fora da tela principal (não trava o app)
import { solveRoute, routeCost, nearestOrder } from './solver.js';
self.onmessage = e => {
  const { id, payload } = e.data || {};
  try {
    const result = solveRoute(payload);
    const base = nearestOrder(payload.matrix, payload.start, payload.stops);
    result.baseline = routeCost(payload.matrix, payload.start, base, payload.end);
    self.postMessage({ id, result });
  } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
