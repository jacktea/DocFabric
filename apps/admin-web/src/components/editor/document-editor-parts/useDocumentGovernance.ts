import { useEffect, useId, useState } from "react";
import type { EditorSession } from "../../../editor/editorSession.ts";
import {
  contentSlugHint,
  isContentSlug,
} from "../../../services/contentSlug.ts";

/**
 * P8-T001: document-level governance metadata. Every control writes only this
 * metadata and never the editorial state, a Revision or the active Publication.
 */
export function useDocumentGovernance({
  s,
  onDocumentMutated,
  refresh,
}: {
  s: EditorSession;
  onDocumentMutated?: () => void;
  refresh: () => void;
}) {
  const [govOwner, setGovOwner] = useState<string | null>(null);
  const [govReviewDate, setGovReviewDate] = useState("");
  const [govExpirationDate, setGovExpirationDate] = useState("");
  const [govSlug, setGovSlug] = useState("");
  const [govBusy, setGovBusy] = useState(false);
  const [govError, setGovError] = useState("");
  const [govSaved, setGovSaved] = useState("");

  useEffect(() => {
    const governance = s.governance.value;
    setGovOwner(governance.ownerUserId);
    setGovReviewDate(governance.reviewDate ?? "");
    setGovExpirationDate(governance.expirationDate ?? "");
    setGovSlug(governance.slug ?? "");
    setGovError("");
    setGovSaved("");
  }, [s]);

  const governance = s.governance.value;
  const governanceFieldsId = useId();
  const governanceDirty =
    govSlug !== (governance.slug ?? "") ||
    govOwner !== governance.ownerUserId ||
    govReviewDate !== (governance.reviewDate ?? "") ||
    govExpirationDate !== (governance.expirationDate ?? "");

  const saveGovernance = async () => {
    if (govSlug !== (governance.slug ?? "") && !isContentSlug(govSlug)) {
      setGovError(contentSlugHint);
      return;
    }
    setGovBusy(true);
    setGovError("");
    setGovSaved("");
    try {
      await s.updateGovernance({
        ownerUserId: govOwner,
        reviewDate: govReviewDate || null,
        expirationDate: govExpirationDate || null,
        slug: govSlug !== (governance.slug ?? "") ? govSlug : undefined,
      });
      setGovSaved("治理设置已保存");
      onDocumentMutated?.();
      refresh();
    } catch (error) {
      setGovError((error as Error).message);
      refresh();
    } finally {
      setGovBusy(false);
    }
  };

  return {
    governance,
    governanceFieldsId,
    governanceDirty,
    govOwner,
    setGovOwner,
    govReviewDate,
    setGovReviewDate,
    govExpirationDate,
    setGovExpirationDate,
    govSlug,
    setGovSlug,
    govBusy,
    govError,
    setGovError,
    govSaved,
    setGovSaved,
    saveGovernance,
  };
}
