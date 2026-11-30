import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMove, createGame } from '../src/game.ts';
import type { GameState } from '../src/game.ts';
import { parseSave, serializeGame } from '../src/save.ts';
import { firstLegalMove, playOutPlacement } from './helpers.ts';

const snapshot = (game: GameState) => ({ ...game, board: [...game.board].sort() });

const saveWith = (moves: unknown[], extra: object = {}): string =>
  JSON.stringify({ format: 'six-game', version: 1, firstPlayer: 'red', moves, ...extra });

test('a saved game loads back to the same position', () => {
  let game = playOutPlacement();
  game = applyMove(game, firstLegalMove(game));
  game = applyMove(game, firstLegalMove(game));

  const loaded = parseSave(serializeGame(game));
  assert.deepEqual(snapshot(loaded.state), snapshot(game));
  assert.equal(loaded.state.moves.length, 44);
  assert.equal(loaded.computer, null);
});

test('a finished game keeps its result', () => {
  const cells = [
    [0, 0], [0, 1], [1, 1], [-1, 1], [1, 0], [-2, 1], [2, 0],
    [-3, 1], [3, 0], [-4, 1], [4, 0], [-1, 2], [5, 0],
  ];
  const moves = cells.map(([q, r]) => ({ type: 'place', to: { q, r } }));
  const loaded = parseSave(saveWith(moves)).state;
  assert.ok(loaded.result?.kind === 'win');
  assert.equal(loaded.result.winner, 'red');
  assert.equal(JSON.parse(serializeGame(loaded)).status, 'red-won');
});

test('a game against the computer remembers the opponent', () => {
  const game = applyMove(createGame('black'), { type: 'place', to: { q: 0, r: 0 } });
  const loaded = parseSave(serializeGame(game, { plays: 'black', level: 'hard' }));
  assert.deepEqual(loaded.computer, { plays: 'black', level: 'hard' });
  assert.equal(loaded.state.turn, 'red');
  assert.throws(() => parseSave(saveWith([], { computer: { plays: 'red', level: 'godlike' } })), /computer/);
});

test('files that are not valid saved games are rejected', () => {
  const origin = { type: 'place', to: { q: 0, r: 0 } };
  assert.throws(() => parseSave('not json'), /not valid JSON/);
  assert.throws(() => parseSave('{"format":"something-else"}'), /not a Six saved game/);
  assert.throws(() => parseSave(saveWith([], { version: 2 })), /Unsupported save version/);
  assert.throws(() => parseSave(saveWith([], { firstPlayer: 'blue' })), /firstPlayer/);
  assert.throws(() => parseSave(saveWith([origin, { type: 'jump' }])), /Move 2 has an unknown type/);
  assert.throws(() => parseSave(saveWith([{ type: 'place', to: { q: 0.5, r: 0 } }])), /Move 1 "to"/);
  assert.throws(() => parseSave(saveWith([origin, origin])), /Move 2 is not legal/);
});
