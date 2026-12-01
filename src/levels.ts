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
