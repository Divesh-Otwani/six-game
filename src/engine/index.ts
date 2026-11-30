// The engine as the rest of the game sees it: give it a position, get back a move
// and a score.

import type { GameState, Move } from '../game.ts';
import { EngineBoard } from './board.ts';
import { MATE, MATE_BOUND, Searcher } from './search.ts';
import type { SearchLimits } from './search.ts';
import { trainedWeights } from './trained.ts';

export interface EngineLimits {
  /** Thinking time in milliseconds. */
  timeMs?: number;
  /** How many turns ahead to look at most. */
  maxDepth?: number;
}

export interface EngineInfo {
  /**
   * Who is ahead, in hundredths: positive for red, negative for black.
   * 100 means odds of roughly e : 1 (about a 73% chance) of winning.
   */
  score: number;
  /**
   * Set when a win can be forced: the number of the winner's own moves it takes,
   * positive if red wins and negative if black wins.
   */
  mate: number | null;
  /** How many turns ahead the search looked. */
  depth: number;
  /** The move the engine would play, or null if there is none. */
  best: Move | null;
  /** False for progress reports while the engine is still thinking. */
  done: boolean;
}

export const SCORE_LIMIT = 9999;

let searcher: Searcher | null = null;

export function think(
  state: GameState,
  limits: EngineLimits,
  onInfo?: (info: EngineInfo) => void,
): EngineInfo {
  searcher ??= new Searcher(trainedWeights);
  const board = EngineBoard.fromState(state);
  const redSign = state.turn === 'red' ? 1 : -1;

  const describe = (score: number, depth: number, best: number, done: boolean): EngineInfo => {
    let mate: number | null = null;
    if (score > MATE_BOUND) mate = redSign * Math.ceil((MATE - score) / 2);
    else if (score < -MATE_BOUND) mate = -redSign * Math.ceil((MATE + score) / 2);
    const clamped = Math.max(-SCORE_LIMIT, Math.min(SCORE_LIMIT, score));
    return {
      score: redSign * clamped,
      mate,
      depth,
      best: best < 0 ? null : board.toMove(best),
      done,
    };
  };

  const searchLimits: SearchLimits = { timeMs: limits.timeMs, maxDepth: limits.maxDepth };
  const result = searcher.search(
    board,
    searchLimits,
    onInfo && ((r) => onInfo(describe(r.score, r.depth, r.best, false))),
  );
  const info = describe(result.score, result.depth, result.best, true);
  onInfo?.(info);
  return info;
}
