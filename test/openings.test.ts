import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineBoard } from '../src/engine/board.ts';
import { hexKey } from '../src/hex.ts';
import { OPENING_TURNS, distinctOpenings, matchScore } from '../train/openings.ts';

/** The position after an opening, as its pieces, in each of the twelve ways a board can be turned or mirrored. */
function views(opening: readonly number[]): string[] {
  const board = EngineBoard.empty();
  for (const move of opening) board.make(move);
  let pieces: [number, number, number][] = [];
  for (let player = 0; player < 2; player++) {
    for (let i = 0; i < board.count[player]; i++) {
      const { q, r } = board.hexOf(board.list[player * 32 + i]);
      pieces.push([q, r, player]);
    }
  }
  const out: string[] = [];
  for (const mirrored of [false, true]) {
    for (let turn = 0; turn < 6; turn++) {
      const minQ = Math.min(...pieces.map((p) => p[0]));
      const minR = Math.min(...pieces.map((p) => p[1]));
      out.push(pieces.map(([q, r, player]) => `${hexKey({ q: q - minQ, r: r - minR })}:${player}`).sort().join(' '));
      pieces = pieces.map(([q, r, player]) => [-r, q + r, player]);
    }
    if (!mirrored) pieces = pieces.map(([q, r, player]) => [r, q, player]);
  }
  return out;
}

test('match openings are all different, however the board is turned or mirrored', () => {
  const openings = distinctOpenings(300, 5);
  assert.equal(openings.length, 300);
  const seen = new Set<string>();
  for (const opening of openings) {
    assert.equal(opening.length, OPENING_TURNS);
    const all = views(opening);
    assert.ok(all.every((view) => !seen.has(view)), 'no opening is a turned or mirrored copy of an earlier one');
    for (const view of all) seen.add(view);
  }
  // The same seed gives the same openings; four random moves cannot give even ten.
  assert.deepEqual(distinctOpenings(20, 5), openings.slice(0, 20));
  assert.throws(() => distinctOpenings(10, 5, 4), /different openings/);
});

test('a match result comes with the uncertainty seen between openings', () => {
  // Every opening split one game each: exactly level, and no spread at all.
  assert.deepEqual(matchScore([1, 1, 1, 1]), { games: 8, share: 0.5, error: 0 });
  // Two points from half the openings and none from the others: level, but uncertain.
  const mixed = matchScore([2, 0, 2, 0, 2, 0, 2, 0]);
  assert.equal(mixed.share, 0.5);
  assert.ok(Math.abs(mixed.error - Math.sqrt(8 / 7 / 8) / 2) < 1e-12);
  // More openings with the same spread make the result surer.
  assert.ok(matchScore(Array.from({ length: 80 }, (_, i) => (i % 2) * 2)).error < mixed.error / 3);
});
