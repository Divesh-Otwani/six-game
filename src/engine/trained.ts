// The trained data built into the game. `npm run train` rewrites weights.json, which Hard
// and analysis use. Easy and Medium keep the weights in classic-weights.json, trained before
// the board-structure features were added, so that their difficulty stays the same.
import file from '../../trained/weights.json' with { type: 'json' };
import classicFile from '../../trained/classic-weights.json' with { type: 'json' };
import { toWeights } from './weights.ts';
import type { WeightsFile } from './weights.ts';

export const trainedFile = file as WeightsFile;
export const trainedWeights = toWeights(trainedFile);
export const classicWeights = toWeights(classicFile as WeightsFile);
