// Names for the pieces and the open cells of a position, to call out moves by:
// "R3" is red's third piece, "B7" black's seventh, "E2" an empty cell.

import { applyMove, createGame, phaseOf, placementTargets } from './game.ts';
import type { GameState, Move } from './game.ts';
import { hexKey, hexToPixel, neighborsOf, parseHexKey } from './hex.ts';

const cache = new WeakMap<GameState, Map<string, string>>();

/**
 * The label of each cell, by cell key.
 *
 * A piece is numbered by when its player placed it (R1 is red's first piece) and keeps
 * its number when it is moved, and when other pieces are removed.
 *
 * The empty cells where the player to move could play are E1, E2, ..., row by row from
 * the top, left to right. While pieces are being placed these are the legal spots;
 * while they are being moved, every empty cell that touches a piece. Once the game is
 * over there are none.
 */
export function cellLabels(state: GameState): Map<string, string> {
  let labels = cache.get(state);
  if (!labels) cache.set(state, (labels = new Map([...pieceLabels(state), ...emptyLabels(state)])));
  return labels;
}

function pieceLabels(state: GameState): Map<string, string> {
  let labels = new Map<string, string>();
  const placed = { red: 0, black: 0 };
  let at = createGame(state.firstPlayer);
  for (const move of state.moves) {
    const player = at.turn;
    const label =
      move.type === 'place'
        ? `${player === 'red' ? 'R' : 'B'}${++placed[player]}`
        : labels.get(hexKey(move.from))!;
    at = applyMove(at, move);
    // A move can take other pieces off the board with it.
    labels = new Map([...labels].filter(([key]) => at.board.has(key)));
    if (move.type === 'move') labels.delete(hexKey(move.from));
    labels.set(hexKey(move.to), label);
  }
  return labels;
}

function emptyLabels(state: GameState): Map<string, string> {
  let cells: string[] = [];
  if (state.result) cells = [];
  else if (phaseOf(state) === 'placement') cells = placementTargets(state).map(hexKey);
  else {
    const open = new Set<string>();
    for (const key of state.board.keys()) {
      for (const cell of neighborsOf(parseHexKey(key))) {
        if (!state.board.has(hexKey(cell))) open.add(hexKey(cell));
      }
    }
    cells = [...open];
  }
  const position = (key: string) => hexToPixel(parseHexKey(key), 1);
  cells.sort((a, b) => {
    const [p, q] = [position(a), position(b)];
    return Math.abs(p.y - q.y) > 1e-6 ? p.y - q.y : p.x - q.x;
  });
  return new Map(cells.map((key, i) => [key, `E${i + 1}`]));
}

/** How a move reads with those labels: "E5" for a piece placed, "R3-E2" for a piece moved. */
export function moveLabel(move: Move, labels: ReadonlyMap<string, string>): string {
  const to = labels.get(hexKey(move.to)) ?? '?';
  return move.type === 'place' ? to : `${labels.get(hexKey(move.from)) ?? '?'}-${to}`;
}
