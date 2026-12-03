// The engine as the rest of the game sees it: give it a position, get back a move
// and a score.

import type { GameState, Move } from '../game.ts';
import { EngineBoard } from './board.ts';
import { MATE, MATE_BOUND, Searcher } from './search.ts';
import type { SearchResult } from './search.ts';
import { classicWeights, trainedWeights } from './trained.ts';

export interface EngineLimits {
  /** Thinking time in milliseconds. */
  timeMs?: number;
  /** How many turns ahead to look at most. */
  maxDepth?: number;
  /** How many of the best next moves to report, each with its own score (default 1). */
  lines?: number;
  /** Look for forced wins before the usual search, as analysis does (see forcing.ts). */
  forcing?: boolean;
  /** The weights that score positions: trained (the default) or classic, as Easy and Medium use. */
  weights?: 'trained' | 'classic';
  /** The search: modern (the default) or classic, as Easy and Medium use (see search.ts). */
  search?: 'modern' | 'classic';
  /**
   * Forget the positions remembered from earlier requests first, so that the result
   * depends only on the position and these limits.
   */
  fresh?: boolean;
  /** Search only a share of the first moves, for one of several threads (see parallel.ts). */
  share?: { part: number; parts: number };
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

/** One searcher for each kind asked for, kept between requests so that it remembers positions. */
const searchers = new Map<string, Searcher>();

/** The searcher with the weights and search `limits` ask for. */
export function searcherFor(limits: EngineLimits): Searcher {
  const weights = limits.weights ?? 'trained';
  const search = limits.search ?? 'modern';
  const kind = `${weights} ${search}`;
  let searcher = searchers.get(kind);
  if (!searcher) {
    searcher = new Searcher(weights === 'classic' ? classicWeights : trainedWeights, {
      classic: search === 'classic',
    });
    searchers.set(kind, searcher);
  }
  return searcher;
}

export function think(
  state: GameState,
  limits: EngineLimits,
  onInfo?: (info: EngineInfo) => void,
): EngineInfo {
  const searcher = searcherFor(limits);
  if (limits.fresh) searcher.clear();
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

  const result = searcher.search(board, limits, onInfo && ((r) => onInfo(describe(r, false))));
  const info = describe(result, true);
  onInfo?.(info);
  return info;
}
