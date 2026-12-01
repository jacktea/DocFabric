import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, ConsoleIcon, Textarea } from "@docfabric/ui";
import type { DocumentAnnotationMentionCandidate } from "../../services/annotationService.ts";
import {
  applyMentionCandidate,
  detectActiveMentionQuery,
  reconcileMentionedUserIds,
  type ActiveMentionQuery,
} from "./annotationMentionModel.ts";

export interface AnnotationMentionTextareaProps {
  id?: string;
  value: string;
  onChange: (nextValue: string, mentionedUserIds: string[]) => void;
  fetchCandidates: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<DocumentAnnotationMentionCandidate[]>;
  disabled?: boolean;
  placeholder?: string;
  rows?: number;
  ariaLabel?: string;
  autoFocus?: boolean;
  className?: string;
  testId?: string;
  onSubmitShortcut?: () => void;
  onEscape?: () => void;
}

/**
 * Plain-text comment input supporting `@` mention autocomplete with
 * keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Escape`) and
 * `Cmd/Ctrl+Enter` submit shortcut.
 */
export const AnnotationMentionTextarea: React.FC<
  AnnotationMentionTextareaProps
> = ({
  id,
  value,
  onChange,
  fetchCandidates,
  disabled = false,
  placeholder = "输入批注内容，输入 @ 可提及具备阅读权限的成员…",
  rows = 3,
  ariaLabel = "批注内容",
  autoFocus = false,
  className,
  testId,
  onSubmitShortcut,
  onEscape,
}) => {
  const listboxId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selectedCandidatesRef = useRef<
    Map<string, DocumentAnnotationMentionCandidate>
  >(new Map());

  const [activeMention, setActiveMention] = useState<ActiveMentionQuery | null>(
    null,
  );
  const [candidates, setCandidates] = useState<
    DocumentAnnotationMentionCandidate[]
  >([]);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState("");
  const [highlightIndex, setHighlightIndex] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number>(0);

  const popupOpen = !disabled && activeMention !== null;

  useEffect(() => {
    if (!autoFocus || disabled) return;
    const idTimer = window.setTimeout(() => {
      textareaRef.current?.focus({ preventScroll: true });
    }, 10);
    return () => window.clearTimeout(idTimer);
  }, [autoFocus, disabled]);

  const closePopup = useCallback(() => {
    setActiveMention(null);
    setCandidates([]);
    setFetchError("");
    setHighlightIndex(0);
    abortRef.current?.abort();
    abortRef.current = null;
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = 0;
    }
  }, []);

  useEffect(() => () => closePopup(), [closePopup]);

  useEffect(() => {
    if (!activeMention || disabled) return;
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setFetchError("");

    debounceRef.current = window.setTimeout(() => {
      fetchCandidates(activeMention.query, controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          setCandidates(items);
          setHighlightIndex(0);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setCandidates([]);
          setFetchError(
            err instanceof Error ? err.message : "加载 @提及 候选人失败",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 80);

    return () => {
      window.clearTimeout(debounceRef.current);
      controller.abort();
    };
  }, [activeMention, disabled, fetchCandidates]);

  const syncActiveMentionFromElement = (
    nextText: string,
    el: HTMLTextAreaElement | null,
  ) => {
    const cursor = el?.selectionStart ?? nextText.length;
    const detected = detectActiveMentionQuery(nextText, cursor);
    if (!detected) {
      if (activeMention !== null) closePopup();
      return;
    }
    setActiveMention(detected);
  };

  const selectCandidate = useCallback(
    (candidate: DocumentAnnotationMentionCandidate) => {
      if (!activeMention) return;
      selectedCandidatesRef.current.set(candidate.userId, candidate);
      const { nextText, nextCursorPos } = applyMentionCandidate(
        value,
        activeMention,
        candidate,
      );
      const ids = reconcileMentionedUserIds(
        nextText,
        selectedCandidatesRef.current,
      );
      onChange(nextText, ids);
      closePopup();

      const restoreCursor = () => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(nextCursorPos, nextCursorPos);
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(restoreCursor);
      } else {
        restoreCursor();
      }
    },
    [activeMention, closePopup, onChange, value],
  );

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value;
    const ids = reconcileMentionedUserIds(
      nextValue,
      selectedCandidatesRef.current,
    );
    onChange(nextValue, ids);
    syncActiveMentionFromElement(nextValue, e.target);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      closePopup();
      onSubmitShortcut?.();
      return;
    }

    if (popupOpen) {
      if (e.key === "ArrowDown" && candidates.length > 0) {
        e.preventDefault();
        setHighlightIndex((prev) => (prev + 1) % candidates.length);
        return;
      }
      if (e.key === "ArrowUp" && candidates.length > 0) {
        e.preventDefault();
        setHighlightIndex(
          (prev) => (prev - 1 + candidates.length) % candidates.length,
        );
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && candidates.length > 0) {
        e.preventDefault();
        const chosen = candidates[highlightIndex] ?? candidates[0];
        if (chosen) selectCandidate(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePopup();
        return;
      }
    } else if (e.key === "Escape" && onEscape) {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
    }
  };

  const activeCandidate =
    popupOpen && candidates.length > 0
      ? (candidates[highlightIndex] ?? candidates[0])
      : null;
  const hasSelectableOptions = popupOpen && candidates.length > 0;

  return (
    <div className="relative">
      <Textarea
        ref={textareaRef}
        id={id}
        rows={rows}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-controls={popupOpen ? listboxId : undefined}
        aria-activedescendant={
          activeCandidate
            ? `${listboxId}-opt-${activeCandidate.userId}`
            : undefined
        }
        data-testid={testId}
        className={className ?? "min-h-[72px] resize-y text-xs leading-relaxed"}
        onChange={handleChange}
        onClick={(e) => syncActiveMentionFromElement(value, e.currentTarget)}
        onKeyUp={(e) => {
          if (
            e.key === "ArrowLeft" ||
            e.key === "ArrowRight" ||
            e.key === "Home" ||
            e.key === "End"
          ) {
            syncActiveMentionFromElement(value, e.currentTarget);
          }
        }}
        onKeyDown={handleKeyDown}
      />

      {popupOpen && (
        <div
          id={listboxId}
          /*
           * P2-T120: `role="listbox"` implies `aria-required-children` of
           * `role="option"`. While loading or when the query matches nobody the
           * popup renders a status line instead, so the listbox role must be
           * dropped (axe `aria-required-children`, critical) and the container
           * becomes a plain `role="status"` region announcing the same text.
           */
          role={hasSelectableOptions ? "listbox" : "status"}
          aria-label={hasSelectableOptions ? "可 @提及 的文档成员" : undefined}
          aria-live={hasSelectableOptions ? undefined : "polite"}
          data-testid="annotation-mention-listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-52 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {loading && candidates.length === 0 ? (
            <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground">
              <ConsoleIcon name="hourglass" size={13} />
              <span>正在检索可访问成员…</span>
            </div>
          ) : fetchError ? (
            <div className="px-2.5 py-2 text-xs text-destructive">
              {fetchError}
            </div>
          ) : candidates.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-muted-foreground">
              未找到具备此文档阅读权限的匹配成员
            </div>
          ) : (
            candidates.map((candidate, idx) => {
              const selected = idx === highlightIndex;
              return (
                <Button
                  key={candidate.userId}
                  id={`${listboxId}-opt-${candidate.userId}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  variant={selected ? "secondary" : "ghost"}
                  size="sm"
                  data-testid={`annotation-mention-option-${candidate.userId}`}
                  className="h-auto w-full justify-between px-2.5 py-1.5 text-left text-xs font-normal"
                  onMouseDown={(event) => {
                    // Prevent textarea blur before selection completes.
                    event.preventDefault();
                    selectCandidate(candidate);
                  }}
                >
                  <span className="truncate font-medium text-foreground">
                    {candidate.displayName}
                  </span>
                  {candidate.username && (
                    <span className="ml-2 shrink-0 font-mono text-[11px] text-muted-foreground">
                      @{candidate.username}
                    </span>
                  )}
                </Button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
