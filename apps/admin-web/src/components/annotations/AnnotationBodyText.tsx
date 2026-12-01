import React from "react";
import type { DocumentAnnotationMentionSummary } from "../../services/annotationService.ts";
import { segmentAnnotationCommentBody } from "./annotationMentionModel.ts";

export interface AnnotationBodyTextProps {
  body: string;
  mentions?: readonly DocumentAnnotationMentionSummary[];
  className?: string;
}

/**
 * Pure-text annotation comment renderer with safe `@mention` pills.
 * Strictly avoids HTML injection / `dangerouslySetInnerHTML`.
 */
export const AnnotationBodyText: React.FC<AnnotationBodyTextProps> = ({
  body,
  mentions = [],
  className,
}) => {
  const segments = segmentAnnotationCommentBody(body, mentions);

  return (
    <p
      className={
        className ??
        "whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground"
      }
    >
      {segments.map((seg, idx) =>
        seg.kind === "mention" ? (
          <span
            key={`${idx}-${seg.mention?.userId ?? seg.text}`}
            data-testid="annotation-mention-badge"
            title={
              seg.mention
                ? `${seg.mention.displayName}${seg.mention.username ? ` (@${seg.mention.username})` : ""}`
                : seg.text
            }
            className="mx-0.5 inline-flex items-center rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground"
          >
            {seg.text}
          </span>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        ),
      )}
    </p>
  );
};
