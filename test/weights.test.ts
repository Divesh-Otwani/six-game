import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineBoard, MAX_MOVES, NONE } from '../src/engine/board.ts';
import { classicWeights } from '../src/engine/trained.ts';
import {
  FEATURE_COUNT,
  FEATURE_NAMES,
  evaluate,
  extractFeatures,
  startingWeights,
  toWeights,
} from '../src/engine/weights.ts';
import type { WeightsFile } from '../src/engine/weights.ts';
import classicFile from '../trained/classic-weights.json' with { type: 'json' };

/** The features added after the classic weights were trained. */
const STRUCTURE_NAMES = FEATURE_NAMES.filter((name) => /hold the board|cut off|make five|hanging/.test(name));

/** Positions from a few random games, in both phases. */
function randomPositions(): EngineBoard[] {
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 8) / 0x1000000;
  const moves = new Float64Array(MAX_MOVES);
  const gains = new Int8Array(MAX_MOVES);
  const positions: EngineBoard[] = [];
  for (let game = 0; game < 3; game++) {
    const board = EngineBoard.empty();
    const played: number[] = [];
    for (let ply = 0; ply < 70; ply++) {
      const n = board.genMoves(moves, gains);
      const quiet = [...moves.subarray(0, n)].filter((move) => {
        board.make(move);
        const outcome = board.outcome();
        board.unmake();
        return outcome === NONE;
      });
      if (quiet.length === 0) break;
      const move = quiet[Math.floor(random() * quiet.length)];
      board.make(move);
      played.push(move);
      if (ply % 5 === 4) {
        const copy = EngineBoard.empty();
        for (const m of played) copy.make(m);
        positions.push(copy);
      }
    }
  }
  return positions;
}

test('weights are matched to features by name', () => {
  // A file from before the board-structure features, with a distinct number for each weight.
  const older = FEATURE_NAMES.filter((name) => !STRUCTURE_NAMES.includes(name));
  const file: WeightsFile = {
    ...startingWeights(),
    features: older,
    placement: older.map((_, i) => i + 1),
    movement: older.map((_, i) => -(i + 1)),
  };
  const weights = toWeights(file);
  assert.equal(weights.placement.length, FEATURE_COUNT);
  for (const [i, name] of FEATURE_NAMES.entries()) {
    const known = !STRUCTURE_NAMES.includes(name);
    assert.equal(weights.placement[i], known ? older.indexOf(name) + 1 : 0, name);
    assert.equal(weights.movement[i], known ? -(older.indexOf(name) + 1) : 0, name);
  }

  // The order of the features in the file does not matter.
  const reversed = toWeights({
    ...file,
    features: [...file.features].reverse(),
    placement: [...file.placement].reverse(),
    movement: [...file.movement].reverse(),
  });
  assert.deepEqual(reversed, weights);
  assert.throws(() => toWeights({ ...file, placement: [1, 2, 3] }), /one number for each feature/);
});

test('with the classic weights, Easy and Medium score positions as before', () => {
  const file = classicFile as WeightsFile;
  assert.ok(STRUCTURE_NAMES.every((name) => !file.features.includes(name)), 'the classic file predates them');
  const features = new Int16Array(FEATURE_COUNT);
  const positions = randomPositions();
  assert.ok(positions.some((board) => !board.placing), 'the moving phase is covered');
  for (const board of positions) {
    extractFeatures(board, features);
    // The formula the classic weights were trained with: their own features only.
    const list = board.placing ? file.placement : file.movement;
    const feature = (name: string) => features[FEATURE_NAMES.indexOf(name)];
    const before = file.features.reduce((sum, name, j) => sum + list[j] * feature(name), 0);
    assert.equal(evaluate(board, classicWeights), before);
  }
});
