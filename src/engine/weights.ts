// The scoring function: a position's score is the sum of weight x feature.
// Features are counted from the point of view of the player about to move.

import { EngineBoard } from './board.ts';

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
  // How the board hangs together: see EngineBoard.structure.
  'my pieces that hold the board together',
  'their pieces that hold the board together',
  'most of their pieces I could cut off in one move',
  'most of my pieces they could cut off in one move',
  // Shapes one piece short of a threat, and how they overlap: see EngineBoard.fourAt.
  'cells where I would make five of two shapes at once (up to 3)',
  'cells where they would make five of two shapes at once (up to 3)',
  'cells where I would make five of a shape (up to 6)',
  'cells where they would make five of a shape (up to 6)',
  // Single pieces that the other player can remove: see EngineBoard.hanging.
  'my single pieces hanging on one of their pieces',
  'their single pieces hanging on one of my pieces',
  // The constant term, which train/fit.ts expects last.
  'having the move',
];
export const FEATURE_COUNT = FEATURE_NAMES.length;

/** Where the groups of later features start, and the constant term. */
const STRUCTURE = 34;
const FOURS = 38;
const HANGING = 42;
const CONSTANT = FEATURE_COUNT - 1;
/** The limits on the counts of cells that make five of two shapes, and of one. */
const FORK_LIMIT = 3;
const FOUR_LIMIT = 6;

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
  // Then the threat cells and piece counts; the later features (board structure, shapes
  // of four, hanging pieces) are left for training to weigh; and the constant.
  const structure = new Array<number>(CONSTANT - STRUCTURE).fill(0);
  return {
    format: 'six-engine-weights',
    version: 1,
    trainedAt: null,
    generations: 0,
    games: 0,
    positions: 0,
    features: FEATURE_NAMES,
    placement: [
      ...open([2, 8, 25, 80, 300], 1),
      ...open([2, 7, 22, 70, 300], -1),
      ...[300, -300, 0, 0],
      ...structure,
      10,
    ],
    movement: [
      ...open([1, 5, 15, 45, 120], 1),
      ...open([1, 5, 15, 45, 120], -1),
      ...[250, -120, 25, -25],
      ...structure,
      10,
    ],
  };
}

/**
 * The file's weights laid out for the current features. Weights are matched to features
 * by name, so a file saved before a feature was added still loads, with 0 for it.
 */
export function withCurrentFeatures(file: WeightsFile): WeightsFile {
  if (file.format !== 'six-engine-weights' || file.version !== 1) {
    throw new Error('Unrecognised engine weights file.');
  }
  const layOut = (list: number[]): number[] => {
    if (list.length !== file.features.length || !list.every(Number.isFinite)) {
      throw new Error('Engine weights must give one number for each feature.');
    }
    return FEATURE_NAMES.map((name) => {
      const at = file.features.indexOf(name);
      return at < 0 ? 0 : list[at];
    });
  };
  return {
    ...file,
    features: FEATURE_NAMES,
    placement: layOut(file.placement),
    movement: layOut(file.movement),
  };
}

export function toWeights(file: WeightsFile): Weights {
  const current = withCurrentFeatures(file);
  return {
    placement: Int32Array.from(current.placement, Math.round),
    movement: Int32Array.from(current.movement, Math.round),
  };
}

const structure = new Int32Array(4);
const hanging = new Int32Array(2);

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
  board.structure(structure);
  for (let k = 0; k < 4; k++) out[STRUCTURE + k] = structure[k];
  out[FOURS] = Math.min(board.forkCells[me], FORK_LIMIT);
  out[FOURS + 1] = Math.min(board.forkCells[1 - me], FORK_LIMIT);
  out[FOURS + 2] = Math.min(board.fourCells[me], FOUR_LIMIT);
  out[FOURS + 3] = Math.min(board.fourCells[1 - me], FOUR_LIMIT);
  board.hanging(hanging);
  out[HANGING] = hanging[0];
  out[HANGING + 1] = hanging[1];
  out[CONSTANT] = 1;
}

/** The score of the position for the player about to move, in hundredths. */
export function evaluate(board: EngineBoard, weights: Weights): number {
  const me = board.stm;
  const hist = board.hist;
  const moving = !board.placing;
  const w = moving ? weights.movement : weights.placement;
  let score = w[CONSTANT];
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
  // Working out the board's structure takes time, so it is skipped when it would not count.
  if (w[STRUCTURE] | w[STRUCTURE + 1] | w[STRUCTURE + 2] | w[STRUCTURE + 3]) {
    board.structure(structure);
    for (let k = 0; k < 4; k++) score += w[STRUCTURE + k] * structure[k];
  }
  score += w[FOURS] * Math.min(board.forkCells[me], FORK_LIMIT);
  score += w[FOURS + 1] * Math.min(board.forkCells[1 - me], FORK_LIMIT);
  score += w[FOURS + 2] * Math.min(board.fourCells[me], FOUR_LIMIT);
  score += w[FOURS + 3] * Math.min(board.fourCells[1 - me], FOUR_LIMIT);
  // Likewise, the hanging pieces are only counted when they have a weight.
  if (w[HANGING] | w[HANGING + 1]) {
    board.hanging(hanging);
    score += w[HANGING] * hanging[0] + w[HANGING + 1] * hanging[1];
  }
  return score;
}
