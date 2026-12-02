import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRedo, canUndo, movesAhead, movesTried, playMove, redoMove, startTree, undoMove } from '../src/exploreTree.ts';
import type { ExploreTree } from '../src/exploreTree.ts';
import { applyMove, createGame } from '../src/game.ts';
import type { GameState } from '../src/game.ts';

/** The position after placing on the given cells in turn. */
function after(start: GameState, ...cells: [number, number][]): GameState {
  return cells.reduce((state, [q, r]) => applyMove(state, { type: 'place', to: { q, r } }), start);
}

/** Plays a placement in the tree, as the game does when a cell is clicked. */
function place(tree: ExploreTree, q: number, r: number): void {
  playMove(tree, after(tree.at.state, [q, r]));
}

const lastCell = (tree: ExploreTree): string => {
  const moves = tree.at.state.moves;
  const move = moves[moves.length - 1];
  return `${move.to.q},${move.to.r}`;
};

// Explore mode is entered after two moves; everything below starts from there.
const start = after(createGame('red'), [0, 0], [1, 0]);

test('undo stops where explore mode was entered, and redo retraces the whole chain', () => {
  const tree = startTree(start);
  assert.deepEqual([canUndo(tree), canRedo(tree), undoMove(tree), redoMove(tree)], [false, false, false, false]);

  place(tree, 2, 0);
  place(tree, 3, 0);
  place(tree, 4, 0);
  assert.deepEqual([movesTried(tree), movesAhead(tree)], [3, 0]);

  while (undoMove(tree));
  assert.equal(tree.at, tree.root);
  assert.equal(tree.at.state, start, 'back at the position itself, not a copy');
  assert.deepEqual([movesTried(tree), movesAhead(tree)], [0, 3]);

  const cells: string[] = [];
  while (redoMove(tree)) cells.push(lastCell(tree));
  assert.deepEqual(cells, ['2,0', '3,0', '4,0']);
  assert.deepEqual([movesTried(tree), movesAhead(tree)], [3, 0]);
});

test('a different move after undoing starts a branch, and redo follows the most recent one', () => {
  const tree = startTree(start);
  // A line of three moves from P, then back to P.
  place(tree, 2, 0);
  const shared = tree.at;
  place(tree, 3, 0);
  place(tree, 4, 0);
  place(tree, 5, 0);
  undoMove(tree);
  undoMove(tree);
  undoMove(tree);
  assert.equal(tree.at, shared);

  // One different move from P, undone again.
  place(tree, 2, -1);
  undoMove(tree);
  assert.equal(tree.at, shared);
  assert.equal(shared.children.length, 2, 'both possibilities are kept');

  // Redo goes into the branch just left, which is one move long.
  assert.equal(movesAhead(tree), 1);
  assert.equal(redoMove(tree), true);
  assert.equal(lastCell(tree), '2,-1');
  assert.equal(redoMove(tree), false);

  // Undoing past the shared position and redoing reaches it again, and undo still works from there.
  undoMove(tree);
  undoMove(tree);
  assert.equal(tree.at, tree.root);
  redoMove(tree);
  assert.equal(tree.at, shared);
  assert.equal(undoMove(tree), true);
  assert.equal(tree.at, tree.root);
});

test('playing a move tried before goes back into its branch with its continuation', () => {
  const tree = startTree(start);
  place(tree, 2, 0);
  const shared = tree.at;
  place(tree, 3, 0);
  const firstTry = tree.at;
  place(tree, 4, 0);
  undoMove(tree);
  undoMove(tree);
  place(tree, 2, -1);
  undoMove(tree);

  // The same move as the first try: no new branch, and its continuation can be redone.
  place(tree, 3, 0);
  assert.equal(tree.at, firstTry);
  assert.equal(shared.children.length, 2);
  assert.equal(movesAhead(tree), 1);
  redoMove(tree);
  assert.equal(lastCell(tree), '4,0');

  // That branch is now the most recent one from the shared position.
  undoMove(tree);
  undoMove(tree);
  redoMove(tree);
  assert.equal(tree.at, firstTry);
});
