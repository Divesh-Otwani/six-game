import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EngineInfo, EngineLine } from '../src/engine/index.ts';
import { think } from '../src/engine/index.ts';
import { combine, shareOf } from '../src/engine/parallel.ts';
import type { Move } from '../src/game.ts';
import { position } from './helpers.ts';
import type { Cell } from './helpers.ts';

const place = (q: number): Move => ({ type: 'place', to: { q, r: 0 } });

/** A thread's report at `depth`, its lines given as [cell, score, mate]. */
function report(depth: number, lines: [number, number, number | null][], done = false): EngineInfo {
  const ranked: EngineLine[] = lines.map(([q, score, mate]) => ({ move: place(q), score, mate }));
  const best = ranked[0];
  return { score: best?.score ?? 0, mate: best?.mate ?? null, depth, best: best?.move ?? null, lines: ranked, done };
}

test('thread reports are combined at the deepest look-ahead all of them finished', () => {
  const fast = [report(1, [[1, 50, null]]), report(2, [[1, 20, null]]), report(3, [[1, 90, null]])];
  const slow = [report(1, [[2, 10, null]]), report(2, [[2, 40, null]])];
  // Depth 3 is not comparable with the slower thread's depth 2, so depth 2 is used.
  const red = combine([fast, slow], 'red', 2)!;
  assert.equal(red.depth, 2);
  assert.deepEqual(red.lines.map((line) => line.score), [40, 20]);
  assert.deepEqual(red.best, place(2));
  // For black, lower is better.
  assert.deepEqual(combine([fast, slow], 'black', 1)!.best, place(1));
  assert.equal(combine([fast, []], 'red', 1), null, 'waits until every thread has reported');
});

test('a thread that proved a win stops early without holding the others back', () => {
  const won = [report(1, [[1, 9999, 2]], true)];
  const searching = [report(1, [[2, 30, null]]), report(2, [[2, 35, null]]), report(3, [[2, 25, null]], true)];
  const combined = combine([won, searching], 'red', 2)!;
  assert.deepEqual(combined.best, place(1));
  assert.equal(combined.mate, 2);
  assert.deepEqual(combined.lines.map((line) => line.score), [9999, 25]);
  assert.equal(combined.done, true);
  // A thread whose share had no moves is left out.
  const empty = [report(0, [], true)];
  assert.deepEqual(combine([empty, searching], 'red', 1)!.best, place(2));
});

test('threads that each search a share find the same forced win', () => {
  // Two red rows of four cross at the empty cell (2,0): placing there wins on the next move.
  const red: Cell[] = [[0, 0], [1, 0], [3, 0], [4, 0], [2, -2], [2, -1], [2, 1], [2, 2]];
  const black: Cell[] = [[6, 2], [7, 2], [6, 4], [7, 4], [9, 1], [10, 1], [9, 5], [10, 5]];
  const state = position(red, black, 'red');
  for (const parts of [2, 3, 5]) {
    const reports = Array.from({ length: parts }, (_, part) => {
      const sent: EngineInfo[] = [];
      think(state, shareOf({ maxDepth: 4 }, part, parts), (info) => sent.push(info));
      return sent;
    });
    const combined = combine(reports, 'red', 1)!;
    assert.deepEqual(combined.best, { type: 'place', to: { q: 2, r: 0 } }, `${parts} threads`);
    assert.equal(combined.mate, 2);
    assert.equal(combined.done, true);
  }
});
