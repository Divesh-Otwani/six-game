import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  IllegalMoveError,
  analyzeLift,
  applyMove,
  createGame,
  destinationTargets,
  findWin,
  phaseOf,
  placementTargets,
} from '../src/game.ts';
import type { GameState, Move, Player } from '../src/game.ts';
import { hexKey, neighborsOf } from '../src/hex.ts';
import type { Hex } from '../src/hex.ts';
import { firstLegalMove, playOutPlacement } from './helpers.ts';

type Cell = [q: number, r: number];

const hex = (q: number, r: number): Hex => ({ q, r });
const place = (q: number, r: number): Move => ({ type: 'place', to: hex(q, r) });
const keysOf = (cells: readonly Hex[]): string[] => cells.map(hexKey).sort();

function boardOf(red: Cell[], black: Cell[] = []): Map<string, Player> {
  const board = new Map<string, Player>();
  for (const [q, r] of red) board.set(`${q},${r}`, 'red');
  for (const [q, r] of black) board.set(`${q},${r}`, 'black');
  return board;
}

/** A position in the movement phase with red to move. */
function movementState(red: Cell[], black: Cell[]): GameState {
  return {
    firstPlayer: 'red',
    board: boardOf(red, black),
    reserve: { red: 0, black: 0 },
    turn: 'red',
    moves: [],
    result: null,
  };
}

test('the opening follows the placement rules', () => {
  let game = createGame('red');
  assert.deepEqual(placementTargets(game), [hex(0, 0)]);

  game = applyMove(game, place(0, 0));
  assert.deepEqual(keysOf(placementTargets(game)), keysOf(neighborsOf(hex(0, 0))));
  assert.throws(() => applyMove(game, place(2, 0)), IllegalMoveError, 'must touch a piece');
  assert.throws(() => applyMove(game, place(0, 0)), IllegalMoveError, 'cell is occupied');

  game = applyMove(game, place(1, 0));
  // Red's second piece must touch black's piece without touching red's first piece.
  assert.deepEqual(keysOf(placementTargets(game)), ['1,1', '2,-1', '2,0']);
  assert.throws(() => applyMove(game, place(0, 1)), IllegalMoveError);

  game = applyMove(game, place(2, 0));
  // The restriction applies to that one move only: black may touch their own piece.
  assert.ok(keysOf(placementTargets(game)).includes('1,1'));
  assert.equal(game.turn, 'black');
  assert.deepEqual(game.reserve, { red: 19, black: 20 });
});

test('a line of six wins along every axis, five do not', () => {
  for (const [dq, dr] of [[1, 0], [0, 1], [1, -1]]) {
    const line = Array.from({ length: 6 }, (_, i): Cell => [i * dq, i * dr]);
    const win = findWin(boardOf(line), 'red');
    assert.equal(win?.shape, 'line');
    assert.deepEqual(keysOf(win!.cells), keysOf(line.map(([q, r]) => hex(q, r))));
    assert.equal(findWin(boardOf(line.slice(1)), 'red'), null);
    assert.equal(findWin(boardOf(line.slice(1), [line[0]]), 'red'), null);
  }
});

test('a triangle wins in both orientations', () => {
  const triangle: Cell[] = [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [0, 2]];
  const flipped = triangle.map(([q, r]): Cell => [-q, -r]);
  assert.equal(findWin(boardOf(triangle), 'red')?.shape, 'triangle');
  assert.equal(findWin(boardOf(flipped), 'red')?.shape, 'triangle');
  assert.equal(findWin(boardOf([], triangle), 'red'), null);
  assert.equal(findWin(boardOf(triangle.slice(0, 5)), 'red'), null);
});

test('a circle wins whatever is in its centre', () => {
  const ring = neighborsOf(hex(3, -2)).map(({ q, r }): Cell => [q, r]);
  assert.equal(findWin(boardOf(ring), 'red')?.shape, 'circle');
  assert.equal(findWin(boardOf(ring, [[3, -2]]), 'red')?.shape, 'circle');
  assert.equal(findWin(boardOf([...ring, [3, -2]]), 'red')?.shape, 'circle');
  assert.equal(findWin(boardOf(ring.slice(1)), 'red'), null);
});

test('completing a shape while placing ends the game', () => {
  const moves: Cell[] = [
    [0, 0], [0, 1], [1, 1], [-1, 1], [1, 0], [-2, 1],
    [2, 0], [-3, 1], [3, 0], [-4, 1], [4, 0], [-1, 2],
  ];
  let game = createGame('red');
  for (const [q, r] of moves) game = applyMove(game, place(q, r));
  assert.equal(game.result, null);

  game = applyMove(game, place(5, 0));
  assert.ok(game.result?.kind === 'win' && game.result.reason === 'shape');
  assert.equal(game.result.winner, 'red');
  assert.equal(game.result.shape, 'line');
  assert.equal(game.result.cells.length, 6);
  assert.deepEqual(placementTargets(game), []);
  assert.throws(() => applyMove(game, place(6, 0)), IllegalMoveError);
});

test('the movement phase starts once all 42 pieces are placed', () => {
  const game = playOutPlacement();
  assert.equal(game.moves.length, 42);
  assert.equal(game.board.size, 42);
  assert.deepEqual(game.reserve, { red: 0, black: 0 });
  assert.equal(game.result, null);
  assert.equal(phaseOf(game), 'movement');
  assert.deepEqual(placementTargets(game), []);
  assert.throws(() => applyMove(game, place(50, 50)), IllegalMoveError);

  const next = applyMove(game, firstLegalMove(game));
  assert.equal(next.turn, 'black');
  assert.ok(next.board.size <= 42);
});

// Two rows of five with one extra piece each: red on row 0, black on row 1.
const TWO_ROWS = {
  red: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [0, -1]] as Cell[],
  black: [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [0, 2]] as Cell[],
};

test('a piece can be moved to another spot touching the board', () => {
  const game = movementState(TWO_ROWS.red, TWO_ROWS.black);
  const targets = keysOf(destinationTargets(game, hex(0, -1)));
  assert.ok(targets.includes('1,-1'));
  assert.ok(!targets.includes('0,-1'), 'the piece may not return to the spot it left');

  const next = applyMove(game, { type: 'move', from: hex(0, -1), to: hex(1, -1) });
  assert.equal(next.result, null);
  assert.equal(next.turn, 'black');
  assert.equal(next.board.size, 12);
  assert.equal(next.board.get('1,-1'), 'red');
  assert.ok(!next.board.has('0,-1'));

  const illegal: Move[] = [
    { type: 'move', from: hex(0, -1), to: hex(0, -1) },
    { type: 'move', from: hex(0, -1), to: hex(1, 0) },
    { type: 'move', from: hex(0, -1), to: hex(9, 9) },
    { type: 'move', from: hex(0, 2), to: hex(1, 2) },
    { type: 'move', from: hex(7, 7), to: hex(1, -1) },
  ];
  for (const move of illegal) assert.throws(() => applyMove(game, move), IllegalMoveError);
});

test('moving a piece into a shape wins', () => {
  const game = movementState(TWO_ROWS.red, TWO_ROWS.black);
  const next = applyMove(game, { type: 'move', from: hex(0, -1), to: hex(5, 0) });
  assert.ok(next.result?.kind === 'win' && next.result.reason === 'shape');
  assert.equal(next.result.winner, 'red');
  assert.equal(next.result.shape, 'line');
});

test('picking up a connecting piece removes the smaller group', () => {
  // A group of three, joined by the red piece on (3,0) to a block of sixteen.
  const red: Cell[] = [[1, 0], [3, 0]];
  const black: Cell[] = [[0, 0], [2, 0]];
  for (let q = 4; q <= 11; q++) {
    (q % 2 === 0 ? red : black).push([q, 0]);
    (q % 2 === 0 ? black : red).push([q, 1]);
  }
  const game = movementState(red, black);

  const lift = analyzeLift(game, hex(3, 0));
  assert.deepEqual(lift.groups.map((group) => group.length).sort(), [16, 3]);
  assert.equal(lift.largest.length, 1);

  const targets = keysOf(destinationTargets(game, hex(3, 0)));
  assert.ok(targets.includes('3,1'));
  assert.ok(!targets.includes('3,0'));
  assert.ok(!targets.includes('0,1'), 'spots next to the removed group are not available');
  assert.throws(
    () => applyMove(game, { type: 'move', from: hex(3, 0), to: hex(0, 1) }),
    IllegalMoveError,
  );

  const next = applyMove(game, { type: 'move', from: hex(3, 0), to: hex(3, 1) });
  assert.equal(next.board.size, 17);
  for (const key of ['0,0', '1,0', '2,0', '3,0']) assert.ok(!next.board.has(key));
  assert.equal(next.board.get('3,1'), 'red');
  assert.equal(next.result, null);
});

test('with equally large groups the mover chooses, and both sides can run out of pieces', () => {
  const game = movementState([[1, 0], [3, 0], [5, 0]], [[0, 0], [2, 0], [4, 0], [6, 0]]);
  assert.equal(analyzeLift(game, hex(3, 0)).largest.length, 2);
  assert.throws(() => destinationTargets(game, hex(3, 0)), IllegalMoveError);
  assert.throws(
    () => applyMove(game, { type: 'move', from: hex(3, 0), to: hex(7, 0) }),
    IllegalMoveError,
  );
  assert.throws(
    () => applyMove(game, { type: 'move', from: hex(3, 0), to: hex(7, 0), keep: hex(9, 9) }),
    IllegalMoveError,
  );
  assert.throws(
    () => applyMove(game, { type: 'move', from: hex(3, 0), to: hex(-1, 0), keep: hex(5, 0) }),
    IllegalMoveError,
    'the piece must be put down next to the group that was kept',
  );

  const next = applyMove(game, { type: 'move', from: hex(3, 0), to: hex(7, 0), keep: hex(5, 0) });
  assert.deepEqual([...next.board.keys()].sort(), ['4,0', '5,0', '6,0', '7,0']);
  assert.deepEqual(next.result, { kind: 'draw' });
});

test('a player left with fewer than six pieces loses', () => {
  // Black loses five pieces at once and is left with one.
  const blackLoses = movementState(
    [[3, 0], [4, 0], [5, 0], [7, 0], [8, 0], [4, 1]],
    [[-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0], [6, 0]],
  );
  assert.deepEqual(
    applyMove(blackLoses, { type: 'move', from: hex(3, 0), to: hex(9, 0) }).result,
    { kind: 'win', winner: 'red', reason: 'pieces' },
  );

  // Red throws away five of their own pieces.
  const redLoses = movementState(
    [[-1, 0], [0, 0], [1, 0], [2, 0], [2, -1], [3, 0]],
    [[4, 0], [5, 0], [6, 0], [7, 0], [4, 1], [5, 1]],
  );
  assert.deepEqual(
    applyMove(redLoses, { type: 'move', from: hex(3, 0), to: hex(8, 0) }).result,
    { kind: 'win', winner: 'black', reason: 'pieces' },
  );
});
