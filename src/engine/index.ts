// The engine as the rest of the game sees it: give it a position, get back a move
// and a score.

import type { GameState, Move } from '../game.ts';
import { EngineBoard } from './board.ts';
import { MATE, MATE_BOUND, Searcher } from './search.ts';
import type { SearchLimits, SearchResult } from './search.ts';
import { trainedWeights } from './trained.ts';

export interface EngineLimits {
  /** Thinking time in milliseconds. */
  timeMs?: number;
  /** How many turns ahead to look at most. */
  maxDepth?: number;
  /** How many of the best next moves to report, each with its own score (default 1). */
  lines?: number;
}

/** One of the best next moves, with the score of the position after it. */
export interface EngineLine {
  move: Move;
  /** As in EngineInfo: positive for red, negative for black. */
  score: number;
  mate: number | null;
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
  /** The best next moves for the player to move, best first. */
  lines: EngineLine[];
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

  /** Turns a score for the player to move into one that is positive when red is ahead. */
  const forRed = (score: number): { score: number; mate: number | null } => {
    let mate: number | null = null;
    if (score > MATE_BOUND) mate = redSign * Math.ceil((MATE - score) / 2);
    else if (score < -MATE_BOUND) mate = -redSign * Math.ceil((MATE + score) / 2);
    return { score: redSign * Math.max(-SCORE_LIMIT, Math.min(SCORE_LIMIT, score)), mate };
  };

  const describe = (result: SearchResult, done: boolean): EngineInfo => ({
    ...forRed(result.score),
    depth: result.depth,
    best: result.best < 0 ? null : board.toMove(result.best),
    lines: result.lines.map((line) => ({ move: board.toMove(line.move), ...forRed(line.score) })),
    done,
  });

  const searchLimits: SearchLimits = {
    timeMs: limits.timeMs,
    maxDepth: limits.maxDepth,
    lines: limits.lines,
  };
  const result = searcher.search(board, searchLimits, onInfo && ((r) => onInfo(describe(r, false))));
  const info = describe(result, true);
  onInfo?.(info);
  return info;
}
