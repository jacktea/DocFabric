export interface AdaptivePollOptions {
  signal: AbortSignal;
  initialDelayMs?: number;
  maxDelayMs?: number;
  maxConsecutiveErrors?: number;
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

/**
 * Runs an immediate poll and schedules the next attempt only after the active
 * request settles, pausing while the page is hidden and circuit-breaking on
 * terminal errors (401/403/404) or excessive consecutive failures.
 */
export function startAdaptivePoll({
  signal,
  initialDelayMs = 500,
  maxDelayMs = 5000,
  maxConsecutiveErrors = 5,
  onError,
  isTerminalError = defaultIsTerminalPollError,
  poll,
}: AdaptivePollOptions): () => void {
  let active = true;
  let inFlight = false;
  let timer = 0;
  let delay = initialDelayMs;
  let consecutiveErrors = 0;
  let pausedForHidden =
    typeof document !== "undefined" && document.hidden === true;

  const isHidden = () =>
    typeof document !== "undefined" && document.hidden === true;

  const clearTimer = () => {
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
  };

  const scheduleNext = () => {
    if (!active || signal.aborted) return;
    if (isHidden()) {
      pausedForHidden = true;
      return;
    }
    clearTimer();
    timer = window.setTimeout(tick, delay);
    delay = Math.min(delay * 2, maxDelayMs);
  };

  const tick = () => {
    if (!active || signal.aborted || inFlight) return;
    if (isHidden()) {
      pausedForHidden = true;
      return;
    }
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
          active = false;
          shouldContinue = false;
        }
      })
      .finally(() => {
        inFlight = false;
        if (shouldContinue && active) {
          scheduleNext();
        }
      });
  };

  const handleVisibilityChange = () => {
    if (!active || signal.aborted) return;
    if (isHidden()) {
      pausedForHidden = true;
      clearTimer();
      return;
    }
    if (pausedForHidden) {
      pausedForHidden = false;
      tick();
    }
  };

  if (
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function"
  ) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  if (!pausedForHidden) {
    tick();
  }

  return () => {
    active = false;
    clearTimer();
    if (
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
  };
}
