// Fits the scoring weights to recorded positions (logistic regression, solved with
// Newton's method): the weights are adjusted until the score of each position
// predicts as well as possible how the game went on to end.

import { FEATURE_COUNT } from '../src/engine/weights.ts';
import { ROW, ROW_PHASE, ROW_RESULT, ROW_SCORE } from './selfplay.ts';

const N = FEATURE_COUNT;
const MAX_ROWS = 600_000;
const MIN_ROWS = 2_000;

export interface FitOptions {
  /** How much of the target is the game's result; the rest is the search's own estimate. */
  resultWeight: number;
  /** Pull towards the previous weights, as a fraction of the data's weight. */
  ridge: number;
}

export interface FitResult {
  /** The fitted weights in hundredths, like the weights file. */
  weights: number[];
  rows: number;
  lossBefore: number;
  lossAfter: number;
}

/** Solves A x = b for a symmetric positive-definite A (Cholesky decomposition). */
function solve(a: Float64Array, b: Float64Array): Float64Array {
  const l = new Float64Array(N * N);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i * N + j];
      for (let k = 0; k < j; k++) sum -= l[i * N + k] * l[j * N + k];
      l[i * N + j] = i === j ? Math.sqrt(Math.max(sum, 1e-12)) : sum / l[j * N + j];
    }
  }
  const x = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= l[i * N + k] * x[k];
    x[i] = sum / l[i * N + i];
  }
  for (let i = N - 1; i >= 0; i--) {
    let sum = x[i];
    for (let k = i + 1; k < N; k++) sum -= l[k * N + i] * x[k];
    x[i] = sum / l[i * N + i];
  }
  return x;
}

export function fitPhase(
  chunks: readonly Int16Array[],
  phase: number,
  start: readonly number[],
  options: FitOptions,
): FitResult {
  let available = 0;
  for (const chunk of chunks) {
    for (let at = 0; at < chunk.length; at += ROW) if (chunk[at + ROW_PHASE] === phase) available++;
  }
  const unchanged = { weights: [...start], rows: available, lossBefore: NaN, lossAfter: NaN };
  if (available < MIN_ROWS) return unchanged;

  // Copy the rows of this phase (thinned out if there are very many) into flat arrays.
  const stride = Math.ceil(available / MAX_ROWS);
  const rows = Math.ceil(available / stride);
  const x = new Int16Array(rows * N);
  const y = new Float32Array(rows);
  let seen = 0;
  let used = 0;
  for (const chunk of chunks) {
    for (let at = 0; at < chunk.length; at += ROW) {
      if (chunk[at + ROW_PHASE] !== phase || seen++ % stride !== 0) continue;
      for (let j = 0; j < N - 1; j++) x[used * N + j] = chunk[at + j];
      x[used * N + N - 1] = 1;
      y[used++] =
        options.resultWeight * (chunk[at + ROW_RESULT] / 2) +
        (1 - options.resultWeight) * (chunk[at + ROW_SCORE] / 10000);
    }
  }

  const prior = Float64Array.from(start, (w) => w / 100);
  const lambda = options.ridge * used;
  const gradient = new Float64Array(N);
  const hessian = new Float64Array(N * N);

  /** Loss at `v`; also fills the gradient and Hessian. */
  const measure = (v: Float64Array): number => {
    gradient.fill(0);
    hessian.fill(0);
    let loss = 0;
    for (let row = 0; row < used; row++) {
      const base = row * N;
      let z = 0;
      for (let j = 0; j < N; j++) z += v[j] * x[base + j];
      const p = 1 / (1 + Math.exp(-z));
      const target = y[row];
      loss -= target * Math.log(p + 1e-12) + (1 - target) * Math.log(1 - p + 1e-12);
      const error = p - target;
      const curve = p * (1 - p);
      for (let j = 0; j < N; j++) {
        const xj = x[base + j];
        if (xj === 0) continue;
        gradient[j] += error * xj;
        const scaled = curve * xj;
        for (let k = 0; k <= j; k++) hessian[j * N + k] += scaled * x[base + k];
      }
    }
    for (let j = 0; j < N; j++) {
      const away = v[j] - prior[j];
      loss += 0.5 * lambda * away * away;
      gradient[j] += lambda * away;
      hessian[j * N + j] += lambda;
      for (let k = 0; k < j; k++) hessian[k * N + j] = hessian[j * N + k];
    }
    return loss / used;
  };

  let v = prior.slice();
  let loss = measure(v);
  const lossBefore = loss;
  for (let iteration = 0; iteration < 15; iteration++) {
    const direction = solve(hessian, gradient);
    let step = 1;
    let next = v;
    let nextLoss = loss;
    // Take the full step if it helps, otherwise shorter ones.
    for (; step > 1e-3; step /= 2) {
      next = v.map((value, j) => value - step * direction[j]);
      nextLoss = measure(next);
      if (nextLoss <= loss) break;
    }
    if (nextLoss > loss) {
      measure(v);
      break;
    }
    const moved = Math.max(...direction.map((d) => Math.abs(d * step)));
    v = next;
    loss = nextLoss;
    if (moved < 1e-4) break;
  }

  return { weights: Array.from(v, (value) => Math.round(value * 100)), rows: used, lossBefore, lossAfter: loss };
}
