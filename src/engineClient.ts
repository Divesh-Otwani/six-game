// Talks to the engine from the page. The engine runs in background threads, each searching
// a share of the moves (see engine/parallel.ts); Easy and Medium use a single one. If the
// browser will not start threads, it runs on the page itself with a short time limit.

import { think } from './engine/index.ts';
import type { EngineInfo, EngineLimits } from './engine/index.ts';
import { MAX_THREADS, combine, shareOf } from './engine/parallel.ts';
import type { EngineReply, EngineRequest } from './engine/worker.ts';
import type { GameState } from './game.ts';

const FALLBACK_TIME_MS = 400;

interface Pending {
  id: number;
  state: GameState;
  limits: EngineLimits;
  onInfo: (info: EngineInfo) => void;
  /** What each thread has reported so far. */
  reports: EngineInfo[][];
}

/** Threads for the modern search: all cores but one, as far as they help. */
function threadCount(limits: EngineLimits): number {
  if (limits.search === 'classic') return 1;
  const cores = navigator.hardwareConcurrency || 2;
  return Math.max(1, Math.min(MAX_THREADS, cores - 1));
}

export class EngineClient {
  private readonly workers: Worker[] = [];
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
    const threads = this.workerUnavailable ? 1 : threadCount(limits);
    const reports = Array.from({ length: threads }, (): EngineInfo[] => []);
    this.pending = { id: ++this.lastId, state, limits, onInfo, reports };
    this.start();
  }

  cancel(): void {
    if (!this.pending) return;
    this.pending = null;
    window.clearTimeout(this.timer);
    // Busy threads cannot be interrupted, only replaced.
    for (const worker of this.workers) worker.terminate();
    this.workers.length = 0;
  }

  private start(): void {
    const pending = this.pending;
    if (!pending) return;
    const parts = pending.reports.length;
    for (let part = 0; part < parts && !this.workerUnavailable; part++) {
      const worker = this.getWorker(part);
      if (!worker) break;
      const request: EngineRequest = {
        id: pending.id,
        firstPlayer: pending.state.firstPlayer,
        moves: pending.state.moves,
        limits: shareOf(pending.limits, part, parts),
      };
      worker.postMessage(request);
    }
    if (!this.workerUnavailable) return;
    this.timer = window.setTimeout(() => {
      const timeMs = Math.min(pending.limits.timeMs ?? FALLBACK_TIME_MS, FALLBACK_TIME_MS);
      pending.reports = [[]];
      this.deliver(pending.id, 0, think(pending.state, { ...pending.limits, timeMs }));
    }, 30);
  }

  private getWorker(part: number): Worker | null {
    if (this.workers[part]) return this.workers[part];
    try {
      const source = document.getElementById('engine-worker')?.textContent;
      if (!source) throw new Error('engine worker script is missing');
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const worker = new Worker(url);
      worker.onmessage = (event: MessageEvent<EngineReply>) =>
        this.deliver(event.data.id, part, event.data.info);
      worker.onerror = () => {
        // Fall back to thinking on the page, and redo the request that was lost.
        if (this.workerUnavailable) return;
        this.workerUnavailable = true;
        this.cancelWorkers();
        this.start();
      };
      this.workers[part] = worker;
      return worker;
    } catch {
      this.workerUnavailable = true;
      this.cancelWorkers();
      return null;
    }
  }

  private cancelWorkers(): void {
    for (const worker of this.workers) worker.terminate();
    this.workers.length = 0;
  }

  private deliver(id: number, part: number, info: EngineInfo): void {
    const pending = this.pending;
    if (!pending || pending.id !== id) return;
    pending.reports[part].push(info);
    const lines = pending.limits.lines ?? 1;
    const combined = combine(pending.reports, pending.state.turn, lines);
    if (!combined) return;
    if (combined.done) this.pending = null;
    pending.onInfo(combined);
  }
}
