// Talks to the engine from the page. The engine normally runs in a background thread;
// if the browser will not start one, it runs on the page itself with a short time limit.

import { think } from './engine/index.ts';
import type { EngineInfo, EngineLimits } from './engine/index.ts';
import type { EngineReply, EngineRequest } from './engine/worker.ts';
import type { GameState } from './game.ts';

const FALLBACK_TIME_MS = 400;

interface Pending {
  id: number;
  state: GameState;
  limits: EngineLimits;
  onInfo: (info: EngineInfo) => void;
}

export class EngineClient {
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private pending: Pending | null = null;
  private lastId = 0;
  private timer = 0;

  /**
   * Asks the engine about a position, dropping any earlier request. `onInfo` is called
   * with progress reports and finally with a report whose `done` is true.
   */
  request(state: GameState, limits: EngineLimits, onInfo: (info: EngineInfo) => void): void {
    this.cancel();
    this.pending = { id: ++this.lastId, state, limits, onInfo };
    this.start();
  }

  cancel(): void {
    if (!this.pending) return;
    this.pending = null;
    window.clearTimeout(this.timer);
    // A busy worker cannot be interrupted, only replaced.
    this.worker?.terminate();
    this.worker = null;
  }

  private start(): void {
    const pending = this.pending;
    if (!pending) return;
    const worker = this.getWorker();
    if (worker) {
      const request: EngineRequest = {
        id: pending.id,
        firstPlayer: pending.state.firstPlayer,
        moves: pending.state.moves,
        limits: pending.limits,
      };
      worker.postMessage(request);
      return;
    }
    this.timer = window.setTimeout(() => {
      const timeMs = Math.min(pending.limits.timeMs ?? FALLBACK_TIME_MS, FALLBACK_TIME_MS);
      this.deliver(pending.id, think(pending.state, { ...pending.limits, timeMs }));
    }, 30);
  }

  private getWorker(): Worker | null {
    if (this.worker || this.workerUnavailable) return this.worker;
    try {
      const source = document.getElementById('engine-worker')?.textContent;
      if (!source) throw new Error('engine worker script is missing');
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const worker = new Worker(url);
      worker.onmessage = (event: MessageEvent<EngineReply>) =>
        this.deliver(event.data.id, event.data.info);
      worker.onerror = () => {
        // Fall back to thinking on the page, and redo the request that was lost.
        this.workerUnavailable = true;
        this.worker = null;
        this.start();
      };
      this.worker = worker;
    } catch {
      this.workerUnavailable = true;
    }
    return this.worker;
  }

  private deliver(id: number, info: EngineInfo): void {
    const pending = this.pending;
    if (!pending || pending.id !== id) return;
    if (info.done) this.pending = null;
    pending.onInfo(info);
  }
}
