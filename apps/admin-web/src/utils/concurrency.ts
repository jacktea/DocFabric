/**
 * Runs `worker` over `items` with a bounded number of concurrent tasks.
 * The signal is checked between tasks so unmount/abort stops scheduling new
 * work; already-running requests are expected to receive the same signal.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(concurrency, items.length)) },
      run,
    ),
  );
  return results;
}
