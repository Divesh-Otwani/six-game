// A fast, mutable board for the search. It mirrors the rules in ../game.ts but keeps
// running totals for every possible winning shape, so the search never rescans the board.
//
// Cells live on a fixed 64x64 grid (index = column + row * 64). A "window" is one way a
// winning shape can lie on the board: six cells forming a line, a triangle or a circle.

import type { GameState, Move } from '../game.ts';
import { parseHexKey } from '../hex.ts';
import type { Hex } from '../hex.ts';

export const SIZE = 64;
export const CELLS = SIZE * SIZE;
export const MAX_MOVES = 2048;
const WINDOWS = CELLS * 6;
/** Pieces stay this far from the grid edge so that no window ever wraps around it. */
const MARGIN = 6;
const LIST_SLOTS = 32;
const STACK = 1024;

export const NONE = 0;
export const WIN = 1;
export const LOSS = 2;
export const DRAW = 3;

/** Index offsets of the six neighbours, in order around the cell. */
export const NEIGHBORS: readonly number[] = [1, 1 - SIZE, -SIZE, -1, SIZE - 1, SIZE];

// The six window types, as cell offsets from the window's anchor cell.
const WINDOW_CELLS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5],
  [0, 1, 2, 3, 4, 5].map((k) => k * SIZE),
  [0, 1, 2, 3, 4, 5].map((k) => k * (1 - SIZE)),
  [0, 1, 2, SIZE, SIZE + 1, 2 * SIZE],
  [0, -1, -2, -SIZE, -SIZE - 1, -2 * SIZE],
  NEIGHBORS,
];
/** Shape of each window type: 0 line, 1 triangle, 2 circle. */
const WINDOW_SHAPE = [0, 0, 0, 1, 1, 2];

/** WINDOW_OFFSET[type * 6 + i] is the i-th cell of a window, relative to its anchor. */
const WINDOW_OFFSET = new Int32Array(36);
/** The 36 windows containing cell c have ids c * 6 + CONTAINING[j]. */
const CONTAINING = new Int32Array(36);
const CONTAINING_SHAPE = new Uint8Array(36);
for (let type = 0, j = 0; type < 6; type++) {
  for (let i = 0; i < 6; i++, j++) {
    const offset = WINDOW_CELLS[type][i];
    WINDOW_OFFSET[type * 6 + i] = offset;
    CONTAINING[j] = type - offset * 6;
    CONTAINING_SHAPE[j] = WINDOW_SHAPE[type];
  }
}

const SAFE = new Uint8Array(CELLS);
for (let row = MARGIN; row < SIZE - MARGIN; row++) {
  for (let column = MARGIN; column < SIZE - MARGIN; column++) SAFE[column + row * SIZE] = 1;
}

/** Number of separate runs of occupied cells in a ring of six neighbours (by bit mask). */
const RUNS = new Uint8Array(64);
for (let mask = 1; mask < 64; mask++) {
  let runs = 0;
  for (let i = 0; i < 6; i++) {
    if (mask & (1 << i) && !(mask & (1 << ((i + 5) % 6)))) runs++;
  }
  RUNS[mask] = mask === 63 ? 1 : runs;
}

function randomInts(length: number, seed: number): Int32Array {
  const out = new Int32Array(length);
  let state = seed;
  for (let i = 0; i < length; i++) {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = t ^ (t >>> 14);
  }
  return out;
}
const HASH_LO = randomInts(CELLS * 2, 0x51ced);
const HASH_HI = randomInts(CELLS * 2, 0xb0a4d);

// Rough worth of a cell, used only to decide which moves to look at first.
const OWN_GAIN = [1, 3, 12, 60, 600, 100000];
const BLOCK_GAIN = [0, 1, 8, 40, 300, 50000];

const isNeighborOffset = (d: number): boolean =>
  d === 1 || d === -1 || d === SIZE || d === -SIZE || d === SIZE - 1 || d === 1 - SIZE;

export class EngineBoard {
  /** 0 empty, 1 red, 2 black. Players are 0 (red) and 1 (black) everywhere else. */
  readonly cells = new Uint8Array(CELLS);
  /** Number of occupied neighbours of each cell. */
  readonly adj = new Uint8Array(CELLS);
  /** Pieces of each player in each window: cnt[player * WINDOWS + window]. */
  private readonly cnt = new Uint8Array(2 * WINDOWS);
  /**
   * hist[player * 21 + shape * 7 + k]: windows of that shape holding exactly k pieces of
   * the player and none of the opponent's. k = 6 is a finished, winning shape.
   */
  readonly hist = new Int32Array(42);
  /** threatAt[player * CELLS + cell]: five-piece windows of the player missing only that cell. */
  readonly threatAt = new Uint8Array(2 * CELLS);
  /** Number of distinct cells where each player would complete a shape. */
  readonly threatCells = new Int32Array(2);
  /** Cells of each player's pieces: list[player * 32 + i] for i < count[player]. */
  readonly list = new Int16Array(2 * LIST_SLOTS);
  readonly count = new Int32Array(2);
  private readonly slot = new Int16Array(CELLS);
  /** Pieces each player still has to place. */
  readonly reserve = new Int32Array(2);
  /** Side to move. */
  stm = 0;
  /** Moves played since the start of the game. */
  moveNumber = 0;
  hashLo = 0;
  hashHi = 0;

  private offsetQ = SIZE / 2;
  private offsetR = SIZE / 2;

  private readonly seen = new Int32Array(CELLS);
  private stamp = 0;
  readonly frontier = new Int16Array(512);
  private readonly groupCells = new Int16Array(64);
  private readonly groupStart = new Int32Array(4);
  private readonly groupEnd = new Int32Array(4);
  /** groupMix[g * 2 + player]: pieces of each player in group g. */
  private readonly groupMix = new Int32Array(8);
  private readonly groupOf = new Uint8Array(CELLS);

  private readonly history = new Float64Array(STACK);
  private readonly capturedFrom = new Int32Array(STACK);
  private readonly captured = new Int32Array(STACK);
  private sp = 0;
  private capturedTop = 0;

  /** An empty board at the start of a game, red to move. */
  static empty(): EngineBoard {
    const board = new EngineBoard();
    board.reserve[0] = board.reserve[1] = 21;
    return board;
  }

  static fromState(state: GameState): EngineBoard {
    const board = new EngineBoard();
    const pieces = [...state.board].map(([key, player]) => ({ hex: parseHexKey(key), player }));
    if (pieces.length > 0) {
      const qs = pieces.map((p) => p.hex.q);
      const rs = pieces.map((p) => p.hex.r);
      board.offsetQ = SIZE / 2 - Math.round((Math.min(...qs) + Math.max(...qs)) / 2);
      board.offsetR = SIZE / 2 - Math.round((Math.min(...rs) + Math.max(...rs)) / 2);
    }
    for (const { hex, player } of pieces) {
      const cell = board.cellOf(hex);
      if (!SAFE[cell]) throw new Error('The board is too spread out for the engine.');
      board.add(cell, player === 'red' ? 0 : 1);
    }
    board.reserve[0] = state.reserve.red;
    board.reserve[1] = state.reserve.black;
    board.stm = state.turn === 'red' ? 0 : 1;
    board.moveNumber = state.moves.length;
    return board;
  }

  reset(): void {
    this.cells.fill(0);
    this.adj.fill(0);
    this.cnt.fill(0);
    this.hist.fill(0);
    this.threatAt.fill(0);
    this.threatCells.fill(0);
    this.count.fill(0);
    this.reserve[0] = this.reserve[1] = 21;
    this.stm = 0;
    this.moveNumber = 0;
    this.hashLo = this.hashHi = 0;
    this.offsetQ = this.offsetR = SIZE / 2;
    this.sp = this.capturedTop = 0;
  }

  get placing(): boolean {
    return this.reserve[0] + this.reserve[1] > 0;
  }

  cellOf(hex: Hex): number {
    return hex.q + this.offsetQ + (hex.r + this.offsetR) * SIZE;
  }

  hexOf(cell: number): Hex {
    return { q: (cell % SIZE) - this.offsetQ, r: Math.floor(cell / SIZE) - this.offsetR };
  }

  /** Converts one of the engine's own moves into the form the rest of the game uses. */
  toMove(move: number): Move {
    if (move < CELLS) return { type: 'place', to: this.hexOf(move) };
    const from = this.hexOf(move % CELLS);
    const rest = Math.floor(move / CELLS);
    const to = this.hexOf(rest % CELLS);
    const keep = Math.floor(rest / CELLS);
    return keep > 0
      ? { type: 'move', from, to, keep: this.hexOf(keep - 1) }
      : { type: 'move', from, to };
  }

  private nextStamp(): number {
    if (this.stamp >= 0x3fffffff) {
      this.seen.fill(0);
      this.stamp = 0;
    }
    return ++this.stamp;
  }

  // -------------------------------------------------------------------------
  // Adding and removing single pieces, keeping every running total up to date.

  private emptyCellOf(window: number, except: number): number {
    const anchor = Math.floor(window / 6);
    const base = (window % 6) * 6;
    for (let i = 0; i < 6; i++) {
      const cell = anchor + WINDOW_OFFSET[base + i];
      if (this.cells[cell] === 0 && cell !== except) return cell;
    }
    throw new Error('window has no empty cell');
  }

  private addThreat(player: number, cell: number): void {
    if (this.threatAt[player * CELLS + cell]++ === 0) this.threatCells[player]++;
  }

  private removeThreat(player: number, cell: number): void {
    if (--this.threatAt[player * CELLS + cell] === 0) this.threatCells[player]--;
  }

  add(cell: number, player: number): void {
    const other = 1 - player;
    const cnt = this.cnt;
    const hist = this.hist;
    this.cells[cell] = player + 1;
    this.slot[cell] = this.count[player];
    this.list[player * LIST_SLOTS + this.count[player]++] = cell;
    for (let i = 0; i < 6; i++) this.adj[cell + NEIGHBORS[i]]++;
    this.hashLo ^= HASH_LO[cell * 2 + player];
    this.hashHi ^= HASH_HI[cell * 2 + player];

    const base = cell * 6;
    const ownBase = player * WINDOWS;
    const oppBase = other * WINDOWS;
    for (let j = 0; j < 36; j++) {
      const window = base + CONTAINING[j];
      const own = cnt[ownBase + window];
      const opp = cnt[oppBase + window];
      cnt[ownBase + window] = own + 1;
      const shape = CONTAINING_SHAPE[j] * 7;
      if (opp === 0) {
        const h = player * 21 + shape + own;
        if (own > 0) hist[h]--;
        hist[h + 1]++;
        if (own === 4) this.addThreat(player, this.emptyCellOf(window, -1));
        else if (own === 5) this.removeThreat(player, cell);
      } else if (own === 0) {
        // The window was still open for the opponent and is now blocked.
        hist[other * 21 + shape + opp]--;
        if (opp === 5) this.removeThreat(other, cell);
      }
    }
  }

  remove(cell: number, player: number): void {
    const other = 1 - player;
    const cnt = this.cnt;
    const hist = this.hist;
    this.cells[cell] = 0;
    const last = this.list[player * LIST_SLOTS + --this.count[player]];
    const slot = this.slot[cell];
    this.list[player * LIST_SLOTS + slot] = last;
    this.slot[last] = slot;
    for (let i = 0; i < 6; i++) this.adj[cell + NEIGHBORS[i]]--;
    this.hashLo ^= HASH_LO[cell * 2 + player];
    this.hashHi ^= HASH_HI[cell * 2 + player];

    const base = cell * 6;
    const ownBase = player * WINDOWS;
    const oppBase = other * WINDOWS;
    for (let j = 0; j < 36; j++) {
      const window = base + CONTAINING[j];
      const own = cnt[ownBase + window];
      const opp = cnt[oppBase + window];
      cnt[ownBase + window] = own - 1;
      const shape = CONTAINING_SHAPE[j] * 7;
      if (opp === 0) {
        const h = player * 21 + shape + own;
        hist[h]--;
        if (own > 1) hist[h - 1]++;
        if (own === 6) this.addThreat(player, cell);
        else if (own === 5) this.removeThreat(player, this.emptyCellOf(window, cell));
      } else if (own === 1) {
        // The opponent's window is open again.
        hist[other * 21 + shape + opp]++;
        if (opp === 5) this.addThreat(other, cell);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Moves. A placement is encoded as its cell; moving a piece as
  // from + to * CELLS + keep * CELLS^2, where keep is 0, or 1 + a cell of the group
  // to keep when the largest groups tie.

  /**
   * Finds the groups the board falls into when the piece on `from` is picked up
   * (whether or not it has been removed yet). Returns the number of groups.
   */
  private splitGroups(from: number): number {
    const cells = this.cells;
    let mask = 0;
    for (let i = 0; i < 6; i++) if (cells[from + NEIGHBORS[i]] !== 0) mask |= 1 << i;
    // Neighbours in one unbroken run stay connected to each other without this piece.
    if (RUNS[mask] <= 1) return 1;

    const seen = this.seen;
    const stamp = this.nextStamp();
    const queue = this.groupCells;
    let groups = 0;
    let top = 0;
    for (let i = 0; i < 6; i++) {
      const start = from + NEIGHBORS[i];
      if (cells[start] === 0 || seen[start] === stamp) continue;
      let head = top;
      this.groupStart[groups] = top;
      this.groupMix[groups * 2] = this.groupMix[groups * 2 + 1] = 0;
      seen[start] = stamp;
      queue[top++] = start;
      while (head < top) {
        const cell = queue[head++];
        this.groupOf[cell] = groups;
        this.groupMix[groups * 2 + cells[cell] - 1]++;
        for (let k = 0; k < 6; k++) {
          const next = cell + NEIGHBORS[k];
          if (next === from || cells[next] === 0 || seen[next] === stamp) continue;
          seen[next] = stamp;
          queue[top++] = next;
        }
      }
      this.groupEnd[groups++] = top;
    }
    return groups;
  }

  private largestGroupSize(groups: number): number {
    let max = 0;
    for (let g = 0; g < groups; g++) {
      max = Math.max(max, this.groupEnd[g] - this.groupStart[g]);
    }
    return max;
  }

  /** Removes every group except the one that stays, after `from` has been picked up. */
  private capture(from: number, keepCell: number): void {
    const groups = this.splitGroups(from);
    if (groups === 1) return;
    let kept = 0;
    if (keepCell >= 0) {
      kept = this.groupOf[keepCell];
    } else {
      const max = this.largestGroupSize(groups);
      while (this.groupEnd[kept] - this.groupStart[kept] !== max) kept++;
    }
    for (let g = 0; g < groups; g++) {
      if (g === kept) continue;
      for (let i = this.groupStart[g]; i < this.groupEnd[g]; i++) {
        const cell = this.groupCells[i];
        const player = this.cells[cell] - 1;
        this.captured[this.capturedTop++] = cell * 2 + player;
        this.remove(cell, player);
      }
    }
  }

  make(move: number): void {
    const player = this.stm;
    const frame = this.sp++;
    this.history[frame] = move;
    this.capturedFrom[frame] = this.capturedTop;
    if (move < CELLS) {
      this.add(move, player);
      this.reserve[player]--;
    } else {
      const from = move % CELLS;
      const rest = Math.floor(move / CELLS);
      this.remove(from, player);
      this.capture(from, Math.floor(rest / CELLS) - 1);
      this.add(rest % CELLS, player);
    }
    this.stm = 1 - player;
    this.moveNumber++;
  }

  unmake(): void {
    const frame = --this.sp;
    const move = this.history[frame];
    const player = 1 - this.stm;
    this.stm = player;
    this.moveNumber--;
    if (move < CELLS) {
      this.remove(move, player);
      this.reserve[player]++;
    } else {
      this.remove(Math.floor(move / CELLS) % CELLS, player);
      while (this.capturedTop > this.capturedFrom[frame]) {
        const entry = this.captured[--this.capturedTop];
        this.add(entry >> 1, entry & 1);
      }
      this.add(move % CELLS, player);
    }
  }

  /** How the move just made ended the game, from the mover's side: NONE, WIN, LOSS or DRAW. */
  outcome(): number {
    const mover = 1 - this.stm;
    const hist = this.hist;
    const base = mover * 21;
    if (hist[base + 6] + hist[base + 13] + hist[base + 20] > 0) return WIN;
    if (this.history[this.sp - 1] >= CELLS) {
      const moverAlive = this.count[mover] >= 6;
      const otherAlive = this.count[this.stm] >= 6;
      if (!moverAlive && !otherAlive) return DRAW;
      if (!otherAlive) return WIN;
      if (!moverAlive) return LOSS;
    }
    return NONE;
  }

  /** Collects the empty cells that touch a piece into `frontier`; returns how many. */
  collectFrontier(): number {
    const cells = this.cells;
    const seen = this.seen;
    const stamp = this.nextStamp();
    let n = 0;
    for (let player = 0; player < 2; player++) {
      const base = player * LIST_SLOTS;
      for (let i = this.count[player] - 1; i >= 0; i--) {
        const cell = this.list[base + i];
        for (let k = 0; k < 6; k++) {
          const next = cell + NEIGHBORS[k];
          if (cells[next] !== 0 || seen[next] === stamp) continue;
          seen[next] = stamp;
          this.frontier[n++] = next;
        }
      }
    }
    return n;
  }

  /** The cell where `player` would complete a shape (there must be one). */
  findThreatCell(player: number): number {
    const n = this.collectFrontier();
    const base = player * CELLS;
    for (let i = 0; i < n; i++) {
      if (this.threatAt[base + this.frontier[i]] > 0) return this.frontier[i];
    }
    throw new Error('no threat cell');
  }

  /**
   * Writes every legal move for the side to move into `out`. For moves that remove
   * pieces, `gain[i]` is opponent pieces removed minus own pieces removed.
   */
  genMoves(out: Float64Array, gain: Int8Array): number {
    const cells = this.cells;
    const me = this.stm;
    let n = 0;

    if (this.placing) {
      if (this.count[0] + this.count[1] === 0) {
        out[0] = this.cellOf({ q: 0, r: 0 });
        gain[0] = 0;
        return 1;
      }
      const size = this.collectFrontier();
      // The first player's second piece may not touch their first.
      const restricted = this.moveNumber === 2;
      for (let i = 0; i < size; i++) {
        const cell = this.frontier[i];
        if (!SAFE[cell]) continue;
        if (restricted) {
          let touchesOwn = false;
          for (let k = 0; k < 6; k++) if (cells[cell + NEIGHBORS[k]] === me + 1) touchesOwn = true;
          if (touchesOwn) continue;
        }
        out[n] = cell;
        gain[n++] = 0;
      }
      return n;
    }

    const size = this.collectFrontier();
    const base = me * LIST_SLOTS;
    for (let s = 0; s < this.count[me]; s++) {
      const from = this.list[base + s];
      const groups = this.splitGroups(from);
      if (groups === 1) {
        for (let i = 0; i < size && n < MAX_MOVES; i++) {
          const cell = this.frontier[i];
          if (!SAFE[cell]) continue;
          // A spot that touched only the piece being moved no longer touches the board.
          if (this.adj[cell] === 1 && isNeighborOffset(cell - from)) continue;
          out[n] = from + cell * CELLS;
          gain[n++] = 0;
        }
        continue;
      }

      const max = this.largestGroupSize(groups);
      let ties = 0;
      let total = 0;
      for (let g = 0; g < groups; g++) {
        if (this.groupEnd[g] - this.groupStart[g] === max) ties++;
        total += this.groupMix[g * 2 + 1 - me] - this.groupMix[g * 2 + me];
      }
      for (let g = 0; g < groups; g++) {
        if (this.groupEnd[g] - this.groupStart[g] !== max) continue;
        const keep = ties > 1 ? this.groupCells[this.groupStart[g]] + 1 : 0;
        const removed = total - (this.groupMix[g * 2 + 1 - me] - this.groupMix[g * 2 + me]);
        const seen = this.seen;
        const stamp = this.nextStamp();
        for (let i = this.groupStart[g]; i < this.groupEnd[g]; i++) {
          const cell = this.groupCells[i];
          for (let k = 0; k < 6; k++) {
            const next = cell + NEIGHBORS[k];
            if (cells[next] !== 0 || seen[next] === stamp) continue;
            seen[next] = stamp;
            if (!SAFE[next] || n >= MAX_MOVES) continue;
            out[n] = from + next * CELLS + keep * CELLS * CELLS;
            gain[n++] = removed;
          }
        }
      }
    }
    return n;
  }

  // -------------------------------------------------------------------------
  // Move ordering hints.

  /** Rough value for `player` of putting a piece on the empty cell. */
  cellScore(cell: number, player: number): number {
    const cnt = this.cnt;
    const base = cell * 6;
    const ownBase = player * WINDOWS;
    const oppBase = (1 - player) * WINDOWS;
    let score = 0;
    for (let j = 0; j < 36; j++) {
      const window = base + CONTAINING[j];
      const own = cnt[ownBase + window];
      const opp = cnt[oppBase + window];
      if (opp === 0) score += OWN_GAIN[own];
      else if (own === 0) score += BLOCK_GAIN[opp];
    }
    return score;
  }

  /** Rough value to `player` of keeping their piece where it is. */
  pieceValue(cell: number, player: number): number {
    const cnt = this.cnt;
    const base = cell * 6;
    const ownBase = player * WINDOWS;
    const oppBase = (1 - player) * WINDOWS;
    let score = 0;
    for (let j = 0; j < 36; j++) {
      const window = base + CONTAINING[j];
      const own = cnt[ownBase + window];
      const opp = cnt[oppBase + window];
      if (opp === 0) score += OWN_GAIN[own - 1];
      else if (own === 1) score += BLOCK_GAIN[opp];
    }
    return score;
  }
}
