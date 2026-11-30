// The trained data built into the game. `npm run train` rewrites the JSON file.
import file from '../../trained/weights.json' with { type: 'json' };
import { toWeights } from './weights.ts';
import type { WeightsFile } from './weights.ts';

export const trainedFile = file as WeightsFile;
export const trainedWeights = toWeights(trainedFile);
