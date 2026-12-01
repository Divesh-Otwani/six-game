// Games the engine plays against itself: training games that record positions, and
// match games that compare two sets of weights.

import { DRAW, EngineBoard, LOSS, MAX_MOVES, NONE, WIN } from '../src/engine/board.ts';
import { MATE_BOUND, Searcher } from '../src/engine/search.ts';
import type { SearchResult } from '../src/engine/search.ts';
import { FEATURE_COUNT, extractFeatures } from '../src/engine/weights.ts';

/**
 * Numbers stored per recorded position: the feature counts (all but the constant term,
 * which is always 1), the phase, the result and the search's score.
 */
const COUNTS = FEATURE_COUNT - 1;
export const ROW = COUNTS + 3;
export const ROW_PHASE = COUNTS;
/** 0 = the player to move lost, 1 = draw, 2 = won. */
export const ROW_RESULT = COUNTS + 1;
/** The search's estimate of the player to move's winning chance, times 10000. */
export const ROW_SCORE = COUNTS + 2;

export interface PlayOptions {
  /** How many turns ahead to search while pieces are being placed, and while moving. */
  placeDepth: number;
  moveDepth: number;
  /** A training game starts with between these many random moves. */
  randomMin: number;
  randomMax: number;
  /** Moves scoring within `margin` of the best are chosen at random, favouring the best. */
  margin: number;
  temperature: number;
  /** A game still going after this many moves of the moving phase is called a draw. */
  maxMovingTurns: number;
  /** In match games: think for this long a move instead of a set number of turns ahead. */
  timeMs?: number;
}

export const DEFAULT_PLAY: PlayOptions = {
  placeDepth: 2,
  moveDepth: 1,
  randomMin: 2,
  randomMax: 8,
  margin: 150,
  temperature: 60,
  maxMovingTurns: 60,
};

export function seededRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GameStats {
  games: number;
  redWins: number;
  blackWins: number;
  draws: number;
  turns: number;
  /** Games that reached the moving phase. */
  movingGames: number;
}

export const emptyStats = (): GameStats => ({
  games: 0,
  redWins: 0,
  blackWins: 0,
  draws: 0,
  turns: 0,
  movingGames: 0,
});

const moveBuf = new Float64Array(MAX_MOVES);
const gainBuf = new Int8Array(MAX_MOVES);
const features = new Int16Array(FEATURE_COUNT);

function randomMove(board: EngineBoard, rand: () => number): number {
  const n = board.genMoves(moveBuf, gainBuf);
  return moveBuf[Math.floor(rand() * n)];
}

const depthFor = (board: EngineBoard, options: PlayOptions): number =>
  board.placing ? options.placeDepth : options.moveDepth;

/** The winner (0 red, 1 black) or -1 for a draw, once the move just made ends the game. */
function winnerAfterMove(board: EngineBoard, outcome: number): number {
  const mover = 1 - board.stm;
  return outcome === WIN ? mover : outcome === LOSS ? 1 - mover : -1;
}

/**
 * After a search with `scoreMargin` set: one of the moves within `options.margin` of the
 * best, chosen at random and favouring the best, so that games differ from each other.
 */
export function pickNearBest(
  searcher: Searcher,
  result: SearchResult,
  rand: () => number,
  options: PlayOptions,
): number {
  if (result.score >= MATE_BOUND || searcher.rootCount <= 1) return result.best;
  const floor = result.score - options.margin;
  let total = 0;
  for (let i = 0; i < searcher.rootCount; i++) {
    const score = searcher.rootScores[i];
    if (score > floor) total += Math.exp((score - result.score) / options.temperature);
  }
  let pick = rand() * total;
  for (let i = 0; i < searcher.rootCount; i++) {
    const score = searcher.rootScores[i];
    if (score <= floor) continue;
    pick -= Math.exp((score - result.score) / options.temperature);
    if (pick <= 0) return searcher.rootMoves[i];
  }
  return result.best;
}

/**
 * Plays one training game and appends a row for each quiet position to `rows`.
 * Returns the winner (0 red, 1 black, -1 draw).
 */
export function playTrainingGame(
  searcher: Searcher,
  board: EngineBoard,
  rand: () => number,
  options: PlayOptions,
  rows: number[],
  stats: GameStats,
): number {
  board.reset();
  const randomTurns =
    options.randomMin + Math.floor(rand() * (options.randomMax - options.randomMin + 1));
  const firstRow = rows.length;
  const movers: number[] = [];
  let winner = -1;
  let movingTurns = 0;
  let turns = 0;

  for (;;) {
    let move: number;
    if (turns < randomTurns) {
      move = randomMove(board, rand);
    } else {
      const placing = board.placing;
      const result = searcher.search(board, {
        maxDepth: depthFor(board, options),
        scoreMargin: options.margin,
      });
      // Only positions the scoring function is actually asked about are recorded:
      // while placing, the search settles anything involving an immediate threat itself.
      if (!placing || board.threatCells[0] + board.threatCells[1] === 0) {
        extractFeatures(board, features);
        for (let i = 0; i < COUNTS; i++) rows.push(features[i]);
        const clamped = Math.max(-2000, Math.min(2000, result.score));
        rows.push(placing ? 0 : 1, 1, Math.round(10000 / (1 + Math.exp(-clamped / 100))));
        movers.push(board.stm);
      }
      move = pickNearBest(searcher, result, rand, options);
    }

    if (!board.placing) movingTurns++;
    board.make(move);
    turns++;
    const outcome = board.outcome();
    if (outcome !== NONE) {
      winner = outcome === DRAW ? -1 : winnerAfterMove(board, outcome);
      break;
    }
    if (movingTurns >= options.maxMovingTurns) break;
  }

  for (let i = 0; i < movers.length; i++) {
    rows[firstRow + i * ROW + ROW_RESULT] = winner < 0 ? 1 : winner === movers[i] ? 2 : 0;
  }
  stats.games++;
  stats.turns += turns;
  if (winner === 0) stats.redWins++;
  else if (winner === 1) stats.blackWins++;
  else stats.draws++;
  if (movingTurns > 0) stats.movingGames++;
  return winner;
}

/**
 * Plays one game between two engines from a random opening. `first` (0 or 1) says which
 * engine plays red. Returns 1 if engine 0 won, 0 if engine 1 won, 0.5 for a draw.
 */
export function playMatchGame(
  engines: [Searcher, Searcher],
  first: number,
  board: EngineBoard,
  openingSeed: number,
  openingTurns: number,
  options: PlayOptions,
): number {
  board.reset();
  const rand = seededRandom(openingSeed);
  let movingTurns = 0;
  for (let turns = 0; ; turns++) {
    let move: number;
    if (turns < openingTurns) {
      move = randomMove(board, rand);
    } else {
      const engine = engines[board.stm === 0 ? first : 1 - first];
      const limits = options.timeMs ? { timeMs: options.timeMs } : { maxDepth: depthFor(board, options) };
      move = engine.search(board, limits).best;
    }
    if (!board.placing) movingTurns++;
    board.make(move);
    const outcome = board.outcome();
    if (outcome !== NONE) {
      if (outcome === DRAW) return 0.5;
      const winner = winnerAfterMove(board, outcome);
      return (winner === 0 ? first : 1 - first) === 0 ? 1 : 0;
    }
    if (movingTurns >= options.maxMovingTurns) return 0.5;
  }
}
