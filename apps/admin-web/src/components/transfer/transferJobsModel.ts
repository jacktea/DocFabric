import type { TransferJob } from "../../services/transferService.ts";

/**
 * Merges a background poll (first page only) into the list the user already
 * extended with "加载更多". The poll must refresh rows it returned but must
 * never drop rows loaded from later cursor pages; otherwise the list visually
 * resets to page 1 every poll interval.
 */
export function mergeTransferJobPoll(
  previous: readonly TransferJob[],
  polledPage: readonly TransferJob[],
  preserveLoadedPages: boolean,
): TransferJob[] {
  if (!preserveLoadedPages) return [...polledPage];
  const polledIds = new Set(polledPage.map((job) => job.jobId));
  return [
    ...polledPage,
    ...previous.filter((job) => !polledIds.has(job.jobId)),
  ];
}
