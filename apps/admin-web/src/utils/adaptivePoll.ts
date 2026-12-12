export interface AdaptivePollOptions {
  signal: AbortSignal;
  initialDelayMs?: number;
  maxDelayMs?: number;
  maxConsecutiveErrors?: number;
  /** Absolute attempt budget; the poll stops after this many attempts. */
  maxAttempts?: number;
  /**
   * `true` (default) runs the first poll immediately; `false` waits for
   * `initialDelayMs` first, which lets callers pair a foreground refresh with
   * a background revalidation poll without issuing two requests at once.
   */
  immediate?: boolean;
  onError?: (error: unknown) => void;
  isTerminalError?: (error: unknown) => boolean;
  /**
   * Executes one poll attempt. Return `false` to stop scheduling subsequent
   * polls (e.g., when a terminal job state is reached); return `true` or `void`
   * to continue polling with exponential backoff.
   */
  poll: () => Promise<boolean | void>;
}

function defaultIsTerminalPollError(error: unknown): boolean {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  if (status === 401 || status === 403 || status === 404) {
    return true;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return /\b(401|403|404)\b/.test(message);
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

/**
 * Runs a poll and schedules the next attempt only after the active request
 * settles, pausing while the page is hidden and circuit-breaking on terminal
 * errors (401/403/404), an absolute attempt budget, or excessive consecutive
 * failures. The returned stop function is idempotent and removes the
 * visibility listener, so component unmount always clears timers and
 * listeners (including StrictMode's discarded first mount).
 */
export function startAdaptivePoll({
  signal,
  initialDelayMs = 500,
  maxDelayMs = 5000,
  maxConsecutiveErrors = 5,
  maxAttempts,
  immediate = true,
  onError,
  isTerminalError = defaultIsTerminalPollError,
  poll,
}: AdaptivePollOptions): () => void {
  let active = true;
  let inFlight = false;
  let timer = 0;
  let delay = initialDelayMs;
  let attempts = 0;
  let consecutiveErrors = 0;
  let pausedForHidden = isDocumentHidden();

  const clearTimer = () => {
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
  };

  const stop = () => {
    if (!active) return;
    active = false;
    clearTimer();
    if (
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    signal.removeEventListener("abort", handleAbort);
  };

  const scheduleNext = () => {
    if (!active || signal.aborted) return;
    if (isDocumentHidden()) {
      pausedForHidden = true;
      return;
    }
    if (maxAttempts !== undefined && attempts >= maxAttempts) {
      stop();
      return;
    }
    clearTimer();
    timer = window.setTimeout(tick, delay);
    delay = Math.min(delay * 2, maxDelayMs);
  };

  const tick = () => {
    if (!active || signal.aborted || inFlight) return;
    if (isDocumentHidden()) {
      pausedForHidden = true;
      return;
    }
    if (maxAttempts !== undefined && attempts >= maxAttempts) {
      stop();
      return;
    }
    attempts += 1;
    inFlight = true;
    let shouldContinue = true;
    void Promise.resolve()
      .then(() => poll())
      .then((res) => {
        consecutiveErrors = 0;
        if (res === false) {
          shouldContinue = false;
        }
      })
      .catch((error: unknown) => {
        consecutiveErrors += 1;
        onError?.(error);
        if (
          isTerminalError(error) ||
          consecutiveErrors >= maxConsecutiveErrors
        ) {
          shouldContinue = false;
        }
      })
      .finally(() => {
        inFlight = false;
        if (!shouldContinue) {
          stop();
        } else if (active) {
          scheduleNext();
        }
      });
  };

  function handleAbort() {
    stop();
  }

  function handleVisibilityChange() {
    if (!active || signal.aborted) return;
    if (isDocumentHidden()) {
      pausedForHidden = true;
      clearTimer();
      return;
    }
    if (pausedForHidden) {
      pausedForHidden = false;
      tick();
    }
  }

  if (signal.aborted) {
    stop();
    return stop;
  }
  signal.addEventListener("abort", handleAbort, { once: true });
  if (
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function"
  ) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  if (!pausedForHidden) {
    if (immediate) {
      tick();
    } else {
      scheduleNext();
    }
  }

  return stop;
}
