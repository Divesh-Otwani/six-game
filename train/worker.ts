// A worker thread: plays the games it is sent and reports back.

import { parentPort } from 'node:worker_threads';
import { EngineBoard } from '../src/engine/board.ts';
import { Searcher } from '../src/engine/search.ts';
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
    };

export type JobResult =
  | { kind: 'selfplay'; rows: Int16Array; stats: GameStats }
  | { kind: 'match'; games: number; points: number };

const board = EngineBoard.empty();
const searchers: Searcher[] = [];

function searcherFor(index: number, file: WeightsFile): Searcher {
  const weights = toWeights(file);
  if (searchers[index]) searchers[index].setWeights(weights);
  else searchers[index] = new Searcher(weights);
  return searchers[index];
}

function run(job: Job): JobResult {
  if (job.kind === 'selfplay') {
    const searcher = searcherFor(0, job.weights);
    const rand = seededRandom(job.seed);
    const rows: number[] = [];
    const stats = emptyStats();
    for (let game = 0; game < job.games; game++) {
      playTrainingGame(searcher, board, rand, job.options, rows, stats);
    }
    return { kind: 'selfplay', rows: Int16Array.from(rows), stats };
  }
  const engines: [Searcher, Searcher] = [searcherFor(0, job.candidate), searcherFor(1, job.best)];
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
