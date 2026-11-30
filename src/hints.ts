// Labels for the engine's suggested moves in explore mode: what to write in each
// cell of the board, and how each move reads in the table beside it.

import { hexKey } from './hex.ts';
import type { Move } from './game.ts';

export interface MoveLabels {
  /** The table entry for each move, in the order given. */
  rows: string[];
  /** The label to write in each cell, by cell key. */
  cells: Map<string, string>;
}

/**
 * `moves` are the suggested moves, best first; a move's rank is its position plus one.
 *
 * Placing a piece: the cell gets the rank.
 * Moving a piece: "3a" marks where the piece is picked up and "3b" where it is put
 * down, written "3a-3b" in the table. A cell used by more than one of the moves is
 * shared and labelled "s1", "s2", ... instead; the move's other cell then needs only
 * the rank ("4-s1", "s3-2"), and a move between two shared cells is "4[s3-s1]".
 */
export function labelMoves(moves: readonly Move[]): MoveLabels {
  const uses = new Map<string, number>();
  for (const move of moves) {
    if (move.type !== 'move') continue;
    for (const key of [hexKey(move.from), hexKey(move.to)]) uses.set(key, (uses.get(key) ?? 0) + 1);
  }

  const cells = new Map<string, string>();
  let sharedCount = 0;
  /** The label of a shared cell, numbering shared cells in the order they come up. */
  const shared = (key: string): string | null => {
    if ((uses.get(key) ?? 0) < 2) return null;
    if (!cells.has(key)) cells.set(key, `s${++sharedCount}`);
    return cells.get(key)!;
  };

  const rows = moves.map((move, index) => {
    const rank = index + 1;
    if (move.type === 'place') {
      cells.set(hexKey(move.to), String(rank));
      return String(rank);
    }
    const fromKey = hexKey(move.from);
    const toKey = hexKey(move.to);
    const from = shared(fromKey);
    const to = shared(toKey);
    if (from && to) return `${rank}[${from}-${to}]`;
    if (from) {
      cells.set(toKey, String(rank));
      return `${from}-${rank}`;
    }
    if (to) {
      cells.set(fromKey, String(rank));
      return `${rank}-${to}`;
    }
    cells.set(fromKey, `${rank}a`);
    cells.set(toKey, `${rank}b`);
    return `${rank}a-${rank}b`;
  });
  return { rows, cells };
}
