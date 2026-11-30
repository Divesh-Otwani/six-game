// The scoring function: a position's score is the sum of weight x feature.
// Features are counted from the point of view of the player about to move.

import { EngineBoard } from './board.ts';

export const FEATURE_COUNT = 35;

const SHAPES = ['line', 'triangle', 'circle'];

/** What each feature counts, in order. Stored in the weights file so it can be read by eye. */
export const FEATURE_NAMES: readonly string[] = [
  ...['my', 'their'].flatMap((side) =>
    SHAPES.flatMap((shape) =>
      [1, 2, 3, 4, 5].map((k) => `${side} open ${shape}s with ${k} of 6 pieces`),
    ),
  ),
  'cells where I would complete a shape (up to 3)',
  'cells where they would complete a shape (up to 3)',
  'my pieces on the board (moving phase)',
  'their pieces on the board (moving phase)',
  'having the move',
];

/** The trained data, as stored in trained/weights.json. Scores are in hundredths. */
export interface WeightsFile {
  format: 'six-engine-weights';
  version: 1;
  /** Null for the hand-written starting weights. */
  trainedAt: string | null;
  generations: number;
  games: number;
  positions: number;
  features: readonly string[];
  /** Weights while pieces are still being placed. */
  placement: number[];
  /** Weights once pieces are being moved. */
  movement: number[];
}

export interface Weights {
  readonly placement: Int32Array;
  readonly movement: Int32Array;
}

/** Hand-written weights: the starting point for training, playable on their own. */
export function startingWeights(): WeightsFile {
  const open = (values: number[], sign: number) =>
    SHAPES.flatMap(() => values.map((value) => sign * value));
  return {
    format: 'six-engine-weights',
    version: 1,
    trainedAt: null,
    generations: 0,
    games: 0,
    positions: 0,
    features: FEATURE_NAMES,
    placement: [...open([2, 8, 25, 80, 300], 1), ...open([2, 7, 22, 70, 300], -1), 300, -300, 0, 0, 10],
    movement: [...open([1, 5, 15, 45, 120], 1), ...open([1, 5, 15, 45, 120], -1), 250, -120, 25, -25, 10],
  };
}

export function toWeights(file: WeightsFile): Weights {
  if (file.format !== 'six-engine-weights' || file.version !== 1) {
    throw new Error('Unrecognised engine weights file.');
  }
  for (const list of [file.placement, file.movement]) {
    if (list.length !== FEATURE_COUNT || !list.every(Number.isFinite)) {
      throw new Error(`Engine weights must hold ${FEATURE_COUNT} numbers per phase.`);
    }
  }
  return {
    placement: Int32Array.from(file.placement, Math.round),
    movement: Int32Array.from(file.movement, Math.round),
  };
}

/** Fills `out` with the feature counts of the position, for the player about to move. */
export function extractFeatures(board: EngineBoard, out: Int16Array | number[]): void {
  const me = board.stm;
  const hist = board.hist;
  let i = 0;
  for (let side = 0; side < 2; side++) {
    const base = (side === 0 ? me : 1 - me) * 21;
    for (let shape = 0; shape < 21; shape += 7) {
      for (let k = 1; k <= 5; k++) out[i++] = hist[base + shape + k];
    }
  }
  out[30] = Math.min(board.threatCells[me], 3);
  out[31] = Math.min(board.threatCells[1 - me], 3);
  const moving = !board.placing;
  out[32] = moving ? board.count[me] : 0;
  out[33] = moving ? board.count[1 - me] : 0;
  out[34] = 1;
}

/** The score of the position for the player about to move, in hundredths. */
export function evaluate(board: EngineBoard, weights: Weights): number {
  const me = board.stm;
  const hist = board.hist;
  const moving = !board.placing;
  const w = moving ? weights.movement : weights.placement;
  let score = w[34];
  let i = 0;
  for (let side = 0; side < 2; side++) {
    const base = (side === 0 ? me : 1 - me) * 21;
    for (let shape = 0; shape < 21; shape += 7) {
      for (let k = 1; k <= 5; k++) score += w[i++] * hist[base + shape + k];
    }
  }
  score += w[30] * Math.min(board.threatCells[me], 3);
  score += w[31] * Math.min(board.threatCells[1 - me], 3);
  if (moving) score += w[32] * board.count[me] + w[33] * board.count[1 - me];
  return score;
}
