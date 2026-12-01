// Plays timed games between two set-ups of Hard's engine (both with the trained weights),
// to measure changes to the search:
//
//   npm run duel -- modern classic      the modern search against the classic one
//   npm run duel -- modern:4 modern     the modern search on four threads against one
//
// A set-up is `modern` or `classic`, with `:N` for N threads. Options: --ms N (thinking
// time a move, default 1000), --openings N (default 50; each opening, four random moves,
// is played twice with the colours swapped), --workers N (threads to use in all; default
// all cores but one, though timed games are fairest when every thread has a fast core to
// itself), --seed N.

import { availableParallelism } from 'node:os';
import type { EngineInfo, EngineLimits } from '../src/engine/index.ts';
import { combine, shareOf } from '../src/engine/parallel.ts';
import { applyMove, createGame, phaseOf, placementTargets } from '../src/game.ts';
import type { GameState } from '../src/game.ts';
import { Pool } from './pool.ts';
import { DEFAULT_PLAY, seededRandom } from './selfplay.ts';

const OPENING_MOVES = 4;

interface Setup {
  name: string;
  search: 'modern' | 'classic';
  threads: number;
}

interface GameRecord {
  /** 1 if the first set-up won, 0 if it lost, 0.5 for a draw. */
  points: number;
  firstIsRed: boolean;
  moves: number;
}

const settings = { ms: 1000, openings: 50, workers: Math.max(1, availableParallelism() - 1), seed: 1 };
const setups: Setup[] = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const name = args[i].replace(/^--/, '');
  if (name in settings) {
    settings[name as keyof typeof settings] = Math.floor(Number(args[++i]));
    continue;
  }
  const [search, threads = '1'] = args[i].split(':');
  if ((search !== 'modern' && search !== 'classic') || !(Number(threads) >= 1)) {
    throw new Error(`Unknown set-up or option ${args[i]}: use modern or classic, with :N for N threads.`);
  }
  setups.push({ name: args[i], search, threads: Math.floor(Number(threads)) });
}
if (setups.length !== 2) throw new Error('Name two set-ups, such as: npm run duel -- modern classic');

const pool = new Pool(settings.workers);
/** Look-ahead reached by each set-up, while placing and while moving. */
const depths = setups.map(() => ({ placement: [] as number[], movement: [] as number[] }));

/** The move `setup` chooses, its threads each searching a share of the moves. */
async function choose(setup: Setup, state: GameState): Promise<EngineInfo> {
  const limits: EngineLimits = { timeMs: settings.ms, search: setup.search };
  const results = await Promise.all(
    Array.from({ length: setup.threads }, (_, part) =>
      pool.run({
        kind: 'think',
        firstPlayer: state.firstPlayer,
        moves: state.moves,
        limits: shareOf(limits, part, setup.threads),
      }),
    ),
  );
  const info = combine(results.map((result) => (result.kind === 'think' ? result.reports : [])), state.turn, 1);
  if (!info?.best) throw new Error('The engine found no move.');
  return info;
}

async function playGame(opening: number, firstIsRed: boolean): Promise<GameRecord> {
  const rand = seededRandom(settings.seed * 100_003 + opening);
  let state = createGame('red');
  for (let i = 0; i < OPENING_MOVES; i++) {
    const targets = placementTargets(state);
    state = applyMove(state, { type: 'place', to: targets[Math.floor(rand() * targets.length)] });
  }
  for (let movingTurns = 0; !state.result && movingTurns < DEFAULT_PLAY.maxMovingTurns; ) {
    const player = (state.turn === 'red') === firstIsRed ? 0 : 1;
    const phase = phaseOf(state);
    const info = await choose(setups[player], state);
    depths[player][phase].push(info.depth);
    if (phase === 'movement') movingTurns++;
    state = applyMove(state, info.best!);
  }
  const result = state.result;
  const firstColour = firstIsRed ? 'red' : 'black';
  const points = !result || result.kind === 'draw' ? 0.5 : result.winner === firstColour ? 1 : 0;
  return { points, firstIsRed, moves: state.moves.length };
}

// Run as many games at once as there are threads for, each opening with both colours.
const started = performance.now();
const games = Array.from({ length: settings.openings * 2 }, (_, i) => ({
  opening: i >> 1,
  firstIsRed: i % 2 === 0,
}));
const atOnce = Math.max(1, Math.floor(settings.workers / Math.max(...setups.map((setup) => setup.threads))));
const records: GameRecord[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    while (next < games.length) {
      const { opening, firstIsRed } = games[next++];
      records.push(await playGame(opening, firstIsRed));
      if (process.stdout.isTTY) process.stdout.write(`\rGames played: ${records.length} of ${games.length}`);
    }
  }),
);
if (process.stdout.isTTY) process.stdout.write('\n');
await pool.close();

const points = records.reduce((sum, record) => sum + record.points, 0);
const share = points / records.length;
const margin = 1.96 * Math.sqrt((share * (1 - share)) / records.length);
const asColour = (red: boolean) => {
  const played = records.filter((record) => record.firstIsRed === red);
  return `${played.reduce((sum, record) => sum + record.points, 0)} of ${played.length}`;
};
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN);
const [a, b] = setups;
console.log(
  `${a.name} scored ${(100 * share).toFixed(1)}% against ${b.name} over ${records.length} games ` +
    `(give or take ${(100 * margin).toFixed(1)}%), thinking ${settings.ms} ms a move.`,
);
const draws = records.filter((record) => record.points === 0.5).length;
console.log(`  as red ${asColour(true)}, as black ${asColour(false)}; draws ${draws}`);
for (const [i, setup] of setups.entries()) {
  console.log(
    `  ${setup.name} looked ${mean(depths[i].placement).toFixed(1)} turns ahead while placing and ` +
      `${mean(depths[i].movement).toFixed(1)} while moving, on average`,
  );
}
const minutes = (performance.now() - started) / 60_000;
console.log(`  ${mean(records.map((r) => r.moves)).toFixed(0)} moves a game; took ${minutes.toFixed(1)} minutes.`);
