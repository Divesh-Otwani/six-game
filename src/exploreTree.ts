// The positions tried in explore mode, kept as a tree so that nothing tried is lost.
//
// Undo steps back to the position a move was played from, as far as the position explore
// mode was entered from. Redo steps forward again along the continuation most recently
// visited from each position, so that repeated redos retrace a whole chain of undos.
// Trying a different move after undoing starts a new branch beside the old ones, and
// playing a move that was tried before goes back into its branch.

import type { EngineInfo } from './engine/index.ts';
import type { GameState } from './game.ts';

export interface ExploreNode {
  readonly state: GameState;
  readonly parent: ExploreNode | null;
  /** The positions reached by the moves tried from here. */
  readonly children: ExploreNode[];
  /** Where Redo goes: the continuation most recently played or stepped into. */
  next: ExploreNode | null;
  /** The engine's latest report on this position, once it has been asked. */
  report?: EngineInfo;
  /** The look-ahead setting that report was made with, or -1. */
  effort: number;
}

export interface ExploreTree {
  /** The position explore mode was entered from. */
  readonly root: ExploreNode;
  /** The position on screen. */
  at: ExploreNode;
}

const node = (state: GameState, parent: ExploreNode | null): ExploreNode => ({
  state,
  parent,
  children: [],
  next: null,
  effort: -1,
});

export function startTree(state: GameState): ExploreTree {
  const root = node(state, null);
  return { root, at: root };
}

function samePosition(a: GameState, b: GameState): boolean {
  if (a.turn !== b.turn || a.board.size !== b.board.size) return false;
  for (const [key, player] of a.board) if (b.board.get(key) !== player) return false;
  return true;
}

/**
 * Steps to the position `next`, reached by a move from the current one. A move tried
 * before leads back into its branch, with everything that was tried after it.
 */
export function playMove(tree: ExploreTree, next: GameState): void {
  const from = tree.at;
  let child = from.children.find((tried) => samePosition(tried.state, next));
  if (!child) {
    child = node(next, from);
    from.children.push(child);
  }
  from.next = child;
  tree.at = child;
}

export const canUndo = (tree: ExploreTree): boolean => tree.at.parent !== null;
export const canRedo = (tree: ExploreTree): boolean => tree.at.next !== null;

/** Steps back one move; false at the position explore mode was entered from. */
export function undoMove(tree: ExploreTree): boolean {
  if (!tree.at.parent) return false;
  tree.at = tree.at.parent;
  return true;
}

/** Steps forward along the continuation most recently visited; false if there is none. */
export function redoMove(tree: ExploreTree): boolean {
  if (!tree.at.next) return false;
  tree.at = tree.at.next;
  return true;
}

/** Moves between the position explore mode was entered from and the one on screen. */
export function movesTried(tree: ExploreTree): number {
  let count = 0;
  for (let at = tree.at; at.parent; at = at.parent) count++;
  return count;
}

/** Moves that Redo can still step forward from the position on screen. */
export function movesAhead(tree: ExploreTree): number {
  let count = 0;
  for (let at = tree.at; at.next; at = at.next) count++;
  return count;
}
