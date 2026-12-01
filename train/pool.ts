// A fixed set of worker threads (see worker.ts) that runs jobs as threads come free.

import { Worker } from 'node:worker_threads';
import type { Job, JobResult } from './worker.ts';

export class Pool {
  private readonly idle: Worker[] = [];
  private readonly waiting: { job: Job; done: (result: JobResult) => void }[] = [];
  private readonly all: Worker[] = [];

  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(new URL('./worker.ts', import.meta.url));
      worker.on('error', (error) => {
        console.error(error);
        process.exit(1);
      });
      this.all.push(worker);
      this.idle.push(worker);
    }
  }

  run(job: Job): Promise<JobResult> {
    return new Promise((done) => {
      this.waiting.push({ job, done });
      this.dispatch();
    });
  }

  private dispatch(): void {
    while (this.idle.length > 0 && this.waiting.length > 0) {
      const worker = this.idle.pop()!;
      const { job, done } = this.waiting.shift()!;
      worker.once('message', (result: JobResult) => {
        this.idle.push(worker);
        done(result);
        this.dispatch();
      });
      worker.postMessage(job);
    }
  }

  close(): Promise<unknown> {
    return Promise.all(this.all.map((worker) => worker.terminate()));
  }
}
