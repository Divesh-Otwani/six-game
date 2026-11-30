// Rules engine for Six. Pure logic: no DOM access, so it can be unit tested in Node.

import { DIRECTIONS, addHex, hexKey, neighborsOf, parseHexKey } from './hex.ts';
import type { Hex } from './hex.ts';

export type Player = 'red' | 'black';
export type Phase = 'placement' | 'movement';
export type WinShape = 'line' | 'triangle' | 'circle';
export type Board = ReadonlyMap<string, Player>;

export const PIECES_PER_PLAYER = 21;
/** A player left with fewer pieces than this can no longer build a shape. */
export const MIN_PIECES = 6;

export type Move =
  | { readonly type: 'place'; readonly to: Hex }
  | {
      readonly type: 'move';
      readonly from: Hex;
      readonly to: Hex;
      /** Any piece of the group to keep; needed only when the largest groups tie. */
      readonly keep?: Hex;
    };

export type Result =
  | {
      readonly kind: 'win';
      readonly winner: Player;
      readonly reason: 'shape';
      readonly shape: WinShape;
      readonly cells: readonly Hex[];
    }
  | { readonly kind: 'win'; readonly winner: Player; readonly reason: 'pieces' }
  | { readonly kind: 'draw' };

export interface GameState {
  readonly firstPlayer: Player;
  readonly board: Board;
  /** Pieces each player still has to place. */
  readonly reserve: Readonly<Record<Player, number>>;
  readonly turn: Player;
  readonly moves: readonly Move[];
  readonly result: Result | null;
}

export interface LiftAnalysis {
  /** Connected groups left on the board once the piece is picked up. */
  readonly groups: readonly (readonly Hex[])[];
  /** The groups tied for largest; more than one means the player must choose. */
  readonly largest: readonly (readonly Hex[])[];
}

export class IllegalMoveError extends Error {
  override name = 'IllegalMoveError';
}

export const otherPlayer = (player: Player): Player => (player === 'red' ? 'black' : 'red');

export function createGame(firstPlayer: Player = 'red'): GameState {
  return {
    firstPlayer,
    board: new Map(),
    reserve: { red: PIECES_PER_PLAYER, black: PIECES_PER_PLAYER },
    turn: firstPlayer,
    moves: [],
    result: null,
  };
}

export function phaseOf(state: GameState): Phase {
  return state.reserve.red + state.reserve.black > 0 ? 'placement' : 'movement';
}

export function countPieces(board: Board, player: Player): number {
  let count = 0;
  for (const owner of board.values()) if (owner === player) count++;
  return count;
}

function emptyNeighbors(board: Board): Hex[] {
  const seen = new Set<string>();
  const cells: Hex[] = [];
  for (const key of board.keys()) {
    for (const cell of neighborsOf(parseHexKey(key))) {
      const cellKey = hexKey(cell);
      if (board.has(cellKey) || seen.has(cellKey)) continue;
      seen.add(cellKey);
      cells.push(cell);
    }
  }
  return cells;
}

function connectedGroups(board: Board): Hex[][] {
  const seen = new Set<string>();
  const groups: Hex[][] = [];
  for (const startKey of board.keys()) {
    if (seen.has(startKey)) continue;
    seen.add(startKey);
    const group: Hex[] = [];
    const queue = [parseHexKey(startKey)];
    for (let cell = queue.pop(); cell; cell = queue.pop()) {
      group.push(cell);
      for (const next of neighborsOf(cell)) {
        const nextKey = hexKey(next);
        if (!board.has(nextKey) || seen.has(nextKey)) continue;
        seen.add(nextKey);
        queue.push(next);
      }
    }
    groups.push(group);
  }
  return groups;
}

const containsHex = (cells: readonly Hex[], cell: Hex): boolean =>
  cells.some((c) => c.q === cell.q && c.r === cell.r);

/** Cells where the player to move may place a new piece. */
export function placementTargets(state: GameState): Hex[] {
  if (state.result || phaseOf(state) !== 'placement') return [];
  if (state.board.size === 0) return [{ q: 0, r: 0 }];
  const cells = emptyNeighbors(state.board);
  // The first player's second piece may not touch their own first piece.
  if (state.moves.length !== 2) return cells;
  return cells.filter((cell) =>
    neighborsOf(cell).every((n) => state.board.get(hexKey(n)) !== state.turn),
  );
}

/** What happens to the rest of the board when the player to move picks up `from`. */
export function analyzeLift(state: GameState, from: Hex): LiftAnalysis {
  if (state.result) throw new IllegalMoveError('The game is over.');
  if (phaseOf(state) !== 'movement') {
    throw new IllegalMoveError('Pieces can only be moved once every piece has been placed.');
  }
  if (state.board.get(hexKey(from)) !== state.turn) {
    throw new IllegalMoveError('You can only pick up one of your own pieces.');
  }
  const rest = new Map(state.board);
  rest.delete(hexKey(from));
  const groups = connectedGroups(rest);
  const max = Math.max(...groups.map((group) => group.length));
  return { groups, largest: groups.filter((group) => group.length === max) };
}

function resolveLift(state: GameState, from: Hex, keep: Hex | undefined): Map<string, Player> {
  const { largest } = analyzeLift(state, from);
  let kept: readonly Hex[] | undefined;
  if (keep) {
    kept = largest.find((group) => containsHex(group, keep));
    if (!kept) throw new IllegalMoveError('The group to keep must be one of the largest groups.');
  } else if (largest.length === 1) {
    kept = largest[0];
  } else {
    throw new IllegalMoveError(
      'Picking up this piece leaves equally large groups; choose which one to keep.',
    );
  }
  const board = new Map<string, Player>();
  for (const cell of kept) {
    const key = hexKey(cell);
    board.set(key, state.board.get(key)!);
  }
  return board;
}

/** Cells where the piece picked up from `from` may be put down. */
export function destinationTargets(state: GameState, from: Hex, keep?: Hex): Hex[] {
  const fromKey = hexKey(from);
  return emptyNeighbors(resolveLift(state, from, keep)).filter((c) => hexKey(c) !== fromKey);
}

const LINE_AXES = DIRECTIONS.slice(0, 3);
const TRIANGLE: readonly Hex[] = [
  { q: 0, r: 0 },
  { q: 1, r: 0 },
  { q: 2, r: 0 },
  { q: 0, r: 1 },
  { q: 1, r: 1 },
  { q: 0, r: 2 },
];
const TRIANGLE_FLIPPED = TRIANGLE.map((c) => ({ q: -c.q, r: -c.r }));

/** Finds a winning shape for `player`; `cells` covers every winning shape found. */
export function findWin(board: Board, player: Player): { shape: WinShape; cells: Hex[] } | null {
  const owns = (cell: Hex) => board.get(hexKey(cell)) === player;
  const shapes: WinShape[] = [];
  const cells = new Map<string, Hex>();
  const check = (name: WinShape, candidate: Hex[]) => {
    if (!candidate.every(owns)) return;
    shapes.push(name);
    for (const cell of candidate) cells.set(hexKey(cell), cell);
  };

  for (const [key, owner] of board) {
    if (owner !== player) continue;
    const anchor = parseHexKey(key);
    for (const axis of LINE_AXES) {
      check(
        'line',
        Array.from({ length: 6 }, (_, i) => ({ q: anchor.q + axis.q * i, r: anchor.r + axis.r * i })),
      );
    }
    check('triangle', TRIANGLE.map((offset) => addHex(anchor, offset)));
    check('triangle', TRIANGLE_FLIPPED.map((offset) => addHex(anchor, offset)));
    // A circle is the six cells around a centre; the centre itself may hold anything.
    check('circle', neighborsOf(addHex(anchor, DIRECTIONS[0])));
  }
  return shapes.length > 0 ? { shape: shapes[0], cells: [...cells.values()] } : null;
}

function judge(board: Board, mover: Player, checkPieceCounts: boolean): Result | null {
  const win = findWin(board, mover);
  if (win) return { kind: 'win', winner: mover, reason: 'shape', ...win };
  if (!checkPieceCounts) return null;
  const opponent = otherPlayer(mover);
  const moverAlive = countPieces(board, mover) >= MIN_PIECES;
  const opponentAlive = countPieces(board, opponent) >= MIN_PIECES;
  if (!moverAlive && !opponentAlive) return { kind: 'draw' };
  if (!opponentAlive) return { kind: 'win', winner: mover, reason: 'pieces' };
  if (!moverAlive) return { kind: 'win', winner: opponent, reason: 'pieces' };
  return null;
}

/** Returns the state after `move`, or throws IllegalMoveError if the move is not legal. */
export function applyMove(state: GameState, move: Move): GameState {
  if (state.result) throw new IllegalMoveError('The game is over.');
  const mover = state.turn;
  let board: Map<string, Player>;
  let reserve = state.reserve;

  if (move.type === 'place') {
    if (phaseOf(state) !== 'placement') {
      throw new IllegalMoveError('Every piece has been placed; move a piece instead.');
    }
    if (!containsHex(placementTargets(state), move.to)) {
      throw new IllegalMoveError('A piece cannot be placed there.');
    }
    board = new Map(state.board);
    reserve = { ...reserve, [mover]: reserve[mover] - 1 };
  } else {
    if (!containsHex(destinationTargets(state, move.from, move.keep), move.to)) {
      throw new IllegalMoveError('The piece cannot be moved there.');
    }
    board = resolveLift(state, move.from, move.keep);
  }
  board.set(hexKey(move.to), mover);

  return {
    firstPlayer: state.firstPlayer,
    board,
    reserve,
    turn: otherPlayer(mover),
    moves: [...state.moves, move],
    result: judge(board, mover, move.type === 'move'),
  };
}

export function replay(firstPlayer: Player, moves: readonly Move[]): GameState {
  return moves.reduce(applyMove, createGame(firstPlayer));
}
