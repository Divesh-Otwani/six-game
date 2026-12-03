// Trains the engine's scoring weights by self-play.
//
//   npm run train -- --hours 2
//
// Each round ("generation"): the engine plays games against itself, the weights are
// refitted to how those games turned out, and the new weights must clearly win a match
// against the old ones to replace them. Progress is saved after every generation, so the run
// can be stopped with Ctrl+C and continued later. The result is trained/weights.json,
// which `npm run build` builds into the game.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { FEATURE_NAMES, startingWeights, withCurrentFeatures } from '../src/engine/weights.ts';
import type { WeightsFile } from '../src/engine/weights.ts';
import { fitPhase } from './fit.ts';
import { distinctOpenings, matchScore, playOpenings } from './openings.ts';
import { Pool } from './pool.ts';
import { DEFAULT_PLAY, ROW, emptyStats } from './selfplay.ts';
import type { GameStats, PlayOptions } from './selfplay.ts';
import type { JobResult } from './worker.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const stateDir = `${root}training`;
const dataDir = `${stateDir}/data`;
const statePath = `${stateDir}/state.json`;
const weightsPath = `${root}trained/weights.json`;

/** The match that checks new weights is played in up to this many rounds of `--openings` each. */
const MATCH_ROUNDS = 4;
/**
 * New weights are accepted when their share of the points is this many standard errors
 * above half: about 1 chance in 100 for weights that are no better (a little more, since
 * the match is looked at after every round).
 */
const CONFIDENCE = 2.33;

interface Settings {
  minutes: number;
  workers: number;
  games: number;
  openings: number;
  placeDepth: number;
  moveDepth: number;
  /** The look-ahead in the match that checks new weights. */
  matchPlaceDepth: number;
  matchMoveDepth: number;
  /** Most recent positions kept for fitting. */
  window: number;
  fresh: boolean;
}

interface State {
  version: 1;
  generation: number;
  games: number;
  positions: number;
  accepted: number;
  best: WeightsFile;
}

function usage(): never {
  console.log(`Usage: npm run train -- [options]

  --hours N        how long to train (default 1); --minutes N also works
  --workers N      CPU cores to use (default: all but one)
  --games N        self-play games per generation (default 2000)
  --openings N     openings in each round of the match that checks new weights;
                   each is played twice, and up to ${MATCH_ROUNDS} rounds are played
                   (default 200)
  --place-depth N  turns of look-ahead while placing pieces (default 3)
  --move-depth N   turns of look-ahead while moving pieces (default 2)
  --match-place-depth N, --match-move-depth N
                   the same for the match that checks new weights (default 4
                   and 2: one turn further while placing, nearer to real play)
  --window N       recent positions used for fitting (default 1500000)
  --fresh          discard earlier training and start again`);
  process.exit(0);
}

function readSettings(): Settings {
  const settings: Settings = {
    minutes: 60,
    workers: Math.max(1, availableParallelism() - 1),
    games: 2000,
    openings: 200,
    placeDepth: 3,
    moveDepth: 2,
    matchPlaceDepth: 4,
    matchMoveDepth: 2,
    window: 1_500_000,
    fresh: false,
  };
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--help' || flag === '-h') usage();
    if (flag === '--fresh') {
      settings.fresh = true;
      continue;
    }
    const value = Number(args[++i]);
    if (!(value > 0)) throw new Error(`${flag} needs a positive number`);
    if (flag === '--hours') settings.minutes = value * 60;
    else if (flag === '--minutes') settings.minutes = value;
    else if (flag === '--workers') settings.workers = Math.floor(value);
    else if (flag === '--games') settings.games = Math.floor(value);
    else if (flag === '--openings') settings.openings = Math.floor(value);
    else if (flag === '--place-depth') settings.placeDepth = Math.floor(value);
    else if (flag === '--move-depth') settings.moveDepth = Math.floor(value);
    else if (flag === '--match-place-depth') settings.matchPlaceDepth = Math.floor(value);
    else if (flag === '--match-move-depth') settings.matchMoveDepth = Math.floor(value);
    else if (flag === '--window') settings.window = Math.floor(value);
    else throw new Error(`Unknown option ${flag} (try --help)`);
  }
  return settings;
}

const dataFile = (generation: number): string =>
  `${dataDir}/gen-${String(generation).padStart(6, '0')}.bin`;

function loadState(fresh: boolean): State {
  if (fresh) rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as State;
    const changed = state.best.features.join('\n') !== FEATURE_NAMES.join('\n');
    state.best = withCurrentFeatures(state.best);
    if (changed) {
      // Positions recorded before the change lack the new features, so they cannot be used.
      rmSync(dataDir, { recursive: true, force: true });
      mkdirSync(dataDir, { recursive: true });
      console.log('The scoring formula has changed: keeping the trained weights, with 0 for new features,');
      console.log('and recording positions afresh.\n');
    }
    return state;
  }
  return { version: 1, generation: 0, games: 0, positions: 0, accepted: 0, best: startingWeights() };
}

/** Loads the newest saved positions, up to `limit` of them, oldest first. */
function loadData(limit: number): Int16Array[] {
  const chunks: Int16Array[] = [];
  let rows = 0;
  for (const name of readdirSync(dataDir).sort().reverse()) {
    if (rows >= limit) {
      rmSync(`${dataDir}/${name}`);
      continue;
    }
    const bytes = readFileSync(`${dataDir}/${name}`);
    const chunk = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    chunks.unshift(chunk);
    rows += chunk.length / ROW;
  }
  return chunks;
}

const percent = (part: number, whole: number): string => `${((100 * part) / whole).toFixed(0)}%`;

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes}m` : `${(minutes / 60).toFixed(1)}h`;
}

async function main(): Promise<void> {
  const settings = readSettings();
  const state = loadState(settings.fresh);
  const chunks = loadData(settings.window);
  const options: PlayOptions = {
    ...DEFAULT_PLAY,
    placeDepth: settings.placeDepth,
    moveDepth: settings.moveDepth,
  };
  const matchOptions: PlayOptions = {
    ...DEFAULT_PLAY,
    placeDepth: settings.matchPlaceDepth,
    moveDepth: settings.matchMoveDepth,
  };
  const pool = new Pool(settings.workers);
  const started = Date.now();
  const deadline = started + settings.minutes * 60_000;
  let stopping = false;

  console.log(
    `Training for ${duration(settings.minutes * 60_000)} on ${settings.workers} cores, ` +
      (state.generation > 0
        ? `continuing after generation ${state.generation} (${state.games.toLocaleString()} games so far).`
        : 'starting from the hand-written weights.'),
  );
  console.log('Stop at any time with Ctrl+C; finished generations are kept.\n');
  process.on('SIGINT', () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log('\nStopping after this generation (Ctrl+C again to stop now)...');
  });

  while (!stopping && Date.now() < deadline) {
    const generationStart = Date.now();
    const generation = state.generation + 1;
    const seed = generation * 100_003;

    // 1. Self-play with the best weights so far.
    const batch = Math.max(1, Math.ceil(settings.games / (settings.workers * 4)));
    const jobs: Promise<JobResult>[] = [];
    for (let done = 0, i = 0; done < settings.games; done += batch, i++) {
      const games = Math.min(batch, settings.games - done);
      jobs.push(pool.run({ kind: 'selfplay', weights: state.best, games, seed: seed + i, options }));
    }
    const stats: GameStats = emptyStats();
    const parts: Int16Array[] = [];
    for (const result of await Promise.all(jobs)) {
      if (result.kind !== 'selfplay') continue;
      parts.push(result.rows);
      for (const key of Object.keys(stats) as (keyof GameStats)[]) stats[key] += result.stats[key];
    }
    const rows = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      rows.set(part, offset);
      offset += part.length;
    }
    writeFileSync(dataFile(generation), new Uint8Array(rows.buffer));
    chunks.push(rows);
    let kept = chunks.reduce((sum, chunk) => sum + chunk.length / ROW, 0);
    while (chunks.length > 1 && kept - chunks[0].length / ROW >= settings.window) {
      kept -= chunks.shift()!.length / ROW;
    }
    for (const name of readdirSync(dataDir).sort().slice(0, -chunks.length)) rmSync(`${dataDir}/${name}`);

    // 2. Refit the weights to the recorded positions.
    const fitOptions = { resultWeight: 0.7, ridge: 1e-4 };
    const placement = fitPhase(chunks, 0, state.best.placement, fitOptions);
    const movement = fitPhase(chunks, 1, state.best.movement, fitOptions);
    const candidate: WeightsFile = { ...state.best, placement: placement.weights, movement: movement.weights };
    const changed =
      candidate.placement.some((w, i) => w !== state.best.placement[i]) ||
      candidate.movement.some((w, i) => w !== state.best.movement[i]);

    // 3. The new weights replace the old only if a match shows them to be clearly better.
    //    The match is played in rounds; it stops as soon as the answer is clear either way.
    let verdict = 'no change';
    let accepted = false;
    if (changed) {
      const openings = distinctOpenings(settings.openings * MATCH_ROUNDS, seed + 50_000);
      const pairs: number[] = [];
      let score = matchScore([0]);
      for (let round = 0; round < MATCH_ROUNDS && !accepted; round++) {
        const batch = openings.slice(round * settings.openings, (round + 1) * settings.openings);
        pairs.push(...(await playOpenings(pool, candidate, state.best, batch, matchOptions, settings.workers * 4)));
        score = matchScore(pairs);
        accepted = score.share - CONFIDENCE * score.error > 0.5;
        // Level or behind after a round: not worth more games.
        if (score.share <= 0.5) break;
      }
      verdict =
        `match ${(100 * score.share).toFixed(1)}% ±${(100 * CONFIDENCE * score.error).toFixed(1)} ` +
        `over ${score.games} games -> ${accepted ? 'accepted' : 'rejected'}`;
    }

    state.generation = generation;
    state.games += stats.games;
    state.positions += rows.length / ROW;
    if (accepted) {
      state.accepted++;
      state.best = candidate;
    }
    state.best = {
      ...state.best,
      trainedAt: new Date().toISOString(),
      generations: state.generation,
      games: state.games,
      positions: state.positions,
      features: FEATURE_NAMES,
    };
    writeFileSync(statePath, JSON.stringify(state));
    writeFileSync(weightsPath, `${JSON.stringify(state.best, null, 2)}\n`);

    const loss = Number.isNaN(placement.lossAfter)
      ? ''
      : ` | fit ${placement.lossBefore.toFixed(4)} -> ${placement.lossAfter.toFixed(4)}`;
    console.log(
      `gen ${String(generation).padStart(4)} | ${stats.games} games: red ${percent(stats.redWins, stats.games)}, ` +
        `black ${percent(stats.blackWins, stats.games)}, draw ${percent(stats.draws, stats.games)}, ` +
        `${percent(stats.movingGames, stats.games)} reach the moving phase` +
        ` | ${(rows.length / ROW).toLocaleString()} positions${loss} | ${verdict}` +
        ` | ${duration(Date.now() - generationStart)}, ${duration(Date.now() - started)} so far`,
    );
  }

  await pool.close();
  console.log(
    `\nDone: ${state.generation} generations, ${state.games.toLocaleString()} games, ` +
      `${state.accepted} improvements accepted.\nWeights saved to trained/weights.json. ` +
      'Run "npm run build" to put them into the game.',
  );
}

await main();
