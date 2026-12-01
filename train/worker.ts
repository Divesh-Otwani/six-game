// A worker thread: plays the games it is sent and reports back.

import { parentPort } from 'node:worker_threads';
import { DRAW, EngineBoard, NONE, WIN } from '../src/engine/board.ts';
import { searcherFor, think } from '../src/engine/index.ts';
import type { EngineInfo, EngineLimits } from '../src/engine/index.ts';
import { replay } from '../src/game.ts';
import type { Move, Player } from '../src/game.ts';
import { MATE, Searcher } from '../src/engine/search.ts';
import { toWeights } from '../src/engine/weights.ts';
import type { WeightsFile } from '../src/engine/weights.ts';
import { emptyStats, playMatchGame, playTrainingGame, seededRandom } from './selfplay.ts';
import type { GameStats, PlayOptions } from './selfplay.ts';

export type Job =
  | { kind: 'selfplay'; weights: WeightsFile; games: number; seed: number; options: PlayOptions }
  | {
      kind: 'match';
      candidate: WeightsFile;
      best: WeightsFile;
      /** Each opening is played twice, once with each engine as red. */
      openings: number;
      openingTurns: number;
      seed: number;
      options: PlayOptions;
    }
  /** Each of two players' move in a position, given as the moves that lead to it. */
  | { kind: 'decide'; position: number[]; players: [EngineLimits, EngineLimits] }
  /** How good each candidate move is in a position, judged by a long search. */
  | { kind: 'judge'; position: number[]; candidates: number[]; timeMs: number }
  /** The engine's reports on a game position, as a thread of the page would send them. */
  | { kind: 'think'; firstPlayer: Player; moves: readonly Move[]; limits: EngineLimits };

/** The two players' moves in one position, and how long each took to choose. */
export interface Decision {
  moves: [number, number];
  ms: [number, number];
}

export type JobResult =
  | { kind: 'selfplay'; rows: Int16Array; stats: GameStats }
  | { kind: 'match'; games: number; points: number }
  | { kind: 'decide'; decision: Decision }
  /** For each candidate, the score for the player who made it. */
  | { kind: 'judge'; scores: number[] }
  | { kind: 'think'; reports: EngineInfo[] };

const board = EngineBoard.empty();
const searchers: Searcher[] = [];

/** Searcher number `index` for training and matches, set to the weights in `file`. */
function searcherWith(index: number, file: WeightsFile): Searcher {
  const weights = toWeights(file);
  if (searchers[index]) searchers[index].setWeights(weights);
  else searchers[index] = new Searcher(weights);
  return searchers[index];
}

function setUp(position: readonly number[]): void {
  board.reset();
  for (const move of position) board.make(move);
}

/** For `npm run compare`: each level's move, searched as in the game but starting afresh. */
function decide(position: number[], players: [EngineLimits, EngineLimits]): Decision {
  const choices = players.map((limits) => {
    setUp(position);
    const searcher = searcherFor(limits);
    searcher.clear();
    const started = performance.now();
    const move = searcher.search(board, limits).best;
    return { move, ms: performance.now() - started };
  });
  return { moves: [choices[0].move, choices[1].move], ms: [choices[0].ms, choices[1].ms] };
}

/** For `npm run compare`'s referee: the score of each candidate move, as analysis sees it. */
function judge(position: number[], candidates: number[], timeMs: number): number[] {
  const limits = { timeMs, forcing: true };
  const searcher = searcherFor(limits);
  return candidates.map((move) => {
    setUp(position);
    board.make(move);
    const outcome = board.outcome();
    if (outcome !== NONE) return outcome === WIN ? MATE : outcome === DRAW ? 0 : -MATE;
    searcher.clear();
    return -searcher.search(board, limits).score;
  });
}

function run(job: Job): JobResult {
  if (job.kind === 'decide') return { kind: 'decide', decision: decide(job.position, job.players) };
  if (job.kind === 'judge') return { kind: 'judge', scores: judge(job.position, job.candidates, job.timeMs) };
  if (job.kind === 'think') {
    const reports: EngineInfo[] = [];
    think(replay(job.firstPlayer, job.moves), job.limits, (info) => reports.push(info));
    return { kind: 'think', reports };
  }
  if (job.kind === 'selfplay') {
    const searcher = searcherWith(0, job.weights);
    const rand = seededRandom(job.seed);
    const rows: number[] = [];
    const stats = emptyStats();
    for (let game = 0; game < job.games; game++) {
      playTrainingGame(searcher, board, rand, job.options, rows, stats);
    }
    return { kind: 'selfplay', rows: Int16Array.from(rows), stats };
  }
  const engines: [Searcher, Searcher] = [searcherWith(0, job.candidate), searcherWith(1, job.best)];
  let points = 0;
  for (let opening = 0; opening < job.openings; opening++) {
    for (let first = 0; first < 2; first++) {
      engines[0].clear();
      engines[1].clear();
      points += playMatchGame(engines, first, board, job.seed + opening, job.openingTurns, job.options);
    }
  }
  return { kind: 'match', games: job.openings * 2, points };
}

parentPort!.on('message', (job: Job) => {
  const result = run(job);
  parentPort!.postMessage(result, result.kind === 'selfplay' ? [result.rows.buffer as ArrayBuffer] : []);
});
