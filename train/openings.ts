// Matches between two sets of weights: the openings they are played from, and how sure
// the result is.
//
// The engines play the same game every time from the same position, so every opening has
// to be different, also when the board is turned or mirrored. Each opening is played
// twice with the colours swapped, which cancels out openings that favour one colour.

import { EngineBoard, MAX_MOVES, NONE } from '../src/engine/board.ts';
import type { WeightsFile } from '../src/engine/weights.ts';
import type { Pool } from './pool.ts';
import { seededRandom } from './selfplay.ts';
import type { PlayOptions } from './selfplay.ts';

/** Random moves at the start of a match game. Four give fewer than ten different openings; eight, over twenty thousand. */
export const OPENING_TURNS = 8;

const moves = new Float64Array(MAX_MOVES);
const gains = new Int8Array(MAX_MOVES);

/** A name for the position that is the same however the board is turned, mirrored or shifted. */
function shapeOf(board: EngineBoard): string {
  const pieces: [q: number, r: number, player: number][] = [];
  for (let player = 0; player < 2; player++) {
    for (let i = 0; i < board.count[player]; i++) {
      const { q, r } = board.hexOf(board.list[player * 32 + i]);
      pieces.push([q, r, player]);
    }
  }
  let best = '';
  for (let turn = 0; turn < 12; turn++) {
    const minQ = Math.min(...pieces.map((piece) => piece[0]));
    const minR = Math.min(...pieces.map((piece) => piece[1]));
    const name = pieces
      .map(([q, r, player]) => `${q - minQ},${r - minR},${player}`)
      .sort()
      .join(' ');
    if (best === '' || name < best) best = name;
    // A sixth of a turn each time, and the mirror image half way through.
    for (const piece of pieces) {
      const [q, r] = piece;
      if (turn === 5) [piece[0], piece[1]] = [r, q];
      else [piece[0], piece[1]] = [-r, q + r];
    }
  }
  return `${best} / ${board.stm}`;
}

/** `count` different openings, each a list of moves from the empty board. */
export function distinctOpenings(count: number, seed: number, turns = OPENING_TURNS): number[][] {
  const rand = seededRandom(seed);
  const board = EngineBoard.empty();
  const seen = new Set<string>();
  const openings: number[][] = [];
  for (let tries = 0; openings.length < count; tries++) {
    if (tries > count * 200) throw new Error(`Could not find ${count} different openings.`);
    board.reset();
    const opening: number[] = [];
    for (let turn = 0; turn < turns; turn++) {
      const n = board.genMoves(moves, gains);
      const move = moves[Math.floor(rand() * n)];
      board.make(move);
      opening.push(move);
      if (board.outcome() !== NONE) break;
    }
    if (opening.length < turns || board.outcome() !== NONE) continue;
    const shape = shapeOf(board);
    if (seen.has(shape)) continue;
    seen.add(shape);
    openings.push(opening);
  }
  return openings;
}

export interface MatchScore {
  games: number;
  /** The first player's share of the points, from 0 to 1. */
  share: number;
  /** The standard error of that share, from how much the openings differed. */
  error: number;
}

/** The result of a match, from the first player's points (0 to 2) in each opening's two games. */
export function matchScore(pairs: readonly number[]): MatchScore {
  const n = pairs.length;
  const mean = pairs.reduce((sum, points) => sum + points, 0) / n;
  const spread = pairs.reduce((sum, points) => sum + (points - mean) ** 2, 0) / Math.max(1, n - 1);
  return { games: 2 * n, share: mean / 2, error: Math.sqrt(spread / n) / 2 };
}

/**
 * Plays `openings` between two sets of weights, shared out over the pool's threads in
 * `parts` jobs, and returns the first set's points (0 to 2) from each opening.
 */
export async function playOpenings(
  pool: Pool,
  first: WeightsFile,
  second: WeightsFile,
  openings: number[][],
  options: PlayOptions,
  parts: number,
): Promise<number[]> {
  const share = Math.max(1, Math.ceil(openings.length / parts));
  const jobs = [];
  for (let done = 0; done < openings.length; done += share) {
    jobs.push(
      pool.run({ kind: 'match', candidate: first, best: second, openings: openings.slice(done, done + share), options }),
    );
  }
  const pairs: number[] = [];
  for (const result of await Promise.all(jobs)) if (result.kind === 'match') pairs.push(...result.pairs);
  return pairs;
}
