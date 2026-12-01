import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { EngineBoard, LOSS, MAX_MOVES, NONE, WIN } from '../src/engine/board.ts';
import { ForcingSearch } from '../src/engine/forcing.ts';
import { think } from '../src/engine/index.ts';
import type { Move } from '../src/game.ts';
import { hexKey } from '../src/hex.ts';
import { position } from './helpers.ts';
import type { Cell } from './helpers.ts';

function legal(board: EngineBoard): number[] {
  const moves = new Float64Array(MAX_MOVES);
  return [...moves.subarray(0, board.genMoves(moves, new Int8Array(MAX_MOVES)))];
}

/**
 * Whether the side to move can force a win within `moves` of its own moves (starting
 * with `first`, if given), trying every move and every reply.
 */
function forcesWin(board: EngineBoard, moves: number, first?: number): boolean {
  for (const move of first === undefined ? legal(board) : [first]) {
    board.make(move);
    const outcome = board.outcome();
    const wins =
      outcome === WIN ||
      (outcome === NONE &&
        moves > 1 &&
        legal(board).every((reply) => {
          board.make(reply);
          const after = board.outcome();
          const lost =
            after === LOSS ||
            (after === NONE && (moves === 2 ? board.winningMove() >= 0 : forcesWin(board, moves - 1)));
          board.unmake();
          return lost;
        }));
    board.unmake();
    if (wins) return true;
  }
  return false;
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 8) / 0x1000000;
  };
}

const placeAt = (q: number, r: number): Move => ({ type: 'place', to: { q, r } });

// Red has a row of four, blocked on the left, and three in a column next to it. Placing
// at (4,0) makes five in the row, so black must block at (5,0); it also makes the column
// four with both ends open, so red's next piece there makes five two ways at once.
const RED_CHAIN: Cell[] = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 1], [4, 2], [4, 3]];
const BLACK_CHAIN: Cell[] = [[-1, 0], [3, 1], [5, 2], [1, 1], [2, -1], [3, 3]];

test('a chain of forcing moves wins while placing', () => {
  const state = position(RED_CHAIN, BLACK_CHAIN, 'red');
  const board = EngineBoard.fromState(state);
  const win = new ForcingSearch().find(board, 0, Infinity);
  assert.ok(win);
  assert.equal(win.length, 3);
  assert.deepEqual(board.toMove(win.move), placeAt(4, 0));
  assert.ok(forcesWin(board, 3, win.move), 'the win holds against every reply');
  assert.ok(!forcesWin(board, 2), 'and there is no quicker one');

  // Looking one turn ahead, the usual search does not see it; with the forcing search it does.
  assert.equal(think(state, { maxDepth: 1 }).mate, null);
  const info = think(state, { maxDepth: 1, forcing: true });
  assert.deepEqual(info.best, placeAt(4, 0));
  assert.equal(info.mate, 3);
});

test('moves that let the opponent force a win are scored as lost', () => {
  const state = position(RED_CHAIN, BLACK_CHAIN, 'black');
  const info = think(state, { maxDepth: 1, forcing: true, lines: 40 });
  const defences = info.lines.filter((line) => line.mate === null).map((line) => hexKey(line.move.to));
  assert.deepEqual(defences.sort(), ['4,-1', '4,0', '4,4', '5,0']);
  assert.ok(defences.includes(hexKey(info.best!.to)));
  const lost = info.lines.filter((line) => line.mate !== null);
  assert.ok(lost.length > 10);
  for (const line of lost) assert.equal(line.mate, 3, 'red wins in three after any other move');
});

test('a quiet move that leaves two forced wins at once wins', () => {
  // Placing at (3,0) makes two fours with open ends, in the row and in the column; no
  // single black move can stop both, but it is not itself a forcing move.
  const red: Cell[] = [[0, 0], [1, 0], [2, 0], [3, 1], [3, 2], [3, 3]];
  const black: Cell[] = [[2, 1], [1, 1], [4, 2], [2, 3], [-1, 1]];
  const state = position(red, black, 'red');
  const board = EngineBoard.fromState(state);
  assert.equal(new ForcingSearch().find(board, 0, Infinity), null, 'no forcing move wins yet');

  const info = think(state, { maxDepth: 1, forcing: true });
  assert.deepEqual(info.best, placeAt(3, 0));
  assert.equal(info.mate, 3);
  assert.ok(forcesWin(board, 3, board.cellOf({ q: 3, r: 0 })), 'the win holds against every reply');
});

test('in the moving phase a forcing move with two completion cells wins', () => {
  // Moving a spare red piece to (4,0), for one, makes five in the row (completed at (5,0))
  // and five in the column (completed at (4,-1)). Black can neither block both nor split
  // them off.
  const red: Cell[] = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 1], [4, 2], [4, 3], [4, 4], [0, -1], [1, -1]];
  const black: Cell[] = [[-1, 0], [4, 5], [3, 1], [5, 1], [5, 2], [3, 2], [3, 3]];
  const state = position(red, black, 'red', 0);
  const board = EngineBoard.fromState(state);
  assert.equal(think(state, { maxDepth: 1 }).mate, null);

  const info = think(state, { maxDepth: 1, forcing: true, lines: 4 });
  assert.equal(info.mate, 2);
  assert.ok(info.lines.some((line) => line.move.type === 'move' && hexKey(line.move.to) === '4,0'));
  for (const line of info.lines) {
    assert.equal(line.mate, 2, 'red has several ways to win in two');
    const first = legal(board).find((move) => isDeepStrictEqual(board.toMove(move), line.move));
    assert.ok(first !== undefined && forcesWin(board, 2, first), 'each holds against every reply');
  }
});

test('every forced win found in random games holds against every reply', () => {
  let checked = 0;
  const lengths = new Set<string>();
  for (let seed = 1; seed <= 3; seed++) {
    const rand = random(seed);
    const board = EngineBoard.empty();
    for (let ply = 0; ply < 42 + 30; ply++) {
      const win = new ForcingSearch().find(board, board.stm, Infinity);
      // Longer wins take too long to check this way.
      if (win && win.length <= (board.placing ? 3 : 2)) {
        const where = `forced win in ${win.length} at move ${ply} of game ${seed}`;
        assert.ok(forcesWin(board, win.length, win.move), where);
        lengths.add(`${board.placing ? 'placing' : 'moving'} ${win.length}`);
        checked++;
      }
      // Random moves, but never one that ends the game, so that both phases are reached.
      const quiet = legal(board).filter((move) => {
        board.make(move);
        const outcome = board.outcome();
        board.unmake();
        return outcome === NONE;
      });
      if (quiet.length === 0) break;
      board.make(quiet[Math.floor(rand() * quiet.length)]);
    }
  }
  assert.ok(checked > 50, `${checked} forced wins checked`);
  for (const kind of ['placing 2', 'placing 3', 'moving 2']) {
    assert.ok(lengths.has(kind), `checked a ${kind}-move win`);
  }
});
