/**
 * Shared headless session primitives for Document, FAQ, and Snippet authoring.
 * Zero React or DOM dependencies so state machines stay unit-testable in Node.
 */

export type DocumentMutationKind =
  | "draft_saved"
  | "submitted"
  | "approved"
  | "returned"
  | "archived"
  | "restored_from_revision"
  | "governance_updated"
  | "variant_changed"
  | "document_changed";

export interface DocumentMutationEvent {
  projectId: string;
  spaceId?: string;
  documentId: string;
  locale?: string;
  kind: DocumentMutationKind;
}

export type DocumentMutationListener = (event: DocumentMutationEvent) => void;

/**
 * In-process workspace pub/sub channel so editorial and draft mutations notify
 * mounted tree views without 4-level `onDocumentMutated` prop drilling.
 */
export class WorkspaceMutationChannel {
  private listeners = new Set<DocumentMutationListener>();

  subscribe(listener: DocumentMutationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: DocumentMutationEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures so one UI listener never blocks siblings.
      }
    }
  }
}

export const documentMutationChannel = new WorkspaceMutationChannel();

export function emitDocumentMutation(event: DocumentMutationEvent): void {
  documentMutationChannel.emit(event);
}

export function subscribeDocumentMutations(
  listener: DocumentMutationListener,
): () => void {
  return documentMutationChannel.subscribe(listener);
}

/**
 * Two-channel listener base mirroring EditorSession (P8-T019):
 * structural/save-state updates trigger immediate re-renders while high-frequency
 * body edits notify only throttled content listeners.
 */
export class DualChannelNotifier {
  private structuralListeners = new Set<() => void>();
  private contentListeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.structuralListeners.add(listener);
    return () => {
      this.structuralListeners.delete(listener);
    };
  }

  subscribeContent(listener: () => void): () => void {
    this.contentListeners.add(listener);
    return () => {
      this.contentListeners.delete(listener);
    };
  }

  protected notify(): void {
    for (const listener of [...this.structuralListeners]) {
      listener();
    }
  }

  protected notifyContent(): void {
    for (const listener of [...this.contentListeners]) {
      listener();
    }
  }
}

export const DOCUMENT_AUTOSAVE_DEBOUNCE_MS = 2_800;
export const DOCUMENT_AUTOSAVE_MAX_WAIT_MS = 20_000;
export const DOCUMENT_AUTOSAVE_JITTER_RATIO = 0.15;

export interface AutosaveSchedulerOptions {
  delayMs?: number;
  maxWaitMs?: number;
  jitterRatio?: number;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * Framework-agnostic debounced autosave scheduler supporting stop-typing
 * debounce, bounded maxWait floor flush, and optional jitter dispersion.
 */
export class AutosaveScheduler {
  private readonly onFlush: () => void;
  private readonly delayMs: number;
  private readonly maxWaitMs: number;
  private readonly jitterRatio: number;
  private readonly random: () => number;
  private readonly setTimer: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onFlush: () => void, options: AutosaveSchedulerOptions = {}) {
    this.onFlush = onFlush;
    this.delayMs = options.delayMs ?? 1200;
    this.maxWaitMs = options.maxWaitMs ?? 0;
    this.jitterRatio = options.jitterRatio ?? 0;
    this.random = options.random ?? Math.random;
    this.setTimer =
      options.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimer =
      options.clearTimer ?? ((id) => globalThis.clearTimeout(id));
  }

  get pending(): boolean {
    return this.timer !== null || this.maxWaitTimer !== null;
  }

  private jitteredDelay(baseMs: number): number {
    if (baseMs <= 0 || this.jitterRatio <= 0) return baseMs;
    const offset = (this.random() * 2 - 1) * this.jitterRatio;
    return Math.max(0, Math.round(baseMs * (1 + offset)));
  }

  private clearDebounce(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private clearMaxWait(): void {
    if (this.maxWaitTimer !== null) {
      this.clearTimer(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
  }

  private fire(): void {
    this.cancel();
    this.onFlush();
  }

  schedule(): void {
    this.clearDebounce();
    if (this.maxWaitMs > 0 && this.maxWaitTimer === null) {
      this.maxWaitTimer = this.setTimer(
        () => this.fire(),
        this.jitteredDelay(this.maxWaitMs),
      );
    }
    this.timer = this.setTimer(
      () => this.fire(),
      this.jitteredDelay(this.delayMs),
    );
  }

  cancel(): void {
    this.clearDebounce();
    this.clearMaxWait();
  }

  flushNow(): void {
    this.fire();
  }
}

export type RevisionNumbered = { readonly revision: number };

export interface ReviewSelectionState<TRev extends RevisionNumbered> {
  targetKind: "revision" | "draft";
  targetRev: TRev | null;
  baseRev: TRev | null;
  switchError: string;
}

export interface OpenReviewSelectionOptions {
  targetKind: "revision" | "draft";
  revisionNumber?: number;
  baseRevisionNumber?: number | null;
  approvedRevision: number | null;
  preferredTargetRevision?: number | null;
}

export interface InitialReviewSelectionResult<TRev extends RevisionNumbered> {
  state: ReviewSelectionState<TRev>;
  missingTargetNum: number | null;
  missingBaseNum: number | null;
}

export function sortRevisionsAsc<TRev extends RevisionNumbered>(
  revisions: readonly TRev[],
): TRev[] {
  return [...revisions].sort((a, b) => a.revision - b.revision);
}

function defaultBaseNumber<TRev extends RevisionNumbered>(
  sortedAsc: readonly TRev[],
  targetNum: number | undefined,
  approvedRevision: number | null,
): number | null {
  if (approvedRevision !== null && approvedRevision !== targetNum) {
    return approvedRevision;
  }
  if (targetNum !== undefined) {
    const idx = sortedAsc.findIndex((r) => r.revision === targetNum);
    if (idx > 0) return sortedAsc[idx - 1].revision;
  }
  return null;
}

/**
 * Compute initial target/base revision selection identically across Document,
 * FAQ, and Snippet review workbenches.
 */
export function computeInitialReviewSelection<TRev extends RevisionNumbered>(
  revisions: readonly TRev[],
  opts: OpenReviewSelectionOptions,
): InitialReviewSelectionResult<TRev> {
  const sortedAsc = sortRevisionsAsc(revisions);
  const latestRevision =
    sortedAsc.length > 0 ? sortedAsc[sortedAsc.length - 1].revision : null;

  if (opts.targetKind === "draft") {
    const baseNum =
      opts.baseRevisionNumber !== undefined
        ? opts.baseRevisionNumber
        : (opts.approvedRevision ?? latestRevision);
    const baseRev =
      baseNum !== null
        ? (revisions.find((r) => r.revision === baseNum) ?? null)
        : null;
    return {
      state: {
        targetKind: "draft",
        targetRev: null,
        baseRev,
        switchError: "",
      },
      missingTargetNum: null,
      missingBaseNum: baseNum !== null && !baseRev ? baseNum : null,
    };
  }

  const targetNum =
    opts.revisionNumber ??
    opts.preferredTargetRevision ??
    opts.approvedRevision ??
    latestRevision ??
    undefined;
  const targetRev =
    targetNum !== undefined
      ? (revisions.find((r) => r.revision === targetNum) ?? null)
      : null;

  const baseNum =
    opts.baseRevisionNumber !== undefined
      ? opts.baseRevisionNumber
      : defaultBaseNumber(sortedAsc, targetNum, opts.approvedRevision);
  const baseRev =
    baseNum !== null && baseNum !== undefined
      ? (revisions.find((r) => r.revision === baseNum) ?? null)
      : null;

  return {
    state: {
      targetKind: "revision",
      targetRev,
      baseRev,
      switchError: "",
    },
    missingTargetNum: targetNum !== undefined && !targetRev ? targetNum : null,
    missingBaseNum:
      baseNum !== null && baseNum !== undefined && !baseRev ? baseNum : null,
  };
}

export function selectReviewTarget<TRev extends RevisionNumbered>(
  current: ReviewSelectionState<TRev>,
  revisions: readonly TRev[],
  nextValue: string,
  approvedRevision: number | null,
): ReviewSelectionState<TRev> {
  const sortedAsc = sortRevisionsAsc(revisions);
  if (nextValue === "__draft__") {
    let baseRev = current.baseRev;
    if (!baseRev) {
      const latestRevision =
        sortedAsc.length > 0 ? sortedAsc[sortedAsc.length - 1].revision : null;
      const fallbackNum = approvedRevision ?? latestRevision;
      baseRev =
        fallbackNum !== null
          ? (revisions.find((r) => r.revision === fallbackNum) ?? null)
          : null;
    }
    return {
      targetKind: "draft",
      targetRev: null,
      baseRev,
      switchError: "",
    };
  }

  const nextNum = Number(nextValue);
  if (!Number.isInteger(nextNum) || nextNum <= 0) {
    return current;
  }
  const nextTarget = revisions.find((r) => r.revision === nextNum) ?? null;
  if (!nextTarget) {
    return {
      ...current,
      switchError: `未找到修订 #${nextNum}`,
    };
  }
  const nextBaseNum = defaultBaseNumber(sortedAsc, nextNum, approvedRevision);
  const nextBase =
    nextBaseNum !== null
      ? (revisions.find((r) => r.revision === nextBaseNum) ?? null)
      : null;
  return {
    targetKind: "revision",
    targetRev: nextTarget,
    baseRev: nextBase,
    switchError: "",
  };
}

export function selectReviewBase<TRev extends RevisionNumbered>(
  current: ReviewSelectionState<TRev>,
  revisions: readonly TRev[],
  nextValue: string,
): ReviewSelectionState<TRev> {
  if (nextValue === "__initial__") {
    return {
      ...current,
      baseRev: null,
      switchError: "",
    };
  }
  const nextNum = Number(nextValue);
  if (!Number.isInteger(nextNum) || nextNum <= 0) {
    return current;
  }
  const nextBase = revisions.find((r) => r.revision === nextNum) ?? null;
  if (!nextBase) {
    return {
      ...current,
      switchError: `未找到基准修订 #${nextNum}`,
    };
  }
  return {
    ...current,
    baseRev: nextBase,
    switchError: "",
  };
}
