import { useEffect, useMemo, useRef, useState } from "react";
import type { EditorSession } from "../../../editor/editorSession.ts";
import type { DocumentHealth } from "../../../services/editorService.ts";
import { createTransferService } from "../../../services/transferService.ts";
import { syncMermaidCacheForKdocBody } from "../../../services/mermaidExportCache.ts";

/**
 * P8-T002: dependency health is a separate read. Its failure must not block
 * editing or saving, so it has an independent loading/error/retry state.
 * The mermaid export cache sync rides on the same draft snapshot version.
 */
export function useDocumentHealth({ s }: { s: EditorSession }) {
  const [health, setHealth] = useState<DocumentHealth | null>(null);
  const healthRef = useRef<DocumentHealth | null>(null);
  const [healthState, setHealthState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [healthRefreshing, setHealthRefreshing] = useState(false);
  const [healthAttempt, setHealthAttempt] = useState(0);
  const healthSnapshotVersion = s.snapshot.draft.value.workingCopyVersion;
  const healthEditorialState = s.snapshot.editorial.value.editorialState;
  const editorTransferService = useMemo(
    () => createTransferService(s.service.demo),
    [s.service.demo],
  );

  useEffect(() => {
    if (s.service.demo || !s.writable || s.offline) return;
    const controller = new AbortController();
    void syncMermaidCacheForKdocBody(
      editorTransferService,
      s.snapshot.document.projectId,
      s.snapshot.draft.value.body,
      controller.signal,
    );
    return () => {
      controller.abort();
    };
  }, [
    editorTransferService,
    s.service.demo,
    s.writable,
    s.offline,
    s.snapshot.document.projectId,
    healthSnapshotVersion,
    s.snapshot.draft.value.body,
  ]);

  useEffect(() => {
    let live = true;
    if (healthRef.current) {
      setHealthRefreshing(true);
    } else {
      setHealthState("loading");
    }
    s.service
      .getHealth(s.snapshot.document.documentId)
      .then((result) => {
        if (!live) return;
        healthRef.current = result;
        setHealth(result);
        setHealthState("ready");
        setHealthRefreshing(false);
      })
      .catch(() => {
        if (!live) return;
        healthRef.current = null;
        setHealth(null);
        setHealthState("error");
        setHealthRefreshing(false);
      });
    return () => {
      live = false;
    };
  }, [s, healthAttempt, healthSnapshotVersion, healthEditorialState]);

  return {
    health,
    healthState,
    healthRefreshing,
    healthAttempt,
    setHealthAttempt,
  };
}
