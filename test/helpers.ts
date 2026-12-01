import assert from 'node:assert/strict';
import { analyzeLift, applyMove, createGame, destinationTargets, placementTargets } from '../src/game.ts';
import type { GameState, Move, Player } from '../src/game.ts';
import { parseHexKey } from '../src/hex.ts';

export type Cell = [q: number, r: number];

/** A position with the given pieces on the board and `reserve` pieces each still to place. */
export function position(red: Cell[], black: Cell[], turn: Player, reserve = 10): GameState {
  const board = new Map<string, Player>();
  for (const [q, r] of red) board.set(`${q},${r}`, 'red');
  for (const [q, r] of black) board.set(`${q},${r}`, 'black');
  return { firstPlayer: 'red', board, reserve: { red: reserve, black: reserve }, turn, moves: [], result: null };
}

/** Plays all 42 placements, always choosing a move that does not win. */
export function playOutPlacement(): GameState {
  let game = createGame('red');
  for (let targets = placementTargets(game); targets.length > 0; targets = placementTargets(game)) {
    const next = targets
      .map((to) => applyMove(game, { type: 'place', to }))
      .find((state) => state.result === null);
    assert.ok(next, 'expected a placement that does not end the game');
    game = next;
  }
  return game;
}

/** Any legal move in the movement phase for the player whose turn it is. */
export function firstLegalMove(game: GameState): Move {
  for (const [key, owner] of game.board) {
    if (owner !== game.turn) continue;
    const from = parseHexKey(key);
    const { largest } = analyzeLift(game, from);
    const keep = largest.length > 1 ? largest[0][0] : undefined;
    const [to] = destinationTargets(game, from, keep);
    if (to) return keep ? { type: 'move', from, to, keep } : { type: 'move', from, to };
  }
  throw new Error('no legal move');
}
