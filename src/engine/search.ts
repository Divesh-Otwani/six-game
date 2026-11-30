// Look-ahead search: tries moves, the replies to them, and so on, and scores the
// positions it reaches with the trained weights. (Alpha-beta search with iterative
// deepening and a transposition table, as in classical chess engines.)

import { CELLS, DRAW, EngineBoard, LOSS, MAX_MOVES, WIN } from './board.ts';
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

const ORDER_LIMIT = 1_500_000;
const ORDER_FIRST = 1_900_000;
const ORDER_BIAS = 2_000_000;
const CAPTURE_BONUS = 400;

const TABLE_SIZE = 1 << 18;
const TABLE_MASK = TABLE_SIZE - 1;
const EXACT = 1;
const LOWER = 2;
const UPPER = 3;
const SIDE_LO = 0x2545f491;
const SIDE_HI = 0x6a09e667;
const MOVING_LO = 0x3c6ef372;
const MOVING_HI = 0x1f83d9ab;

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
  private board!: EngineBoard;
  private nodes = 0;
  private aborted = false;
  private canAbort = false;
  private deadline = Infinity;
  private nodeLimit = Infinity;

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

  /** The legal first moves of the last search and their scores at the final depth. */
  readonly rootMoves = new Float64Array(MAX_MOVES);
  readonly rootScores = new Int32Array(MAX_MOVES);
  rootCount = 0;
  private readonly rootGain = new Int8Array(MAX_MOVES);
  private readonly rootKeys = new Float64Array(MAX_MOVES);
  private readonly rootOrder = new Int32Array(MAX_MOVES);

  constructor(weights: Weights) {
    this.weights = weights;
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
    this.deadline = limits.timeMs === undefined ? Infinity : performance.now() + limits.timeMs;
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
    this.order(moves, this.rootGain, this.rootKeys, n, -1);
    for (let i = 0; i < n; i++) {
      order[i] = this.rootKeys[n - 1 - i] % MAX_MOVES;
      scores[order[i]] = -INFINITE;
    }

    for (let depth = 1; depth <= maxDepth; depth++) {
      // The first pass always finishes, so there is always a move to play.
      this.canAbort = depth > 1;
      let best = -INFINITE;
      let bestIndex = -1;
      /** The best scores of this pass, highest first; at most `lineCount` of them. */
      const top: number[] = [];
      for (let k = 0; k < n; k++) {
        const index = order[k];
        board.make(moves[index]);
        const outcome = board.outcome();
        let score: number;
        if (outcome === WIN) score = MATE - 1;
        else if (outcome === LOSS) score = -(MATE - 1);
        else if (outcome === DRAW) score = 0;
        else {
          // A move needs an exact score only if it can still enter the ranked lines
          // (or, in training, come within the margin of the best).
          let floor = -INFINITE;
          if (best > -INFINITE) {
            const lowestRanked = top.length < lineCount ? -INFINITE : top[lineCount - 1];
            floor = Math.min(lowestRanked, best - margin);
          }
          score = -this.negamax(depth - 1, -INFINITE, -floor, 1);
        }
        board.unmake();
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
      order.subarray(0, n).sort((a, b) => scores[b] - scores[a] || a - b);
      result.lines = [{ move: result.best, score: best }];
      for (let k = 0; k < n && result.lines.length < lineCount; k++) {
        if (order[k] !== bestIndex) result.lines.push({ move: moves[order[k]], score: scores[order[k]] });
      }
      onIteration?.(result);
      if (this.aborted || Math.abs(best) > MATE_BOUND) break;
    }
    result.nodes = this.nodes;
    return result;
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

  /** Sorts moves so that the most promising come last in `keys` (as score * MAX_MOVES + index). */
  private order(
    moves: Float64Array,
    gains: Int8Array,
    keys: Float64Array,
    n: number,
    first: number,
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
      if (score > ORDER_LIMIT && move !== first) score = ORDER_LIMIT;
      else if (score < -ORDER_LIMIT) score = -ORDER_LIMIT;
      keys[i] = (score + ORDER_BIAS) * MAX_MOVES + i;
    }
    keys.subarray(0, n).sort();
  }

  /** In the moving phase: can the player to move complete a shape right now? */
  private canWinNow(ply: number): boolean {
    const board = this.board;
    this.buffers(ply);
    const moves = this.moveBufs[ply];
    const n = board.genMoves(moves, this.gainBufs[ply]);
    const threats = board.stm * CELLS;
    for (let i = 0; i < n; i++) {
      const to = Math.floor(moves[i] / CELLS) % CELLS;
      if (board.threatAt[threats + to] === 0) continue;
      board.make(moves[i]);
      const won = board.outcome() === WIN;
      board.unmake();
      if (won) return true;
    }
    return false;
  }

  private negamax(depth: number, alpha: number, beta: number, ply: number): number {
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
      if (!placing && board.threatCells[me] > 0 && this.canWinNow(ply)) return MATE - ply - 1;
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

    this.buffers(ply);
    const moves = this.moveBufs[ply];
    const keys = this.keyBufs[ply];
    const n = board.genMoves(moves, this.gainBufs[ply]);
    if (n === 0) return this.evaluate();
    this.order(moves, this.gainBufs[ply], keys, n, first);

    const limit = Math.min(n, placing ? PLACE_BEAM : MOVE_BEAM);
    const alphaStart = alpha;
    let best = -INFINITE;
    let bestMove = -1;
    for (let i = 0; i < n; i++) {
      // Past the most promising moves, keep looking only while everything so far loses:
      // a position is called lost only after every move has been tried.
      if (i >= limit && best > -MATE_BOUND) break;
      const move = moves[keys[n - 1 - i] % MAX_MOVES];
      board.make(move);
      const outcome = board.outcome();
      let score: number;
      if (outcome === WIN) score = MATE - ply - 1;
      else if (outcome === LOSS) score = -(MATE - ply - 1);
      else if (outcome === DRAW) score = 0;
      else if (i === 0) score = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
      else {
        // Later moves are first checked with a narrow window, and re-searched if they surprise.
        score = -this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1);
        if (score > alpha && score < beta) {
          score = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
        }
      }
      board.unmake();
      if (this.aborted) return 0;
      if (score > best) {
        best = score;
        bestMove = move;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) break;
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
