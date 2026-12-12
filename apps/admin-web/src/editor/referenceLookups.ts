// P8-T019: bounded-concurrency lookup queue for document reference panels.
// Pasting a document with dozens of references used to fire every lookup at
// once; retries are also possible because failed keys are released by callers.

export interface ConcurrencyQueue {
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  readonly active: number;
  readonly pending: number;
}

export function createConcurrencyQueue(limit = 4): ConcurrencyQueue {
  const max = Math.max(1, limit);
  const waiting: Array<() => void> = [];
  let active = 0;

  const pump = () => {
    while (active < max && waiting.length > 0) {
      const next = waiting.shift()!;
      next();
    }
  };

  return {
    get active() {
      return active;
    },
    get pending() {
      return waiting.length;
    },
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const run = () => {
          active += 1;
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              active -= 1;
              pump();
            });
        };
        waiting.push(run);
        pump();
      });
    },
  };
}

/** Delay before a failed reference-name lookup may be retried. */
export const REFERENCE_LOOKUP_RETRY_MS = 4000;
