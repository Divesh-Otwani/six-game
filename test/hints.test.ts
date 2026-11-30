import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Move } from '../src/game.ts';
import { labelMoves } from '../src/hints.ts';

const place = (q: number, r: number): Move => ({ type: 'place', to: { q, r } });
const move = (from: [number, number], to: [number, number]): Move => ({
  type: 'move',
  from: { q: from[0], r: from[1] },
  to: { q: to[0], r: to[1] },
});
const cells = (moves: Move[]) => Object.fromEntries(labelMoves(moves).cells);

test('placements are labelled with their rank', () => {
  const moves = [place(2, 0), place(0, 1), place(-1, 3)];
  assert.deepEqual(labelMoves(moves).rows, ['1', '2', '3']);
  assert.deepEqual(cells(moves), { '2,0': '1', '0,1': '2', '-1,3': '3' });
});

test('a moved piece is labelled where it is picked up (a) and put down (b)', () => {
  const moves = [move([0, 0], [3, 0]), move([1, 1], [4, 1])];
  assert.deepEqual(labelMoves(moves).rows, ['1a-1b', '2a-2b']);
  assert.deepEqual(cells(moves), { '0,0': '1a', '3,0': '1b', '1,1': '2a', '4,1': '2b' });
});

test('a cell used by several moves gets one shared label', () => {
  // The same piece moved to two different spots, and a second piece moved to one of them.
  const moves = [move([0, 0], [3, 0]), move([0, 0], [4, 0]), move([1, 1], [3, 0]), move([2, 2], [5, 5])];
  assert.deepEqual(labelMoves(moves).rows, ['1[s1-s2]', 's1-2', '3-s2', '4a-4b']);
  assert.deepEqual(cells(moves), {
    '0,0': 's1',
    '3,0': 's2',
    '4,0': '2',
    '1,1': '3',
    '2,2': '4a',
    '5,5': '4b',
  });
});

test('a cell that one move leaves and another enters is shared too', () => {
  const moves = [move([0, 0], [3, 0]), move([3, 0], [0, 0])];
  assert.deepEqual(labelMoves(moves).rows, ['1[s1-s2]', '2[s2-s1]']);
});
