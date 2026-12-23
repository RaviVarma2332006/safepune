/**
 * SafePune — FIFO queue for expensive work (route planning), per process
 * ======================================================================
 * At most `concurrency` jobs run at once; the rest wait in arrival order
 * instead of piling onto the routing provider and the database pool together
 * (which is what made cold route requests fail under load).
 *
 * Each job may carry a client-chosen ticket (a UUID), so the client can ask
 * where it is while its request is pending: `status(ticket)` →
 *   { state: 'waiting', position: 1 = next }  |  { state: 'planning' }  |  { state: 'unknown' }
 *
 * Fails with typed errors only:
 *   - queue full (`maxWaiting` already waiting)  → QueueFullError
 *   - the caller's AbortSignal fired while waiting → QueueAbortedError
 *     (the job never starts; a disconnected client costs nothing)
 */

import { randomUUID } from 'crypto';

export class QueueFullError extends Error {
  constructor(public readonly waiting: number) {
    super(`${waiting} requests are already waiting`);
    this.name = 'QueueFullError';
  }
}

export class QueueAbortedError extends Error {
  constructor() {
    super('The request was cancelled while waiting');
    this.name = 'QueueAbortedError';
  }
}

export type TicketStatus =
  | { state: 'waiting'; position: number; planning: number; waiting: number }
  | { state: 'planning'; planning: number; waiting: number }
  | { state: 'unknown'; planning: number; waiting: number };

interface Waiter {
  ticket: string;
  start:  () => void;
  abort:  () => void;
}

export interface JobInfo {
  /** Jobs ahead of this one when it arrived (0 = started at once). */
  positionAtArrival: number;
  waitedMs:          number;
}

export class PlanQueue {
  private readonly running = new Map<string, number>();   // ticket → count (tickets may repeat)
  private readonly waiters: Waiter[] = [];

  constructor(
    private readonly concurrency: number,
    private readonly maxWaiting: number,
  ) {}

  get planning(): number { let n = 0; for (const c of this.running.values()) n += c; return n; }
  get waiting(): number  { return this.waiters.length; }

  status(ticket: string): TicketStatus {
    const counts = { planning: this.planning, waiting: this.waiting };
    const i = this.waiters.findIndex((w) => w.ticket === ticket);
    if (i !== -1) return { state: 'waiting', position: i + 1, ...counts };
    if (this.running.has(ticket)) return { state: 'planning', ...counts };
    return { state: 'unknown', ...counts };
  }

  private acquire(ticket: string): void {
    this.running.set(ticket, (this.running.get(ticket) ?? 0) + 1);
  }

  async run<T>(fn: (info: JobInfo) => Promise<T>, opts: { ticket?: string; signal?: AbortSignal } = {}): Promise<T> {
    const ticket = opts.ticket ?? randomUUID();
    const arrived = Date.now();
    const mustWait = this.planning >= this.concurrency || this.waiters.length > 0;
    const positionAtArrival = mustWait ? this.waiters.length + 1 : 0;

    if (positionAtArrival > 0) {
      if (this.waiters.length >= this.maxWaiting) throw new QueueFullError(this.waiters.length);
      if (opts.signal?.aborted) throw new QueueAbortedError();
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => waiter.abort();
        const waiter: Waiter = {
          ticket,
          // The slot is taken here, synchronously, so no newcomer can slip in between.
          start: () => { opts.signal?.removeEventListener('abort', onAbort); this.acquire(ticket); resolve(); },
          abort: () => {
            const i = this.waiters.indexOf(waiter);
            if (i !== -1) this.waiters.splice(i, 1);
            opts.signal?.removeEventListener('abort', onAbort);
            reject(new QueueAbortedError());
          },
        };
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        this.waiters.push(waiter);
      });
    } else {
      this.acquire(ticket);
    }

    try {
      return await fn({ positionAtArrival, waitedMs: Date.now() - arrived });
    } finally {
      const left = (this.running.get(ticket) ?? 1) - 1;
      if (left > 0) this.running.set(ticket, left);
      else this.running.delete(ticket);
      this.waiters.shift()?.start();
    }
  }
}
