// Runs the engine in a background thread of the browser, so the page stays responsive
// while it thinks.

import { replay } from '../game.ts';
import type { Move, Player } from '../game.ts';
import { think } from './index.ts';
import type { EngineInfo, EngineLimits } from './index.ts';

export interface EngineRequest {
  id: number;
  firstPlayer: Player;
  moves: readonly Move[];
  limits: EngineLimits;
}

export interface EngineReply {
  id: number;
  info: EngineInfo;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<EngineRequest>) => void) | null;
  postMessage(reply: EngineReply): void;
};

scope.onmessage = (event) => {
  const { id, firstPlayer, moves, limits } = event.data;
  think(replay(firstPlayer, moves), limits, (info) => scope.postMessage({ id, info }));
};
