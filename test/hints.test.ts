import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMove, createGame, phaseOf } from '../src/game.ts';
import type { GameState, Move } from '../src/game.ts';
import { cellLabels, moveLabel } from '../src/hints.ts';

const place = (q: number, r: number): Move => ({ type: 'place', to: { q, r } });
const play = (moves: Move[]): GameState => moves.reduce(applyMove, createGame('red'));
const labels = (state: GameState) => Object.fromEntries(cellLabels(state));

test('the empty board has one open cell', () => {
  assert.deepEqual(labels(createGame('red')), { '0,0': 'E1' });
});

test('pieces are numbered per player in the order placed; open cells row by row', () => {
  const state = play([place(0, 0), place(1, 0), place(2, 0)]);
  const found = labels(state);
  assert.equal(found['0,0'], 'R1');
  assert.equal(found['1,0'], 'B1');
  assert.equal(found['2,0'], 'R2');
  // Rows from the top (r = -1, 0, 1), and left to right within a row.
  const open = Object.entries(found).filter(([, label]) => label.startsWith('E'));
  assert.deepEqual(
    open.sort((a, b) => Number(a[1].slice(1)) - Number(b[1].slice(1))).map(([key]) => key),
    ['0,-1', '1,-1', '2,-1', '3,-1', '-1,0', '3,0', '-1,1', '0,1', '1,1', '2,1'],
  );
  assert.equal(moveLabel(place(-1, 0), cellLabels(state)), 'E5');
});

test("only legal spots are labelled for the first player's second piece", () => {
  const found = labels(play([place(0, 0), place(1, 0)]));
  const open = Object.entries(found).filter(([, label]) => label.startsWith('E')).map(([key]) => key);
  assert.deepEqual(open.sort(), ['1,1', '2,-1', '2,0']);
});

test('a moved piece keeps its number, and removed pieces drop out', () => {
  // A zigzag of 42 pieces with no winning shape, then red moves an end piece.
  const moves: Move[] = [];
  for (let i = 0; i < 42; i++) moves.push(place(i - Math.floor(i / 2), Math.floor(i / 2) - 2 * Math.floor(i / 4)));
  let state = play(moves);
  assert.equal(state.result, null);
  assert.equal(phaseOf(state), 'movement');
  const before = cellLabels(state);
  const from = moves[0].to;
  const to = moves[41].to;
  const target = { q: to.q + 1, r: to.r };
  assert.equal(before.get(`${from.q},${from.r}`), 'R1');
  assert.equal(moveLabel({ type: 'move', from, to: target }, before), `R1-${before.get(`${target.q},${target.r}`)}`);
  state = applyMove(state, { type: 'move', from, to: target });
  const after = cellLabels(state);
  assert.equal(after.get(`${target.q},${target.r}`), 'R1');
  assert.notEqual(after.get(`${from.q},${from.r}`)?.[0], 'R');
  assert.equal(after.get(`${to.q},${to.r}`), 'B21');
  assert.equal(new Set(after.values()).size, after.size);
});
