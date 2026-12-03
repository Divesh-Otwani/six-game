import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineBoard, DRAW, LOSS, MAX_MOVES, NONE, WIN } from '../src/engine/board.ts';
import { think } from '../src/engine/index.ts';
import { analyzeLift, applyMove, createGame, destinationTargets, placementTargets, phaseOf } from '../src/game.ts';
import type { GameState, Move, Player } from '../src/game.ts';
import { hexKey, neighborsOf, parseHexKey } from '../src/hex.ts';
import type { Hex } from '../src/hex.ts';
import { position } from './helpers.ts';
import type { Cell } from './helpers.ts';

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 8) / 0x1000000;
  };
}

/** Every legal move according to the rules in src/game.ts. */
function legalMoves(state: GameState): Move[] {
  if (phaseOf(state) === 'placement') {
    return placementTargets(state).map((to): Move => ({ type: 'place', to }));
  }
  const moves: Move[] = [];
  for (const [key, owner] of state.board) {
    if (owner !== state.turn) continue;
    const [q, r] = key.split(',').map(Number);
    const from = { q, r };
    const { largest } = analyzeLift(state, from);
    for (const group of largest) {
      const keep = largest.length > 1 ? group[0] : undefined;
      for (const to of destinationTargets(state, from, keep)) {
        moves.push(keep ? { type: 'move', from, to, keep } : { type: 'move', from, to });
      }
    }
  }
  return moves;
}

/** A name for a move that is the same whichever piece of the kept group names it. */
function moveName(state: GameState, move: Move): string {
  if (move.type === 'place') return `place ${hexKey(move.to)}`;
  let kept = '';
  if (move.keep) {
    const keepKey = hexKey(move.keep);
    const group = analyzeLift(state, move.from).largest.find((g) => g.some((c) => hexKey(c) === keepKey));
    assert.ok(group, 'keep names one of the largest groups');
    kept = ` keeping ${group.map(hexKey).sort()[0]}`;
  }
  return `move ${hexKey(move.from)} to ${hexKey(move.to)}${kept}`;
}

const snapshot = (board: EngineBoard) => ({
  cells: board.cells.slice(),
  adj: board.adj.slice(),
  hist: board.hist.slice(),
  threatAt: board.threatAt.slice(),
  threatCells: board.threatCells.slice(),
  fourAt: board.fourAt.slice(),
  fourCells: board.fourCells.slice(),
  forkCells: board.forkCells.slice(),
  count: board.count.slice(),
  reserve: board.reserve.slice(),
  hash: [board.hashLo, board.hashHi, board.stm],
});

const pieces = (board: EngineBoard): string[] => {
  const out: string[] = [];
  for (let player = 0; player < 2; player++) {
    for (let i = 0; i < board.count[player]; i++) {
      out.push(`${hexKey(board.hexOf(board.list[player * 32 + i]))}=${player === 0 ? 'red' : 'black'}`);
    }
  }
  return out.sort();
};

function expectedOutcome(before: GameState, after: GameState): number {
  if (!after.result) return NONE;
  if (after.result.kind === 'draw') return DRAW;
  return after.result.winner === before.turn ? WIN : LOSS;
}

/** The pieces of `board` in separate connected groups. */
function groupsOf(board: Map<string, Player>): string[][] {
  const groups: string[][] = [];
  const done = new Set<string>();
  for (const start of board.keys()) {
    if (done.has(start)) continue;
    const group = [start];
    done.add(start);
    for (let i = 0; i < group.length; i++) {
      for (const next of neighborsOf(parseHexKey(group[i])).map(hexKey)) {
        if (board.has(next) && !done.has(next)) {
          done.add(next);
          group.push(next);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** What `EngineBoard.structure` should report, found by picking up each piece in turn. */
function expectedStructure(state: GameState): number[] {
  const cuts = { red: 0, black: 0 };
  const gains = { red: 0, black: 0 };
  for (const [key, owner] of state.board) {
    const rest = new Map(state.board);
    rest.delete(key);
    const groups = groupsOf(rest);
    if (groups.length < 2) continue;
    cuts[owner]++;
    const largest = Math.max(...groups.map((group) => group.length));
    for (const kept of groups.filter((group) => group.length === largest)) {
      const lost = [...rest.keys()].filter((cell) => !kept.includes(cell));
      const lostOwn = lost.filter((cell) => rest.get(cell) === owner).length;
      gains[owner] = Math.max(gains[owner], lost.length - 2 * lostOwn);
    }
  }
  const me = state.turn;
  const them = me === 'red' ? 'black' : 'red';
  return [cuts[me], cuts[them], gains[me], gains[them]];
}

/** The six cells of every kind of winning shape, as offsets from an anchor cell. */
const SHAPES: readonly (readonly Cell[])[] = [
  [0, 1, 2, 3, 4, 5].map((k): Cell => [k, 0]),
  [0, 1, 2, 3, 4, 5].map((k): Cell => [0, k]),
  [0, 1, 2, 3, 4, 5].map((k): Cell => [k, -k]),
  [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [0, 2]],
  [[0, 0], [-1, 0], [-2, 0], [0, -1], [-1, -1], [0, -2]],
  [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]],
];

/**
 * For red and black: how many empty cells lie in at least one, and in at least two, shapes
 * holding four of the player's pieces and none of the opponent's. Worked out from scratch.
 */
function shapesOfFour(state: GameState): { fourCells: number[]; forkCells: number[] } {
  const hexes = [...state.board.keys()].map(parseHexKey);
  const qs = hexes.map((h) => h.q);
  const rs = hexes.map((h) => h.r);
  const fourCells = [0, 0];
  const forkCells = [0, 0];
  (['red', 'black'] as const).forEach((player, index) => {
    const uses = new Map<string, number>();
    for (let q = Math.min(...qs) - 6; q <= Math.max(...qs) + 6; q++) {
      for (let r = Math.min(...rs) - 6; r <= Math.max(...rs) + 6; r++) {
        for (const shape of SHAPES) {
          const owners = shape.map(([dq, dr]) => state.board.get(`${q + dq},${r + dr}`));
          if (owners.filter((owner) => owner === player).length !== 4) continue;
          if (owners.some((owner) => owner !== undefined && owner !== player)) continue;
          shape.forEach(([dq, dr], i) => {
            const key = `${q + dq},${r + dr}`;
            if (owners[i] === undefined) uses.set(key, (uses.get(key) ?? 0) + 1);
          });
        }
      }
    }
    fourCells[index] = uses.size;
    forkCells[index] = [...uses.values()].filter((count) => count >= 2).length;
  });
  return { fourCells, forkCells };
}

/** Single pieces touching only one piece, the other player's: the player to move's, then the other's. */
function hangingPieces(state: GameState): number[] {
  const counts = [0, 0];
  for (const [key, owner] of state.board) {
    const touching = neighborsOf(parseHexKey(key)).map((n) => state.board.get(hexKey(n))).filter(Boolean);
    if (touching.length === 1 && touching[0] !== owner) counts[owner === state.turn ? 0 : 1]++;
  }
  return counts;
}

/** Plays a game with random moves, checking the engine's board against the rules at every turn. */
function checkRandomGame(
  start: GameState,
  seed: number,
  maxMoves: number,
): { moves: number; removed: number; forks: number; hung: number } {
  const rand = random(seed);
  const moveBuf = new Float64Array(MAX_MOVES);
  const gainBuf = new Int8Array(MAX_MOVES);
  let state = start;
  let removed = 0;
  let forks = 0;
  let hung = 0;
  let played = 0;
  for (; played < maxMoves && !state.result; played++) {
    const legal = legalMoves(state);
    const names = new Map(legal.map((move) => [moveName(state, move), move]));

    const board = EngineBoard.fromState(state);
    const before = snapshot(board);
    const n = board.genMoves(moveBuf, gainBuf);
    const engineNames = new Map<string, number>();
    for (let i = 0; i < n; i++) engineNames.set(moveName(state, board.toMove(moveBuf[i])), i);
    assert.deepEqual([...engineNames.keys()].sort(), [...names.keys()].sort(), `legal moves at move ${state.moves.length}`);
    assert.equal(engineNames.size, n, 'the engine lists no move twice');
    const canWin = [...moveBuf.subarray(0, n)].some((move) => {
      board.make(move);
      const won = board.outcome() === WIN;
      board.unmake();
      return won;
    });
    assert.equal(board.winningMove() >= 0, canWin, `a winning move is found when there is one, at move ${state.moves.length}`);
    const structure = [0, 0, 0, 0];
    board.structure(structure);
    assert.deepEqual(structure, expectedStructure(state), `how the board hangs together, at move ${state.moves.length}`);

    // While placing, steer away from wins so that games reach the moving phase.
    let choices = [...names.keys()];
    if (phaseOf(state) === 'placement') {
      const quiet = choices.filter((name) => !applyMove(state, names.get(name)!).result);
      if (quiet.length > 0) choices = quiet;
    }
    const name = choices[Math.floor(rand() * choices.length)];
    const next = applyMove(state, names.get(name)!);

    const index = engineNames.get(name)!;
    board.make(moveBuf[index]);
    assert.deepEqual(pieces(board), [...next.board].map(([key, owner]) => `${key}=${owner}`).sort(), `board after ${name}`);
    assert.equal(board.outcome(), expectedOutcome(state, next), `outcome after ${name}`);
    const lost = state.board.size + (state.moves.length < 42 && phaseOf(state) === 'placement' ? 1 : 0) - next.board.size;
    assert.equal(gainBuf[index], gainFor(state, next), `pieces removed by ${name}`);
    removed += lost;
    // The running totals must match a board built from scratch, before and after undoing.
    assert.deepEqual(snapshot(board).hist, snapshot(EngineBoard.fromState(next)).hist, 'shape counts after the move');
    assert.deepEqual(snapshot(board).threatCells, snapshot(EngineBoard.fromState(next)).threatCells, 'threats after the move');
    // And the counts kept for the scoring formula must match ones worked out the slow way.
    const slow = shapesOfFour(next);
    assert.deepEqual([...board.fourCells], slow.fourCells, `cells that make five, after ${name}`);
    assert.deepEqual([...board.forkCells], slow.forkCells, `cells that make five twice, after ${name}`);
    const hanging = [0, 0];
    board.hanging(hanging);
    assert.deepEqual(hanging, hangingPieces(next), `hanging pieces after ${name}`);
    forks += slow.forkCells[0] + slow.forkCells[1];
    hung += hanging[0] + hanging[1];
    board.unmake();
    assert.deepEqual(snapshot(board), before, `undo of ${name}`);
    state = next;
  }
  return { moves: played, removed, forks, hung };
}

/** Opponent pieces removed minus own pieces removed by the move from `before` to `after`. */
function gainFor(before: GameState, after: GameState): number {
  const count = (state: GameState, player: Player) => [...state.board.values()].filter((p) => p === player).length;
  const me = before.turn;
  const other = me === 'red' ? 'black' : 'red';
  const placed = phaseOf(before) === 'placement' ? 1 : 0;
  return count(before, other) - count(after, other) - (count(before, me) + placed - count(after, me));
}

test('the engine board agrees with the rules on random games', () => {
  let movingPhaseMoves = 0;
  let removed = 0;
  let forks = 0;
  let hung = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const stats = checkRandomGame(createGame(seed % 2 ? 'red' : 'black'), seed, 42 + 30);
    movingPhaseMoves += Math.max(0, stats.moves - 42);
    removed += stats.removed;
    forks += stats.forks;
    hung += stats.hung;
  }
  // A long thin board splits often, including into equal halves.
  let line = createGame('red');
  for (let q = 0; q < 42; q++) line = applyMove(line, { type: 'place', to: { q, r: 0 } });
  for (let seed = 11; seed <= 14; seed++) removed += checkRandomGame(line, seed, 25).removed;

  assert.ok(movingPhaseMoves > 100, `moving phase was exercised (${movingPhaseMoves} moves)`);
  assert.ok(removed > 20, `captures were exercised (${removed} pieces)`);
  assert.ok(forks > 20, `cells that make five twice were exercised (${forks})`);
  assert.ok(hung > 20, `hanging pieces were exercised (${hung})`);
});

const at = (q: number, r: number): Hex => ({ q, r });
const ROW: Cell[] = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]];

test('the engine completes a shape when it can, and reports a win for that colour', () => {
  const blackPieces: Cell[] = [[-1, 0], [0, 1], [1, 1], [2, 1], [3, 2]];
  const red = think(position(ROW, blackPieces, 'red'), { maxDepth: 2 });
  assert.deepEqual(red.best, { type: 'place', to: at(5, 0) });
  assert.equal(red.mate, 1);
  assert.ok(red.score > 0);

  // The same position with the colours swapped is just as good for black.
  const black = think(position(blackPieces, ROW, 'black'), { maxDepth: 2 });
  assert.deepEqual(black.best, { type: 'place', to: at(5, 0) });
  assert.equal(black.mate, -1);
  assert.equal(black.score, -red.score);
});

test('the engine blocks a single threat and knows two threats are lost', () => {
  const blocked = think(position(ROW, [[-1, 0], [0, 1], [1, 1], [2, 1], [3, 2]], 'black'), { maxDepth: 2 });
  assert.deepEqual(blocked.best, { type: 'place', to: at(5, 0) });
  assert.equal(blocked.mate, null);

  // Both ends of red's row are open: black can only stop one of them.
  const lost = think(position(ROW, [[0, 1], [1, 1], [2, 1], [3, 2], [5, 2]], 'black'), { maxDepth: 2 });
  assert.equal(lost.mate, 1);
  assert.ok(lost.score > 0);
});

test('the engine finds a move that makes two threats at once', () => {
  // Two red rows of four cross at the empty cell (2,0). Placing there threatens to
  // complete either row, and black can only block one.
  const red: Cell[] = [[0, 0], [1, 0], [3, 0], [4, 0], [2, -2], [2, -1], [2, 1], [2, 2]];
  const black: Cell[] = [[6, 2], [7, 2], [6, 4], [7, 4], [9, 1], [10, 1], [9, 5], [10, 5]];
  const info = think(position(red, black, 'red'), { maxDepth: 4 });
  assert.deepEqual(info.best, { type: 'place', to: at(2, 0) });
  assert.equal(info.mate, 2, 'red wins on the move after');
});

test('the engine ranks several next moves, best first for the player to move', () => {
  const red: Cell[] = [[0, 0], [1, 0], [3, 0], [4, 0], [2, -2], [2, -1], [2, 1], [2, 2]];
  const black: Cell[] = [[6, 2], [7, 2], [6, 4], [7, 4], [9, 1], [10, 1], [9, 5], [10, 5]];
  const forRed = think(position(red, black, 'red'), { maxDepth: 4, lines: 4 });
  assert.equal(forRed.lines.length, 4);
  assert.deepEqual(forRed.lines[0].move, { type: 'place', to: at(2, 0) });
  assert.equal(forRed.lines[0].mate, 2);
  assert.equal(forRed.lines[0].score, forRed.score);
  assert.equal(new Set(forRed.lines.map((line) => hexKey(line.move.to))).size, 4, 'four different moves');
  for (let i = 1; i < 4; i++) assert.ok(forRed.lines[i].score <= forRed.lines[i - 1].score);
  assert.equal(forRed.lines[1].mate, null, 'only the fork wins by force');

  // With the colours swapped black is to move: its best move is the one worst for red.
  const forBlack = think(position(black, red, 'black'), { maxDepth: 4, lines: 4 });
  assert.equal(forBlack.lines[0].mate, -2);
  for (let i = 1; i < 4; i++) assert.ok(forBlack.lines[i].score >= forBlack.lines[i - 1].score);
  // Exactly mirrored scores need the classic search: the modern one's reductions depend on
  // the order of equally promising moves, which differs between the two boards.
  const mirrored = (board: GameState) => think(board, { maxDepth: 4, lines: 4, search: 'classic' });
  assert.deepEqual(
    mirrored(position(black, red, 'black')).lines.map((line) => line.score),
    mirrored(position(red, black, 'red')).lines.map((line) => -line.score),
  );

  assert.equal(think(position(red, black, 'red'), { maxDepth: 2 }).lines.length, 1);
});

test('a fresh search gives a position the same result whatever was searched before', () => {
  const quiet = position([[0, 0], [1, 0], [3, 1], [2, -1]], [[0, 1], [1, 1], [2, 0], [3, 0]], 'red');
  const other = position([[0, 0], [2, 0], [2, 1]], [[1, 0], [1, 1], [0, 2]], 'black');
  const limits = { maxDepth: 7, lines: 4, forcing: true, fresh: true };
  const first = think(quiet, limits);
  assert.equal(first.depth, 7);
  assert.equal(first.lines.length, 4);
  think(other, limits);
  think(quiet, { maxDepth: 9 });
  assert.deepEqual(think(quiet, limits), first);
});

test('in the moving phase the engine plays legal moves and takes a win', () => {
  const state = position(
    [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [0, -1]],
    [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [0, 2]],
    'red',
    0,
  );
  const info = think(state, { maxDepth: 2 });
  assert.ok(info.best);
  assert.equal(applyMove(state, info.best).result?.kind, 'win');
  assert.equal(info.mate, 1);

  // Black has the same chance, by a different move.
  const blackToMove = { ...state, turn: 'black' as Player };
  const reply = think(blackToMove, { maxDepth: 2 });
  assert.ok(reply.best);
  const names = legalMoves(blackToMove).map((move) => moveName(blackToMove, move));
  assert.ok(names.includes(moveName(blackToMove, reply.best)), 'the move is legal');
  assert.equal(reply.mate, -1);
});
