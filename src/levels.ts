// The computer's levels: how long and how far ahead it thinks at each, and with which
// weights it scores positions. Shared by the game and by `npm run compare`, which tests
// the levels against each other.

import type { EngineLimits } from './engine/index.ts';
import type { Level } from './save.ts';

export const LEVEL_LIMITS: Record<Level, EngineLimits> = {
  easy: { maxDepth: 1, weights: 'classic', search: 'classic' },
  medium: { maxDepth: 3, timeMs: 2000, weights: 'classic', search: 'classic' },
  hard: { timeMs: 3000 },
};

/**
 * The settings for the evaluation of saved games and of explore mode: how many turns
 * ahead the engine looks while pieces are being placed and while they are being moved
 * (where every turn has many more moves, so each takes far longer to look through).
 * A fixed look-ahead gives a position the same score every time.
 */
export const EVALUATION_DEPTHS = [
  { name: 'Low', placing: 10, moving: 5 },
  { name: 'Medium', placing: 12, moving: 6 },
  { name: 'High', placing: 13, moving: 7 },
] as const;

/** A search that has not got that far by then stops where it is. */
export const EVALUATION_LIMIT_MS = 120_000;
