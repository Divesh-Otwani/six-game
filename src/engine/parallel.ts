// Thinking with several threads. Each thread searches its own share of the first moves
// (see EngineLimits.share), and their reports are combined here.
//
// Threads that share their memory of searched positions work together better, but a
// browser only allows shared memory on pages served with special headers, which a page
// opened from a file cannot have. Splitting the first moves needs nothing shared.

import type { Player } from '../game.ts';
import type { EngineInfo, EngineLimits, EngineLine } from './index.ts';

/** The most threads worth using: past this, there is little left to split. */
export const MAX_THREADS = 8;

/** The limits for thread `part` of `parts`. */
export function shareOf(limits: EngineLimits, part: number, parts: number): EngineLimits {
  return parts === 1 ? limits : { ...limits, share: { part, parts } };
}

/** How good a line is for red: forced wins first (the quicker the better), then the score. */
function forRed(line: EngineLine): number {
  if (line.mate === null) return line.score;
  return Math.sign(line.mate) * (1_000_000 - Math.abs(line.mate));
}

/**
 * Combines the reports of the threads so far (each thread's in the order it sent them)
 * into one report for the player `turn`, with up to `lines` lines. Null until every
 * thread has reported once.
 *
 * Scores are only comparable at the same look-ahead, so the report uses the deepest that
 * every thread has finished. A thread that stopped early on proving a win or a loss
 * counts as finished at any depth, since its result no longer changes.
 */
export function combine(
  reports: readonly (readonly EngineInfo[])[],
  turn: Player,
  lines: number,
): EngineInfo | null {
  if (reports.some((thread) => thread.length === 0)) return null;
  // A thread given no moves at all reports at once that it has none.
  const searching = reports.filter((thread) => thread[thread.length - 1].best !== null);
  if (searching.length === 0) return reports[0][reports[0].length - 1];

  const latest = (thread: readonly EngineInfo[]) => thread[thread.length - 1];
  const open = searching.filter((thread) => latest(thread).mate === null);
  const depth = open.length > 0 ? Math.min(...open.map((thread) => latest(thread).depth)) : Infinity;
  const chosen = searching.map((thread) => {
    let report = thread[0];
    for (const info of thread) if (info.depth <= depth) report = info;
    return report;
  });

  const sign = turn === 'red' ? 1 : -1;
  const ranked = chosen
    .flatMap((info) => info.lines)
    .sort((a, b) => sign * (forRed(b) - forRed(a)))
    .slice(0, lines);
  const best = ranked[0];
  return {
    score: best.score,
    mate: best.mate,
    depth: Math.max(...chosen.map((info) => info.depth)),
    best: best.move,
    lines: ranked,
    done: reports.every((thread) => latest(thread).done),
  };
}
