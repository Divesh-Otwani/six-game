// Compares two of the computer's levels move by move. In positions from games started at
// even openings, each level chooses its move, thinking as it does in the game; where they
// disagree, a longer search (the referee) judges which move is better.
//
//   npm run compare -- h m
//
// Levels: e, m, h (or easy, medium, hard). Options: --positions N (default 300),
// --referee-ms N (default 10000), --seed N, --workers N. The positions where the levels
// disagree are saved in comparisons/, to open with "Analyze saved game".

import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EngineBoard, NONE } from '../src/engine/board.ts';
import { MATE_BOUND, Searcher } from '../src/engine/search.ts';
import { trainedWeights } from '../src/engine/trained.ts';
import { applyMove, createGame } from '../src/game.ts';
import type { GameState, Move } from '../src/game.ts';
import { hexKey } from '../src/hex.ts';
import { LEVEL_LIMITS } from '../src/levels.ts';
import { isLevel, saveFileName, serializeGame } from '../src/save.ts';
import type { Level } from '../src/save.ts';
import { Pool } from './pool.ts';
import { DEFAULT_PLAY, pickNearBest, seededRandom } from './selfplay.ts';
import type { Job, JobResult } from './worker.ts';

const SHORT_NAMES: Record<string, Level> = { e: 'easy', m: 'medium', h: 'hard' };
const TITLES: Record<Level, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/**
 * The openings the engine scores as most nearly even. Every distinct position after five
 * moves was scored, and these came closest to 0.0; black is to move in each.
 */
const OPENINGS: readonly (readonly [q: number, r: number])[][] = [
  [[0, 0], [1, 0], [2, -1], [3, -2], [1, 1]],
  [[0, 0], [1, 0], [2, 0], [1, -1], [0, 1]],
  [[0, 0], [1, 0], [2, 0], [2, -1], [1, 1]],
  [[0, 0], [1, 0], [2, 0], [0, -1], [0, 1]],
  [[0, 0], [1, 0], [2, -1], [1, 1], [0, 1]],
  [[0, 0], [1, 0], [2, 0], [3, -1], [1, 1]],
];
/** A position is taken every this many moves of a game. */
const STRIDE = 3;
/** How much higher (in hundredths) the referee must score one move to call it better. */
const CLEAR_MARGIN = 25;

interface Position {
  /** The moves that lead to it, in the engine's encoding. */
  moves: number[];
  placing: boolean;
}

const settings = {
  positions: 300,
  'referee-ms': 10_000,
  seed: 1,
  workers: Math.max(1, availableParallelism() - 1),
};
const levels: Level[] = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const name = args[i].replace(/^--/, '');
  if (name in settings) settings[name as keyof typeof settings] = Math.floor(Number(args[++i]));
  else if (isLevel(SHORT_NAMES[name] ?? name)) levels.push(SHORT_NAMES[name] ?? (name as Level));
  else throw new Error(`Unknown level or option ${args[i]}. Levels are e, m and h.`);
}
if (levels.length !== 2) throw new Error('Name two levels to compare, such as: npm run compare -- h m');
const [a, b] = levels;

/**
 * Positions from quick games played from the even openings in turn, varied by choosing
 * among good moves: half while placing, half while moving.
 */
function collectPositions(count: number): Position[] {
  const rand = seededRandom(settings.seed);
  const searcher = new Searcher(trainedWeights);
  const board = EngineBoard.empty();
  const seen = new Set<string>();
  const wanted = { placing: Math.ceil(count / 2), moving: Math.floor(count / 2) };
  const positions: Position[] = [];
  for (let game = 0; positions.length < count && game < count; game++) {
    board.reset();
    const moves = OPENINGS[game % OPENINGS.length].map(([q, r]) => board.cellOf({ q, r }));
    for (const move of moves) board.make(move);
    for (let moving = 0; moving < DEFAULT_PLAY.maxMovingTurns && positions.length < count; ) {
      const key = `${board.hashLo},${board.hashHi},${board.stm}`;
      const phase = board.placing ? 'placing' : 'moving';
      if (moves.length % STRIDE === 0 && wanted[phase] > 0 && !seen.has(key)) {
        seen.add(key);
        wanted[phase]--;
        positions.push({ moves: [...moves], placing: board.placing });
      }
      if (!board.placing) moving++;
      const limits = { maxDepth: board.placing ? 3 : 2, scoreMargin: DEFAULT_PLAY.margin };
      const move = pickNearBest(searcher, searcher.search(board, limits), rand, DEFAULT_PLAY);
      board.make(move);
      moves.push(move);
      if (board.outcome() !== NONE) break;
    }
  }
  return positions;
}

/** The game position reached by the engine's moves, for saving. */
function gameAfter(moves: readonly number[]): GameState {
  const board = EngineBoard.empty();
  let state = createGame('red');
  for (const move of moves) {
    state = applyMove(state, board.toMove(move));
    board.make(move);
  }
  return state;
}

function describe(move: Move): string {
  if (move.type === 'place') return hexKey(move.to);
  return `${hexKey(move.from)} to ${hexKey(move.to)}${move.keep ? ` keeping ${hexKey(move.keep)}` : ''}`;
}

function scoreText(score: number): string {
  if (score > MATE_BOUND) return 'wins';
  if (score < -MATE_BOUND) return 'loses';
  return `${score >= 0 ? '+' : '−'}${(Math.abs(score) / 100).toFixed(2)}`;
}

/** Two-sided sign test: the chance of a split at least this uneven if neither level were better. */
function signTest(wins: number, losses: number): number {
  const n = wins + losses;
  let tail = 0;
  let ways = 1;
  for (let k = 0; k <= Math.min(wins, losses); k++) {
    tail += ways;
    ways = (ways * (n - k)) / (k + 1);
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

const pool = new Pool(settings.workers);

/** Runs jobs of one kind on the worker threads, showing progress. */
async function runAll<K extends Job['kind']>(
  label: string,
  jobs: Extract<Job, { kind: K }>[],
): Promise<Extract<JobResult, { kind: K }>[]> {
  let done = 0;
  const results = await Promise.all(
    jobs.map(async (job) => {
      // A worker answers each job with a result of the same kind.
      const result = (await pool.run(job)) as Extract<JobResult, { kind: K }>;
      if (process.stdout.isTTY) process.stdout.write(`\r${label}: ${++done} of ${jobs.length}`);
      return result;
    }),
  );
  if (process.stdout.isTTY) process.stdout.write('\n');
  return results;
}

const started = performance.now();
const positions = collectPositions(settings.positions);
const decisions = (
  await runAll<'decide'>(
    'Choosing moves',
    positions.map((position) => ({
      kind: 'decide',
      position: position.moves,
      players: [LEVEL_LIMITS[a], LEVEL_LIMITS[b]],
    })),
  )
).map((result) => result.decision);

const disagreements = positions
  .map((position, i) => ({ position, decision: decisions[i] }))
  .filter(({ decision }) => decision.moves[0] !== decision.moves[1]);
const verdicts = (
  await runAll<'judge'>(
    'Judging disagreements',
    disagreements.map(({ position, decision }) => ({
      kind: 'judge',
      position: position.moves,
      candidates: decision.moves,
      timeMs: settings['referee-ms'],
    })),
  )
).map((result) => result.scores as [number, number]);
await pool.close();

// The report.
const VERDICTS = { A: 'A better', B: 'B better', '=': 'about equal' } as const;
const judged = disagreements.map(({ position, decision }, i) => {
  const [scoreA, scoreB] = verdicts[i];
  const verdict: keyof typeof VERDICTS =
    scoreA - scoreB > CLEAR_MARGIN ? 'A' : scoreB - scoreA > CLEAR_MARGIN ? 'B' : '=';
  return { position, decision, scores: verdicts[i], verdict };
});

/** One row of the summary table, for the positions that `include` picks. */
function summaryRow(label: string, include: (position: Position) => boolean): string {
  const asked = positions
    .map((position, i) => ({ position, decision: decisions[i] }))
    .filter((d) => include(d.position));
  const differ = judged.filter((d) => include(d.position));
  const count = (verdict: keyof typeof VERDICTS) => differ.filter((d) => d.verdict === verdict).length;
  const seconds = (player: 0 | 1) =>
    asked.reduce((sum, { decision }) => sum + decision.ms[player], 0) / Math.max(1, asked.length) / 1000;
  return [
    label.padEnd(8),
    String(asked.length).padStart(10),
    String(differ.length).padStart(10),
    String(count('A')).padStart(9),
    String(count('B')).padStart(9),
    String(count('=')).padStart(6),
    signTest(count('A'), count('B')).toFixed(2).padStart(20),
    `${seconds(0).toFixed(2)} s / ${seconds(1).toFixed(2)} s`.padStart(21),
  ].join(' ');
}

const refereeSeconds = settings['referee-ms'] / 1000;
const lines: string[] = [
  `${TITLES[a]} (A) against ${TITLES[b]} (B), in ${positions.length} positions from games started at ` +
    `${OPENINGS.length} even openings.`,
  'Each thought as long as it does in the game.',
  `Where they disagreed, the referee (the analysis engine, ${refereeSeconds} s on the position after ` +
    `each move) called a move better if it scored at least ${(CLEAR_MARGIN / 100).toFixed(2)} higher.`,
  '',
  'Phase     Positions  Disagreed  A better  B better  Equal  Chance (sign test)  Time per move A / B',
  summaryRow('Placing', (position) => position.placing),
  summaryRow('Moving', (position) => !position.placing),
  summaryRow('All', () => true),
];

const folderName = `${levels.join('-')}-${saveFileName().slice('six-'.length, -'.json'.length)}`;
const folder = fileURLToPath(new URL(`../comparisons/${folderName}/`, import.meta.url));
if (judged.length > 0) {
  mkdirSync(folder, { recursive: true });
  lines.push('', `The positions where they disagreed, saved in comparisons/${folderName}/:`);
  const board = EngineBoard.empty();
  judged.forEach(({ position, decision, scores, verdict }, i) => {
    const file = `${String(i + 1).padStart(2, '0')}-${position.placing ? 'placing' : 'moving'}.json`;
    writeFileSync(folder + file, serializeGame(gameAfter(position.moves)) + '\n');
    const [moveA, moveB] = decision.moves.map((move) => describe(board.toMove(move)));
    const toMove = position.moves.length % 2 === 0 ? 'red' : 'black';
    lines.push(
      `  ${file}  move ${position.moves.length + 1}, ${toMove} to move.  ` +
        `A: ${moveA} (${scoreText(scores[0])})  B: ${moveB} (${scoreText(scores[1])})  ${VERDICTS[verdict]}`,
    );
  });
}
const minutes = (performance.now() - started) / 60_000;
lines.push('', `Took ${minutes.toFixed(1)} minutes on ${settings.workers} cores.`);
console.log(lines.join('\n'));
if (judged.length > 0) writeFileSync(folder + 'report.txt', lines.join('\n') + '\n');
