// Look-ahead search: tries moves, the replies to them, and so on, and scores the
// positions it reaches with the trained weights. (Alpha-beta search with iterative
// deepening and a transposition table, as in classical chess engines.) Optionally a
// search for forced wins settles what it can first (see forcing.ts).
//
// Unless it is set up as `classic` (the search Easy and Medium use), it also spends its
// time where it matters most, as chess engines do:
//  - killer moves and history: moves that recently refuted others are tried first;
//  - late-move reductions: moves that come late in that order are searched less deeply,
//    unless they prove better than expected;
//  - null-move pruning: if a position stays good even when the player to move passes,
//    it is not searched further.

import { CELLS, DRAW, EngineBoard, LOSS, MAX_MOVES, WIN, destinationOf } from './board.ts';
import { ForcingSearch } from './forcing.ts';
import { evaluate } from './weights.ts';
import type { Weights } from './weights.ts';

/** Scores beyond MATE_BOUND mean a forced win or loss; MATE - score is the number of turns. */
export const MATE = 10_000_000;
export const MATE_BOUND = MATE - 10_000;
const INFINITE = MATE + 1;
const EVAL_LIMIT = 1_000_000;
const MAX_PLY = 96;

// Away from the first move, only the most promising moves are searched.
const PLACE_BEAM = 16;
const MOVE_BEAM = 48;

/** The share of the thinking time the search for forced wins may take, up to a limit. */
const FORCING_SHARE = 0.4;
const FORCING_MAX_MS = 3000;

const ORDER_LIMIT = 1_500_000;
const ORDER_FIRST = 1_900_000;
const ORDER_BIAS = 2_000_000;
/** Killer moves come after the move remembered for the position and anything winning. */
const ORDER_KILLER = 1_000_000;
const CAPTURE_BONUS = 400;

/** History scores stay within ±HISTORY_MAX; they count for 1/HISTORY_SCALE in move order. */
const HISTORY_MAX = 1 << 14;
const HISTORY_SCALE = 32;

/** Null-move pruning: from this depth, searching the reply to a pass this much shallower. */
const NULL_MIN_DEPTH = 3;
const NULL_REDUCTION = 2;

/** Late-move reductions: from this depth, for moves after the first few. */
const REDUCE_MIN_DEPTH = 3;
const REDUCE_FROM_MOVE = 3;
/** How much shallower the n-th move is searched at a given depth: grows with both. */
const REDUCTIONS = Array.from({ length: 65 }, (_, depth) =>
  Array.from({ length: 64 }, (_, n) =>
    depth === 0 || n === 0 ? 0 : Math.floor(0.75 + (Math.log(depth) * Math.log(n)) / 2.25),
  ),
);

const TABLE_SIZE = 1 << 18;
const TABLE_MASK = TABLE_SIZE - 1;
const EXACT = 1;
const LOWER = 2;
const UPPER = 3;
const SIDE_LO = 0x2545f491;
const SIDE_HI = 0x6a09e667;
const MOVING_LO = 0x3c6ef372;
const MOVING_HI = 0x1f83d9ab;

/**
 * Moves the `k` largest of the first `n` keys (all different) to the end, in any order:
 * the selection step of quicksort, without sorting either side.
 */
function selectLargest(keys: Float64Array, n: number, k: number): void {
  const target = n - k;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const pivot = keys[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (keys[i] < pivot) i++;
      while (keys[j] > pivot) j--;
      if (i <= j) {
        const swap = keys[i];
        keys[i++] = keys[j];
        keys[j--] = swap;
      }
    }
    // Now keys[lo..j] are all below keys[i..hi]: carry on in the part holding the boundary.
    if (target <= j) hi = j;
    else if (target >= i) lo = i;
    else break;
  }
}

/**
 * The score of a root move whose outcome the forcing search has proven: a win in `length`
 * of the mover's own moves, or, if negative, a loss to a win in -`length` of the opponent's.
 */
const forcedScore = (length: number): number =>
  length > 0 ? MATE - (2 * length - 1) : -(MATE + 2 * length);

export interface SearchLimits {
  maxDepth?: number;
  timeMs?: number;
  maxNodes?: number;
  /**
   * When set, every first move scoring within this margin of the best gets an exact
   * score (used in training to choose among good moves at random).
   */
  scoreMargin?: number;
  /** How many of the best first moves to rank with exact scores (default 1). */
  lines?: number;
  /**
   * First look for forced wins: for the player to move, for the opponent after each
   * move, and after quiet moves. Moves proven to win or lose are not searched further.
   * See forcing.ts.
   */
  forcing?: boolean;
  /**
   * Search only part of the first moves: those at `part`, `part + parts`, ... in order of
   * promise. Several threads, each given a different part, share the work (see parallel.ts).
   */
  share?: { part: number; parts: number };
}

export interface SearcherOptions {
  /**
   * Search as Easy and Medium do: without killer moves, history, late-move reductions or
   * null-move pruning.
   */
  classic?: boolean;
}

export interface SearchLine {
  move: number;
  /** Score for the player to move after this move. */
  score: number;
}

export interface SearchResult {
  /** Best move found, in the board's encoding; -1 if there is no legal move. */
  best: number;
  /** Score for the player to move. */
  score: number;
  depth: number;
  nodes: number;
  /** The best first moves, best first; as many as were asked for and exist. */
  lines: SearchLine[];
}

export class Searcher {
  private weights: Weights;
  private readonly classic: boolean;
  private board!: EngineBoard;
  private nodes = 0;
  private aborted = false;
  private canAbort = false;
  private deadline = Infinity;
  private nodeLimit = Infinity;

  private readonly forcing = new ForcingSearch();
  private readonly moveBufs: Float64Array[] = [];
  private readonly gainBufs: Int8Array[] = [];
  private readonly keyBufs: Float64Array[] = [];

  private readonly tableLo = new Int32Array(TABLE_SIZE);
  private readonly tableHi = new Int32Array(TABLE_SIZE);
  private readonly tableScore = new Int32Array(TABLE_SIZE);
  private readonly tableInfo = new Int16Array(TABLE_SIZE);
  private readonly tableMove = new Float64Array(TABLE_SIZE);

  private readonly toScore = new Int32Array(CELLS);
  private readonly toStamp = new Int32Array(CELLS);
  private readonly fromScore = new Int32Array(CELLS);
  private readonly fromStamp = new Int32Array(CELLS);
  private orderStamp = 0;

  /** Two moves per ply that recently refuted another move there, tried early. */
  private readonly killers = new Float64Array(MAX_PLY * 2);
  /** For each side and destination cell: how often moving there refuted other moves. */
  private readonly history = new Int32Array(2 * CELLS);

  /** The legal first moves of the last search and their scores at the final depth. */
  readonly rootMoves = new Float64Array(MAX_MOVES);
  readonly rootScores = new Int32Array(MAX_MOVES);
  rootCount = 0;
  private readonly rootGain = new Int8Array(MAX_MOVES);
  private readonly rootKeys = new Float64Array(MAX_MOVES);
  private readonly rootOrder = new Int32Array(MAX_MOVES);

  constructor(weights: Weights, options: SearcherOptions = {}) {
    this.weights = weights;
    this.classic = options.classic ?? false;
  }

  setWeights(weights: Weights): void {
    this.weights = weights;
    this.clear();
  }

  /** Forgets everything remembered from earlier searches. */
  clear(): void {
    this.tableLo.fill(0);
    this.tableHi.fill(0);
    this.tableInfo.fill(0);
  }

  search(
    board: EngineBoard,
    limits: SearchLimits,
    onIteration?: (result: SearchResult) => void,
  ): SearchResult {
    this.board = board;
    this.nodes = 0;
    this.aborted = false;
    const start = performance.now();
    this.deadline = limits.timeMs === undefined ? Infinity : start + limits.timeMs;
    this.nodeLimit = limits.maxNodes ?? Infinity;
    const maxDepth = Math.min(limits.maxDepth ?? 64, 64);
    const margin = limits.scoreMargin ?? 0;
    const lineCount = Math.max(1, Math.floor(limits.lines ?? 1));

    const moves = this.rootMoves;
    const scores = this.rootScores;
    const order = this.rootOrder;
    const n = board.genMoves(moves, this.rootGain);
    this.rootCount = n;
    const result: SearchResult = { best: -1, score: 0, depth: 0, nodes: 0, lines: [] };
    if (n === 0) {
      result.score = this.evaluate();
      return result;
    }
    // Each search learns its killer moves and history afresh, so that its result depends
    // only on the position.
    this.killers.fill(-1);
    this.history.fill(0);
    this.order(moves, this.rootGain, this.rootKeys, n, -1, 0);
    // With a share, only every `parts`-th move in order of promise is searched here. When
    // choosing a single move, each other thread also searches the most promising move of
    // all first (the "lead"), so that its own moves need only be checked against its score.
    const parts = limits.share?.parts ?? 1;
    const part = limits.share?.part ?? 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const index = this.rootKeys[n - 1 - i] % MAX_MOVES;
      scores[index] = -INFINITE;
      if (i % parts === part) order[count++] = index;
    }
    if (count === 0) return result;
    const lead = part > 0 && lineCount === 1 && margin === 0 ? this.rootKeys[n - 1] % MAX_MOVES : -1;
    const forcingMs = Math.min(FORCING_MAX_MS, FORCING_SHARE * (limits.timeMs ?? Infinity));
    const proven = limits.forcing ? this.forcing.analyse(board, start + forcingMs) : null;

    for (let depth = 1; depth <= maxDepth; depth++) {
      // The first pass always finishes, so there is always a move to play.
      this.canAbort = depth > 1;
      const bar = lead >= 0 ? this.rootScore(lead, 0, depth, -INFINITE, proven) : -INFINITE;
      if (this.aborted) break;
      let best = -INFINITE;
      let bestIndex = -1;
      /** The best scores of this pass (counting the lead's), highest first; at most `lineCount`. */
      const top: number[] = bar > -INFINITE ? [bar] : [];
      for (let k = 0; k < count; k++) {
        const index = order[k];
        // A move needs an exact score only if it can still enter the ranked lines
        // (or, in training, come within the margin of the best).
        let floor = -INFINITE;
        const leading = Math.max(best, bar);
        if (leading > -INFINITE) {
          const lowestRanked = top.length < lineCount ? -INFINITE : top[lineCount - 1];
          floor = Math.min(lowestRanked, leading - margin);
        }
        const score = this.rootScore(index, k, depth, floor, proven);
        if (this.aborted) break;
        scores[index] = score;
        if (score > best) {
          best = score;
          bestIndex = index;
        }
        let at = top.length;
        while (at > 0 && top[at - 1] < score) at--;
        top.splice(at, 0, score);
        if (top.length > lineCount) top.pop();
      }
      if (bestIndex < 0) break;
      // Several ranked lines are only comparable if they all come from one finished pass.
      if (this.aborted && lineCount > 1) break;
      result.best = moves[bestIndex];
      result.score = best;
      result.depth = depth;
      result.nodes = this.nodes;
      order.subarray(0, count).sort((a, b) => scores[b] - scores[a] || a - b);
      result.lines = [{ move: result.best, score: best }];
      for (let k = 0; k < count && result.lines.length < lineCount; k++) {
        if (order[k] !== bestIndex) result.lines.push({ move: moves[order[k]], score: scores[order[k]] });
      }
      onIteration?.(result);
      // A forced win or loss settles it, and so does a forced win by the lead.
      if (this.aborted || Math.abs(best) > MATE_BOUND || bar > MATE_BOUND) break;
    }
    result.nodes = this.nodes;
    return result;
  }

  /**
   * The score of first move `index`, the `k`-th in order, searched `depth` turns ahead.
   * Only a score above `floor` needs to be exact: below it, any score at most `floor` will do.
   */
  private rootScore(
    index: number,
    k: number,
    depth: number,
    floor: number,
    proven: Map<number, number> | null,
  ): number {
    const board = this.board;
    const move = this.rootMoves[index];
    const settled = proven?.get(move);
    if (settled !== undefined) return forcedScore(settled);
    const quiet = this.rootGain[index] === 0;
    const reduction = this.classic ? 0 : this.reduction(move, quiet, -1, depth, k, 0);
    board.make(move);
    const outcome = board.outcome();
    let score: number;
    if (outcome === WIN) score = MATE - 1;
    else if (outcome === LOSS) score = -(MATE - 1);
    else if (outcome === DRAW) score = 0;
    else {
      // A late, quiet move is first searched less deeply, just to see if it can beat the
      // floor; only if it does is it searched in full.
      score = -INFINITE;
      if (reduction > 0 && floor > -INFINITE) {
        score = -this.negamax(depth - 1 - reduction, -floor - 1, -floor, 1);
      }
      if (score === -INFINITE || score > floor) score = -this.negamax(depth - 1, -INFINITE, -floor, 1);
    }
    board.unmake();
    return score;
  }

  private evaluate(): number {
    const score = evaluate(this.board, this.weights);
    return score > EVAL_LIMIT ? EVAL_LIMIT : score < -EVAL_LIMIT ? -EVAL_LIMIT : score;
  }

  private buffers(ply: number): void {
    while (this.moveBufs.length <= ply) {
      this.moveBufs.push(new Float64Array(MAX_MOVES));
      this.gainBufs.push(new Int8Array(MAX_MOVES));
      this.keyBufs.push(new Float64Array(MAX_MOVES));
    }
  }

  /**
   * Orders moves so that the `top` most promising come last in `keys`, sorted (each key is
   * score * MAX_MOVES + index): the move remembered for the position first, then by what
   * the move does, with killer moves and history helping unless the search is classic.
   * The other moves come before them, unsorted: the search sorts them only if it gets to them.
   */
  private order(
    moves: Float64Array,
    gains: Int8Array,
    keys: Float64Array,
    n: number,
    first: number,
    ply: number,
    top = n,
  ): void {
    const board = this.board;
    const me = board.stm;
    const placing = board.placing;
    if (this.orderStamp >= 0x3fffffff) {
      this.toStamp.fill(0);
      this.fromStamp.fill(0);
      this.orderStamp = 0;
    }
    const stamp = ++this.orderStamp;
    for (let i = 0; i < n; i++) {
      const move = moves[i];
      let score: number;
      if (move === first) {
        score = ORDER_FIRST;
      } else if (placing) {
        score = board.cellScore(move, me);
      } else {
        const from = move % CELLS;
        const to = Math.floor(move / CELLS) % CELLS;
        if (this.toStamp[to] !== stamp) {
          this.toStamp[to] = stamp;
          this.toScore[to] = board.cellScore(to, me);
        }
        if (this.fromStamp[from] !== stamp) {
          this.fromStamp[from] = stamp;
          this.fromScore[from] = board.pieceValue(from, me);
        }
        score = this.toScore[to] - this.fromScore[from] + gains[i] * CAPTURE_BONUS;
      }
      if (!this.classic && move !== first) {
        if (move === this.killers[ply * 2]) score = Math.max(score, ORDER_KILLER);
        else if (move === this.killers[ply * 2 + 1]) score = Math.max(score, ORDER_KILLER - 1);
        else score += Math.trunc(this.history[me * CELLS + destinationOf(move)] / HISTORY_SCALE);
      }
      if (score > ORDER_LIMIT && move !== first) score = ORDER_LIMIT;
      else if (score < -ORDER_LIMIT) score = -ORDER_LIMIT;
      keys[i] = (score + ORDER_BIAS) * MAX_MOVES + i;
    }
    // Usually only the most promising moves are searched, so only they are sorted.
    if (top < n) selectLargest(keys, n, top);
    keys.subarray(n - top, n).sort();
  }

  /**
   * How much less deeply to search the `i`-th move at first: late, quiet moves that are not
   * remembered as good, and that neither make five nor block the opponent's four.
   */
  private reduction(move: number, quiet: boolean, first: number, depth: number, i: number, ply: number): number {
    if (i < REDUCE_FROM_MOVE || depth < REDUCE_MIN_DEPTH || !quiet || move === first) return 0;
    if (move === this.killers[ply * 2] || move === this.killers[ply * 2 + 1]) return 0;
    const board = this.board;
    const to = destinationOf(move);
    if (board.formsFive(to, board.stm) || board.formsFive(to, 1 - board.stm)) return 0;
    return Math.min(REDUCTIONS[Math.min(depth, 64)][Math.min(i, 63)], depth - 2);
  }

  /**
   * After the `tried`-th move (a quiet one) refuted the position: it becomes a killer move
   * for this ply, and its destination gains in history while those of the quiet moves
   * tried before it lose.
   */
  private rememberRefutation(
    moves: Float64Array,
    gains: Int8Array,
    keys: Float64Array,
    n: number,
    tried: number,
    depth: number,
    ply: number,
  ): void {
    const move = moves[keys[n - 1 - tried] % MAX_MOVES];
    if (this.killers[ply * 2] !== move) {
      this.killers[ply * 2 + 1] = this.killers[ply * 2];
      this.killers[ply * 2] = move;
    }
    const side = this.board.stm;
    const bonus = Math.min(depth * depth, HISTORY_MAX);
    this.adjustHistory(side, destinationOf(move), bonus);
    for (let j = 0; j < tried; j++) {
      const index = keys[n - 1 - j] % MAX_MOVES;
      if (gains[index] === 0) this.adjustHistory(side, destinationOf(moves[index]), -bonus);
    }
  }

  /** Moves a history score by `bonus`, more slowly the nearer it already is to ±HISTORY_MAX. */
  private adjustHistory(side: number, cell: number, bonus: number): void {
    const at = side * CELLS + cell;
    this.history[at] += bonus - Math.trunc((this.history[at] * Math.abs(bonus)) / HISTORY_MAX);
  }

  private negamax(depth: number, alpha: number, beta: number, ply: number, canPass = true): number {
    const board = this.board;
    if ((++this.nodes & 255) === 0 && this.canAbort) {
      if (this.nodes > this.nodeLimit || performance.now() > this.deadline) this.aborted = true;
    }
    if (this.aborted) return 0;
    if (ply >= MAX_PLY - 1) return this.evaluate();

    const me = board.stm;
    const other = 1 - me;
    const placing = board.placing;

    if (placing) {
      // While placing, completing a shape needs only an empty cell, so threats are exact:
      // take a win, lose to two threats at once, and otherwise block a single threat.
      if (board.threatCells[me] > 0) return MATE - ply - 1;
      if (board.reserve[other] > 0 && board.threatCells[other] > 0) {
        if (board.threatCells[other] > 1) return -(MATE - ply - 2);
        board.make(board.findThreatCell(other));
        const score = -this.negamax(depth, -beta, -alpha, ply + 1);
        board.unmake();
        return score;
      }
    }

    if (depth <= 0) {
      if (!placing && board.threatCells[me] > 0 && board.winningMove() >= 0) return MATE - ply - 1;
      return this.evaluate();
    }

    const keyLo = board.hashLo ^ (me ? SIDE_LO : 0) ^ (placing ? 0 : MOVING_LO);
    const keyHi = board.hashHi ^ (me ? SIDE_HI : 0) ^ (placing ? 0 : MOVING_HI);
    const entry = keyLo & TABLE_MASK;
    let first = -1;
    if (this.tableInfo[entry] !== 0 && this.tableLo[entry] === keyLo && this.tableHi[entry] === keyHi) {
      first = this.tableMove[entry];
      const info = this.tableInfo[entry];
      if (info >> 2 >= depth) {
        let score = this.tableScore[entry];
        if (score > MATE_BOUND) score -= ply;
        else if (score < -MATE_BOUND) score += ply;
        const kind = info & 3;
        if (kind === EXACT) return score;
        if (kind === LOWER && score >= beta) return score;
        if (kind === UPPER && score <= alpha) return score;
      }
    }

    // Null-move pruning: if the position is still too good for the opponent to allow even
    // after passing, a real move will be too. Not while the opponent threatens to win, nor
    // when they have nothing left to place.
    if (
      !this.classic &&
      canPass &&
      depth >= NULL_MIN_DEPTH &&
      Math.abs(beta) < MATE_BOUND &&
      board.threatCells[other] === 0 &&
      !(placing && board.reserve[other] === 0) &&
      this.evaluate() >= beta
    ) {
      board.stm = other;
      const score = -this.negamax(depth - 1 - NULL_REDUCTION, -beta, -beta + 1, ply + 1, false);
      board.stm = me;
      if (this.aborted) return 0;
      if (score >= beta) return score > MATE_BOUND ? beta : score;
    }

    this.buffers(ply);
    const moves = this.moveBufs[ply];
    const gains = this.gainBufs[ply];
    const keys = this.keyBufs[ply];
    const n = board.genMoves(moves, gains);
    if (n === 0) return this.evaluate();
    const limit = Math.min(n, placing ? PLACE_BEAM : MOVE_BEAM);
    this.order(moves, gains, keys, n, first, ply, limit);

    const alphaStart = alpha;
    let best = -INFINITE;
    let bestMove = -1;
    for (let i = 0; i < n; i++) {
      // Past the most promising moves, keep looking only while everything so far loses:
      // a position is called lost only after every move has been tried.
      if (i >= limit) {
        if (best > -MATE_BOUND) break;
        if (i === limit) keys.subarray(0, n - limit).sort();
      }
      const index = keys[n - 1 - i] % MAX_MOVES;
      const move = moves[index];
      const quiet = gains[index] === 0;
      const reduction = this.classic || i === 0 ? 0 : this.reduction(move, quiet, first, depth, i, ply);
      board.make(move);
      const outcome = board.outcome();
      let score: number;
      if (outcome === WIN) score = MATE - ply - 1;
      else if (outcome === LOSS) score = -(MATE - ply - 1);
      else if (outcome === DRAW) score = 0;
      else if (i === 0) score = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
      else {
        // Later moves are first checked with a narrow window (and late ones less deeply),
        // and searched again if they surprise.
        score = -this.negamax(depth - 1 - reduction, -alpha - 1, -alpha, ply + 1);
        if (reduction > 0 && score > alpha) score = -this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1);
        if (score > alpha && score < beta) score = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
      }
      board.unmake();
      if (this.aborted) return 0;
      if (score > best) {
        best = score;
        bestMove = move;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) {
            if (!this.classic && quiet) this.rememberRefutation(moves, gains, keys, n, i, depth, ply);
            break;
          }
        }
      }
    }

    let stored = best;
    if (stored > MATE_BOUND) stored += ply;
    else if (stored < -MATE_BOUND) stored -= ply;
    this.tableLo[entry] = keyLo;
    this.tableHi[entry] = keyHi;
    this.tableScore[entry] = stored;
    this.tableMove[entry] = bestMove;
    this.tableInfo[entry] = (depth << 2) | (best <= alphaStart ? UPPER : best >= beta ? LOWER : EXACT);
    return best;
  }
}
