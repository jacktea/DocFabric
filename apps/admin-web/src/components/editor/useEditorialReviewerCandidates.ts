import { useCallback, useEffect, useState } from "react";
import type {
  EditorService,
  EditorialReviewerCandidate,
} from "../../services/editorService.ts";
import type { ReviewerCandidateOption } from "../members/memberDirectoryModel.ts";

export interface UseEditorialReviewerCandidatesResult {
  candidates: ReviewerCandidateOption[];
  loading: boolean;
  error: string;
  reload: () => void;
}

/**
 * Loads document-scoped reviewer candidates from the live reviewer-candidates
 * endpoint (only active Project members with approve permission for this
 * Document). Reused by submit, reassign and review-state assignment surfaces.
 */
export function useEditorialReviewerCandidates(
  service: EditorService,
  documentId: string,
  enabled = true,
): UseEditorialReviewerCandidatesResult {
  const [items, setItems] = useState<EditorialReviewerCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !documentId) {
      setLoading(false);
      return;
    }
    if (!service.listEditorialReviewerCandidates) {
      setItems([]);
      setError("");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError("");
    service
      .listEditorialReviewerCandidates(
        documentId,
        { limit: 100 },
        controller.signal,
      )
      .then((result) => {
        if (!alive || controller.signal.aborted) return;
        setItems(result.items);
        setError("");
      })
      .catch((err: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setItems([]);
        setError(
          err instanceof Error
            ? err.message
            : "无法读取该文档的可选审阅人，请重试。",
        );
      })
      .finally(() => {
        if (alive && !controller.signal.aborted) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [service, documentId, enabled, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  const candidates = items.map((item) => ({
    userId: item.userId,
    displayName: item.displayName,
    username: item.username ?? null,
  }));
  return { candidates, loading, error, reload };
}
