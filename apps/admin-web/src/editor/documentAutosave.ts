/**
 * Framework-agnostic Document autosave orchestration and Space workspace
 * seamless transition guard (P8-T030). Kept free of React/DOM dependencies so
 * Seam 1 behavior is deterministically testable under fake clocks in Node.
 */

import {
  AutosaveScheduler,
  DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
  DOCUMENT_AUTOSAVE_JITTER_RATIO,
  DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
  type AutosaveSchedulerOptions,
} from "./contentSessionPrimitives.ts";
import type { EditorSession } from "./editorSession.ts";

export function canAutoSaveSession(session: EditorSession): boolean {
  return (
    session.dirty &&
    session.writable &&
    !session.blocked &&
    !session.busy &&
    !session.offline &&
    !session.recoveryPending &&
    !session.conflict &&
    !session.pendingOperation &&
    !session.savingDraft
  );
}

export function canSilentSwitchSave(session: EditorSession): boolean {
  return (
    session.writable &&
    !session.offline &&
    !session.blocked &&
    !session.conflict &&
    !session.recoveryPending &&
    !session.busy &&
    !session.pendingOperation &&
    (session.dirty || session.savingDraft)
  );
}

export class DocumentAutosaveController {
  private readonly session: EditorSession;
  private readonly scheduler: AutosaveScheduler;
  private suspended = false;
  private disposed = false;
  private lastScheduledGen: number;
  private unsubscribeStructural: () => void;
  private unsubscribeContent: () => void;

  constructor(
    session: EditorSession,
    onTriggerSave: () => Promise<unknown> | void,
    options: AutosaveSchedulerOptions = {},
  ) {
    this.session = session;
    this.lastScheduledGen = session.dirty ? -1 : session.editGeneration;
    this.scheduler = new AutosaveScheduler(
      () => {
        if (!this.disposed && !this.suspended && canAutoSaveSession(session)) {
          void onTriggerSave();
        }
      },
      {
        delayMs: options.delayMs ?? DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
        maxWaitMs: options.maxWaitMs ?? DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
        jitterRatio: options.jitterRatio ?? DOCUMENT_AUTOSAVE_JITTER_RATIO,
        now: options.now,
        random: options.random,
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
      },
    );
    const handleEvent = () => this.sync();
    this.unsubscribeStructural = session.subscribe(handleEvent);
    this.unsubscribeContent = session.subscribeContent(handleEvent);
    this.sync();
  }

  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    this.sync();
  }

  sync(): void {
    if (this.disposed || this.suspended || !canAutoSaveSession(this.session)) {
      this.scheduler.cancel();
      if (!this.session.dirty) {
        this.lastScheduledGen = this.session.editGeneration;
      }
      return;
    }
    const gen = this.session.editGeneration;
    if (gen !== this.lastScheduledGen || !this.scheduler.pending) {
      this.lastScheduledGen = gen;
      this.scheduler.schedule();
    }
  }

  flushIfEligible(): void {
    this.session.flushRecovery();
    if (this.disposed || this.suspended || !canAutoSaveSession(this.session)) {
      return;
    }
    this.lastScheduledGen = this.session.editGeneration;
    this.scheduler.flushNow();
  }

  dispose(): void {
    this.disposed = true;
    this.scheduler.cancel();
    this.unsubscribeStructural();
    this.unsubscribeContent();
  }
}

export interface TransitionDirtyBridge {
  isDirty: () => boolean;
  canSilentSave?: () => boolean;
  silentSaveNow?: () => Promise<boolean>;
  saveNow: () => Promise<boolean>;
  discardNow: () => void;
  getBlockReason?: () => string;
}

export interface PendingWorkspaceTransition {
  label: string;
  run: () => void;
}

export type TransitionOutcome = "switched" | "superseded" | "fallback_modal";

export class WorkspaceTransitionGuard {
  private readonly getBridge: () => TransitionDirtyBridge | null;
  private readonly onFallbackModal: (
    transition: PendingWorkspaceTransition,
  ) => void;
  private readonly onSavingChange?: (saving: boolean) => void;
  private seq = 0;

  constructor(options: {
    getBridge: () => TransitionDirtyBridge | null;
    onFallbackModal: (transition: PendingWorkspaceTransition) => void;
    onSavingChange?: (saving: boolean) => void;
  }) {
    this.getBridge = options.getBridge;
    this.onFallbackModal = options.onFallbackModal;
    this.onSavingChange = options.onSavingChange;
  }

  async request(label: string, action: () => void): Promise<TransitionOutcome> {
    const seq = ++this.seq;
    const bridge = this.getBridge();
    if (!bridge?.isDirty()) {
      action();
      return "switched";
    }
    if (bridge.canSilentSave?.() && bridge.silentSaveNow) {
      this.onSavingChange?.(true);
      let savedOk = false;
      try {
        savedOk = await bridge.silentSaveNow();
      } catch {
        savedOk = false;
      } finally {
        if (seq === this.seq) {
          this.onSavingChange?.(false);
        }
      }
      if (seq !== this.seq) {
        return "superseded";
      }
      if (savedOk) {
        action();
        return "switched";
      }
      this.onFallbackModal({ label, run: action });
      return "fallback_modal";
    }
    this.onFallbackModal({ label, run: action });
    return "fallback_modal";
  }
}
