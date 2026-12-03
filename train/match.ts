// Plays a match between two sets of weights and reports the score.
//
//   npm run match                      trained weights against the hand-written ones
//   npm run match -- a.json b.json     any two weights files
//
// Options: --openings N (default 200; each is played twice), --place-depth N,
// --move-depth N, --ms N (think N milliseconds a move instead, which also counts how fast
// each set of weights lets the search go), --workers N.

import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { startingWeights, toWeights } from '../src/engine/weights.ts';
import type { WeightsFile } from '../src/engine/weights.ts';
import { DEFAULT_PLAY } from './selfplay.ts';
import { distinctOpenings, matchScore, playOpenings } from './openings.ts';
import { Pool } from './pool.ts';

const files: string[] = [];
const numbers = {
  openings: 200,
  'place-depth': 3,
  'move-depth': 2,
  ms: 0,
  workers: Math.max(1, availableParallelism() - 1),
};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const name = args[i].replace(/^--/, '');
  if (!args[i].startsWith('--')) files.push(args[i]);
  else if (name in numbers) numbers[name as keyof typeof numbers] = Math.floor(Number(args[++i]));
  else throw new Error(`Unknown option ${args[i]}`);
}

const read = (path: string): WeightsFile => {
  const file = JSON.parse(readFileSync(path, 'utf8')) as WeightsFile;
  toWeights(file);
  return file;
};
const trainedPath = new URL('../trained/weights.json', import.meta.url);
const first = files[0] ? read(files[0]) : read(trainedPath.pathname);
const second = files[1] ? read(files[1]) : startingWeights();
const names = [files[0] ?? 'trained/weights.json', files[1] ?? 'hand-written weights'];

const options = {
  ...DEFAULT_PLAY,
  placeDepth: numbers['place-depth'],
  moveDepth: numbers['move-depth'],
  timeMs: numbers.ms || undefined,
};
// Timed games need a core each, so then there are no more jobs than workers.
const pool = new Pool(numbers.workers);
const openings = distinctOpenings(numbers.openings, 900_000);
const pairs = await playOpenings(pool, first, second, openings, options, numbers.workers * (options.timeMs ? 1 : 4));
await pool.close();
const { games, share, error } = matchScore(pairs);
const thinking = options.timeMs
  ? `thinking ${options.timeMs} ms a move`
  : `looking ${options.placeDepth} turns ahead while placing and ${options.moveDepth} while moving`;
console.log(
  `${names[0]} scored ${(100 * share).toFixed(1)}% against ${names[1]} ` +
    `over ${games} games (give or take ${(100 * 1.96 * error).toFixed(1)}%), ${thinking}.`,
);
