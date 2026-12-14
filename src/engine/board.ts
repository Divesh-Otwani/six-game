// A fast, mutable board for the search. It mirrors the rules in ../game.ts but keeps
// running totals for every possible winning shape, so the search never rescans the board.
//
// Cells live on a fixed 64x64 grid (index = column + row * 64). A "window" is one way a
// winning shape can lie on the board: six cells forming a line, a triangle or a circle.

import { PIECES_PER_PLAYER } from '../game.ts';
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
/** For the same 36 windows: where their cells start in WINDOW_OFFSET. */
const CONTAINING_BASE = new Uint8Array(36);
for (let type = 0, j = 0; type < 6; type++) {
  for (let i = 0; i < 6; i++, j++) {
    const offset = WINDOW_CELLS[type][i];
    WINDOW_OFFSET[type * 6 + i] = offset;
    CONTAINING[j] = type - offset * 6;
    CONTAINING_SHAPE[j] = WINDOW_SHAPE[type];
    CONTAINING_BASE[j] = type * 6;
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

/** Whether two cells are next to each other. */
export function adjacent(a: number, b: number): boolean {
  const d = a - b;
  return d === 1 || d === -1 || d === SIZE || d === -SIZE || d === SIZE - 1 || d === 1 - SIZE;
}

/** Where a move puts its piece: the cell of a placement, or the destination of a move. */
export const destinationOf = (move: number): number =>
  move < CELLS ? move : Math.floor(move / CELLS) % CELLS;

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
  /**
   * fourAt[player * CELLS + cell]: for an empty cell, the player's open windows holding
   * four of their pieces that include it. A piece there would make five of each.
   */
  readonly fourAt = new Uint8Array(2 * CELLS);
  /** Number of distinct cells where each player would make five of a shape. */
  readonly fourCells = new Int32Array(2);
  /** Number of distinct cells where each player would make five of two or more shapes at once. */
  readonly forkCells = new Int32Array(2);
  /** Cells of each player's pieces: list[player * 32 + i] for i < count[player]. */
  readonly list = new Int16Array(2 * LIST_SLOTS);
  readonly count = new Int32Array(2);
  private readonly slot = new Int16Array(CELLS);
  /** Pieces each player still has to place. */
  readonly reserve = new Int32Array(2);
  /** Side to move. */
  stm = 0;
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
  /** Scratch space for the moves of a single piece. */
  private readonly spareMoves = new Float64Array(MAX_MOVES);
  private readonly spareGains = new Int8Array(MAX_MOVES);

  // For `structure`: a depth-first search over the pieces. Per piece: when the search
  // reached it, the earliest piece reachable from below it, and the pieces of each player
  // at or below it. Per step of the current path: the piece, the next neighbour to look at,
  // and the groups (pieces of each player) that picking it up would separate, with room
  // for the rest of the board as well.
  private readonly reached = new Int32Array(CELLS);
  private readonly lowest = new Int32Array(CELLS);
  private readonly below = new Int32Array(CELLS * 2);
  private readonly path = new Int16Array(64);
  private readonly nextNeighbor = new Int8Array(64);
  private readonly parts = new Int32Array(64 * 16);
  private readonly partCount = new Int8Array(64);

  private readonly history = new Float64Array(STACK);
  private readonly capturedFrom = new Int32Array(STACK);
  private readonly captured = new Int32Array(STACK);
  private sp = 0;
  private capturedTop = 0;

  /** An empty board at the start of a game, red to move. */
  static empty(): EngineBoard {
    const board = new EngineBoard();
    board.reserve[0] = board.reserve[1] = PIECES_PER_PLAYER;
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
    return board;
  }

  reset(): void {
    this.cells.fill(0);
    this.adj.fill(0);
    this.cnt.fill(0);
    this.hist.fill(0);
    this.threatAt.fill(0);
    this.threatCells.fill(0);
    this.fourAt.fill(0);
    this.fourCells.fill(0);
    this.forkCells.fill(0);
    this.count.fill(0);
    this.reserve[0] = this.reserve[1] = PIECES_PER_PLAYER;
    this.stm = 0;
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

  /**
   * The empty cell, other than `except`, of the `j`-th of the windows containing `cell`
   * (there must be one).
   */
  private emptyCellOf(cell: number, j: number, except: number): number {
    const cells = this.cells;
    const anchor = cell - WINDOW_OFFSET[j];
    const base = CONTAINING_BASE[j];
    for (let i = 0; i < 6; i++) {
      const other = anchor + WINDOW_OFFSET[base + i];
      if (cells[other] === 0 && other !== except) return other;
    }
    throw new Error('window has no empty cell');
  }

  private addThreat(player: number, cell: number): void {
    if (this.threatAt[player * CELLS + cell]++ === 0) this.threatCells[player]++;
  }

  private removeThreat(player: number, cell: number): void {
    if (--this.threatAt[player * CELLS + cell] === 0) this.threatCells[player]--;
  }

  /** A window of the player's now holds four pieces: counts it for the empty cell `cell`. */
  private addFour(player: number, cell: number): void {
    const count = ++this.fourAt[player * CELLS + cell];
    if (count === 1) this.fourCells[player]++;
    else if (count === 2) this.forkCells[player]++;
  }

  private removeFour(player: number, cell: number): void {
    const count = this.fourAt[player * CELLS + cell]--;
    if (count === 1) this.fourCells[player]--;
    else if (count === 2) this.forkCells[player]--;
  }

  /**
   * Counts (`delta` 1) or uncounts (-1) a window of four for each of its empty cells but
   * `cell`. The window is the `j`-th of those containing `cell`.
   */
  private changeFours(player: number, cell: number, j: number, delta: number): void {
    const cells = this.cells;
    const anchor = cell - WINDOW_OFFSET[j];
    const base = CONTAINING_BASE[j];
    for (let i = 0; i < 6; i++) {
      const other = anchor + WINDOW_OFFSET[base + i];
      if (cells[other] !== 0 || other === cell) continue;
      if (delta > 0) this.addFour(player, other);
      else this.removeFour(player, other);
    }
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
        if (own === 3) {
          this.changeFours(player, cell, j, 1);
        } else if (own === 4) {
          // The window of four, which counted for this cell and one other, becomes a threat.
          const last = this.emptyCellOf(cell, j, -1);
          this.removeFour(player, cell);
          this.removeFour(player, last);
          this.addThreat(player, last);
        } else if (own === 5) this.removeThreat(player, cell);
      } else if (own === 0) {
        // The window was still open for the opponent and is now blocked.
        hist[other * 21 + shape + opp]--;
        if (opp === 4) {
          this.removeFour(other, cell);
          this.removeFour(other, this.emptyCellOf(cell, j, -1));
        } else if (opp === 5) this.removeThreat(other, cell);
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
        else if (own === 5) {
          // The threat becomes a window of four again, counting for this cell and one other.
          const last = this.emptyCellOf(cell, j, cell);
          this.removeThreat(player, last);
          this.addFour(player, cell);
          this.addFour(player, last);
        } else if (own === 4) this.changeFours(player, cell, j, -1);
      } else if (own === 1) {
        // The opponent's window is open again.
        hist[other * 21 + shape + opp]++;
        if (opp === 4) {
          this.addFour(other, cell);
          this.addFour(other, this.emptyCellOf(cell, j, cell));
        } else if (opp === 5) this.addThreat(other, cell);
      }
    }
  }

  /**
   * Fills `out` with the single pieces that hang on one piece of the other player's: mine
   * on theirs, then theirs on mine, from the side to move's point of view. Such a piece
   * touches nothing else, so it is removed if the other player picks up the piece it hangs on.
   */
  hanging(out: Int32Array | number[]): void {
    const cells = this.cells;
    const adj = this.adj;
    const me = this.stm;
    out[0] = out[1] = 0;
    for (let player = 0; player < 2; player++) {
      const base = player * LIST_SLOTS;
      for (let i = this.count[player] - 1; i >= 0; i--) {
        const cell = this.list[base + i];
        if (adj[cell] !== 1) continue;
        for (let k = 0; k < 6; k++) {
          const owner = cells[cell + NEIGHBORS[k]];
          if (owner === 0) continue;
          if (owner !== player + 1) out[player === me ? 0 : 1]++;
          break;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Moves. A placement is encoded as its cell; moving a piece as
  // from + to * CELLS + keep * CELLS^2, where keep is 0, or 1 + a cell of the group
  // to keep when the largest groups tie.

  /**
   * Whether picking up the piece on `cell` can never split the board, because its
   * occupied neighbours form one unbroken run and so stay connected without it.
   */
  liftsCleanly(cell: number): boolean {
    let mask = 0;
    for (let i = 0; i < 6; i++) if (this.cells[cell + NEIGHBORS[i]] !== 0) mask |= 1 << i;
    return RUNS[mask] <= 1;
  }

  /** Whether picking up the piece on `cell` splits the board into separate groups. */
  splits(cell: number): boolean {
    return this.splitGroups(cell) > 1;
  }

  /**
   * How the board hangs together, from the side to move's point of view. Fills `out` with:
   *  0, 1: my and their pieces whose pick-up would split the board;
   *  2, 3: the most of the other player's pieces that I, or they, could cut off by picking
   *        up one such piece, less the player's own pieces cut off with them (at least 0).
   * One depth-first search finds them all (Hopcroft and Tarjan's method for cut vertices),
   * instead of trying each piece in turn.
   */
  structure(out: Int32Array | number[]): void {
    const cells = this.cells;
    const seen = this.seen;
    const reached = this.reached;
    const lowest = this.lowest;
    const below = this.below;
    const path = this.path;
    const parts = this.parts;
    let cuts0 = 0;
    let cuts1 = 0;
    let gain0 = 0;
    let gain1 = 0;
    if (this.count[0] + this.count[1] >= 3) {
      const stamp = this.nextStamp();
      let time = 0;
      // A real board is one connected group, but one set up by hand may be several.
      for (let slot = 0; slot < 2 * LIST_SLOTS; slot++) {
        const start = this.list[slot];
        if (slot % LIST_SLOTS >= this.count[slot < LIST_SLOTS ? 0 : 1] || seen[start] === stamp) continue;
        let top = 0;
        for (let cell = start; ; ) {
          // Step onto `cell`.
          seen[cell] = stamp;
          reached[cell] = lowest[cell] = time++;
          below[cell * 2] = cells[cell] === 1 ? 1 : 0;
          below[cell * 2 + 1] = cells[cell] === 2 ? 1 : 0;
          path[top] = cell;
          this.nextNeighbor[top] = 0;
          this.partCount[top++] = 0;
          cell = -1;
          while (top > 0 && cell < 0) {
            const step = top - 1;
            const piece = path[step];
            if (this.nextNeighbor[step] < 6) {
              const next = piece + NEIGHBORS[this.nextNeighbor[step]++];
              if (cells[next] === 0) continue;
              if (seen[next] !== stamp) {
                cell = next;
              } else if (reached[next] < lowest[piece]) {
                lowest[piece] = reached[next];
              }
              continue;
            }
            // Everything below `piece` has been searched.
            top--;
            const owner = cells[piece] - 1;
            const others0 = this.count[0] - (owner === 0 ? 1 : 0);
            const others1 = this.count[1] - (owner === 1 ? 1 : 0);
            let count = this.partCount[step];
            if (step > 0 && count > 0) {
              // The rest of the board, above it, is one more group.
              let rest0 = others0;
              let rest1 = others1;
              for (let g = 0; g < count; g++) {
                rest0 -= parts[step * 16 + g * 2];
                rest1 -= parts[step * 16 + g * 2 + 1];
              }
              parts[step * 16 + count * 2] = rest0;
              parts[step * 16 + count * 2 + 1] = rest1;
              count++;
            }
            if (count >= 2) {
              // The player picking it up keeps the largest group, the best one on a tie.
              let largest = 0;
              for (let g = 0; g < count; g++) {
                largest = Math.max(largest, parts[step * 16 + g * 2] + parts[step * 16 + g * 2 + 1]);
              }
              let best = 0;
              for (let g = 0; g < count; g++) {
                const kept0 = parts[step * 16 + g * 2];
                const kept1 = parts[step * 16 + g * 2 + 1];
                if (kept0 + kept1 !== largest) continue;
                const lost0 = others0 - kept0;
                const lost1 = others1 - kept1;
                best = Math.max(best, owner === 0 ? lost1 - lost0 : lost0 - lost1);
              }
              if (owner === 0) {
                cuts0++;
                gain0 = Math.max(gain0, best);
              } else {
                cuts1++;
                gain1 = Math.max(gain1, best);
              }
            }
            if (step > 0) {
              const parent = path[step - 1];
              lowest[parent] = Math.min(lowest[parent], lowest[piece]);
              below[parent * 2] += below[piece * 2];
              below[parent * 2 + 1] += below[piece * 2 + 1];
              // Nothing below `piece` reaches above its parent: the parent holds it on.
              if (lowest[piece] >= reached[parent]) {
                const g = this.partCount[step - 1]++;
                parts[(step - 1) * 16 + g * 2] = below[piece * 2];
                parts[(step - 1) * 16 + g * 2 + 1] = below[piece * 2 + 1];
              }
            }
          }
          if (cell < 0) break;
        }
      }
    }
    const me = this.stm;
    out[0] = me === 0 ? cuts0 : cuts1;
    out[1] = me === 0 ? cuts1 : cuts0;
    out[2] = me === 0 ? gain0 : gain1;
    out[3] = me === 0 ? gain1 : gain0;
  }

  /**
   * Finds the groups the board falls into when the piece on `from` is picked up
   * (whether or not it has been removed yet). Returns the number of groups.
   */
  private splitGroups(from: number): number {
    if (this.liftsCleanly(from)) return 1;
    const cells = this.cells;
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
  }

  unmake(): void {
    const frame = --this.sp;
    const move = this.history[frame];
    const player = 1 - this.stm;
    this.stm = player;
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

  /** A move that wins at once for the side to move, or -1 if there is none. */
  winningMove(): number {
    return this.winningMoves(1)[0] ?? -1;
  }

  /**
   * Up to `limit` moves that win at once for the side to move. Only a move that completes
   * a shape, or picks up a piece that splits the board and so removes pieces, can win, so
   * only those are tried. What a pick-up removes does not depend on where the piece goes,
   * so of the moves that win by removing pieces, only one per choice of group is listed.
   */
  winningMoves(limit = Infinity): number[] {
    const me = this.stm;
    const wins: number[] = [];
    if (this.placing && (this.reserve[me] === 0 || this.threatCells[me] === 0)) return wins;
    const size = this.collectFrontier();
    const targets: number[] = [];
    for (let i = 0; i < size; i++) {
      const cell = this.frontier[i];
      if (SAFE[cell] && this.threatAt[me * CELLS + cell] > 0) targets.push(cell);
    }
    if (this.placing) return targets.slice(0, limit);

    // Trying a move reorders the list of pieces, so go through a copy.
    const pieces = this.list.slice(me * LIST_SLOTS, me * LIST_SLOTS + this.count[me]);
    for (const from of pieces) {
      if (wins.length === limit) break;
      if (this.splits(from)) {
        const n = this.pieceMoves(from, size, this.spareMoves, this.spareGains, 0);
        let kept = -1;
        for (let i = 0; i < n && wins.length < limit; i++) {
          const move = this.spareMoves[i];
          const keep = Math.floor(move / (CELLS * CELLS));
          if (keep === kept && !targets.includes(destinationOf(move))) continue;
          kept = keep;
          if (this.wins(move)) wins.push(move);
        }
        continue;
      }
      for (const to of targets) {
        if (wins.length === limit) break;
        // A spot that touched only the piece being moved no longer touches the board.
        if (this.adj[to] === 1 && adjacent(to, from)) continue;
        if (this.wins(from + to * CELLS)) wins.push(from + to * CELLS);
      }
    }
    return wins;
  }

  private wins(move: number): boolean {
    this.make(move);
    const won = this.outcome() === WIN;
    this.unmake();
    return won;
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

  /** Whether a piece of `player` on the empty cell would make five of a shape the opponent has not blocked. */
  formsFive(cell: number, player: number): boolean {
    const cnt = this.cnt;
    const base = cell * 6;
    const ownBase = player * WINDOWS;
    const oppBase = (1 - player) * WINDOWS;
    for (let j = 0; j < 36; j++) {
      const window = base + CONTAINING[j];
      if (cnt[ownBase + window] === 4 && cnt[oppBase + window] === 0) return true;
    }
    return false;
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
      // The first player's second piece may not touch their first. (While placing,
      // every move adds a piece, so two pieces on the board means it is that move.)
      const restricted = this.count[0] + this.count[1] === 2;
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
    for (let s = 0; s < this.count[me]; s++) n = this.pieceMoves(this.list[base + s], size, out, gain, n);
    return n;
  }

  /**
   * In the moving phase: writes the moves of the side to move's piece on `from` into
   * `out` from index `n`, given the `size` cells of the frontier, and returns the new
   * number of moves.
   */
  private pieceMoves(from: number, size: number, out: Float64Array, gain: Int8Array, n: number): number {
    const cells = this.cells;
    const me = this.stm;
    const groups = this.splitGroups(from);
    if (groups === 1) {
      for (let i = 0; i < size && n < MAX_MOVES; i++) {
        const cell = this.frontier[i];
        if (!SAFE[cell]) continue;
        // A spot that touched only the piece being moved no longer touches the board.
        if (this.adj[cell] === 1 && adjacent(cell, from)) continue;
        out[n] = from + cell * CELLS;
        gain[n++] = 0;
      }
      return n;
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
