// P8-T004 reader analytics browser helpers (ADR-047). The reader is a static
// export on its own origin (remote mode) or a same-origin private SSR runtime
// (private mode). In both cases the analytics gateway is
// /api/v1/public/sites/{siteId}/analytics/*; the private middleware proxies it
// to Core with the reader's own credential. Nothing here may block reading:
// every failure is swallowed and reported as a non-blocking UI state.

export interface ReaderAnalyticsConfig {
  /** P3-T022 managed same-origin gateway, already mount-prefixed. */
  analyticsEndpoint?: string;
  /** Static SSG export only: explicit Core origin and Site identity. */
  siteId?: string;
  /** Empty means same-origin SSR; otherwise the Core origin. */
  coreBaseUrl?: string;
  /** Managed entrypoint prefix for same-origin gateway calls (P3-T021). */
  mountPrefix?: string;
}

export interface FeedbackTally {
  helpfulVotes: number;
  totalVotes: number;
  helpfulRate: number | null;
}

export const VISITOR_COOKIE = "docfabric_reader_visitor";
export const VISITOR_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const SESSION_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function analyticsApiUrl(
  config: ReaderAnalyticsConfig,
  suffix: string,
): string {
  if (config.analyticsEndpoint) {
    return `${config.analyticsEndpoint.replace(/\/$/, "")}/${suffix}`;
  }
  const base = (config.coreBaseUrl ?? "").replace(/\/$/, "");
  const mountPrefix = config.mountPrefix ?? "";
  return `${mountPrefix}${base}/api/v1/public/sites/${config.siteId}/analytics/${suffix}`;
}

export function normalizeVisitorSession(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  return SESSION_PATTERN.test(value) ? value : null;
}

export function randomVisitorId(
  cryptoObject: Crypto = globalThis.crypto,
): string {
  const bytes = new Uint8Array(16);
  cryptoObject.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export interface VisitorSessionOptions {
  cookieValue?: string | null;
  setCookie?: (value: string) => void;
  sessionStore?: Pick<Storage, "getItem" | "setItem"> | null;
  cryptoObject?: Crypto;
}

// A first-party random anonymous session. The cookie is the primary store; a
// per-tab sessionStorage value is the fallback when cookies are blocked, and a
// fresh in-memory value is the final fallback. The value is only used to
// derive a Site+UTC-day scoped visitor key on Core.
export function ensureVisitorSession(options: VisitorSessionOptions): string {
  const cookie = normalizeVisitorSession(options.cookieValue);
  if (cookie) return cookie;
  let stored: string | null = null;
  try {
    stored = normalizeVisitorSession(
      options.sessionStore?.getItem(VISITOR_COOKIE) ?? null,
    );
  } catch {
    stored = null;
  }
  if (stored) {
    options.setCookie?.(stored);
    return stored;
  }
  const generated = randomVisitorId(options.cryptoObject);
  try {
    options.sessionStore?.setItem(VISITOR_COOKIE, generated);
  } catch {
    // Storage is optional; the in-memory value still deduplicates this page.
  }
  options.setCookie?.(generated);
  return generated;
}

export function cookieVisitorValue(cookieHeader: string): string | null {
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === VISITOR_COOKIE) return rest.join("=");
  }
  return null;
}

export function visitorCookie(value: string, secure: boolean): string {
  return `${VISITOR_COOKIE}=${value}; Path=/; Max-Age=${VISITOR_MAX_AGE_SECONDS}; SameSite=Lax${
    secure ? "; Secure" : ""
  }`;
}

export function utcDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/** Local per-day vote memory. `scope` is a viewer-side page scope (the reader
 * never learns the Site id in the managed runtime), not an internal identity. */
export function voteStorageKey(scope: string, day: string): string {
  return `docfabric.feedback.v1:${day}:${scope}`;
}

export type StoredVote = "helpful" | "not_helpful";

export function readStoredVote(
  storage: Pick<Storage, "getItem"> | null,
  key: string,
): StoredVote | null {
  try {
    const value = storage?.getItem(key);
    return value === "helpful" || value === "not_helpful" ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredVote(
  storage: Pick<Storage, "setItem"> | null,
  key: string,
  vote: StoredVote,
): void {
  try {
    storage?.setItem(key, vote);
  } catch {
    // Private browsing or a full store: the server still deduplicates.
  }
}

function parseTally(value: unknown): FeedbackTally | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const helpfulVotes = record.helpfulVotes;
  const totalVotes = record.totalVotes;
  const helpfulRate = record.helpfulRate;
  if (
    typeof helpfulVotes !== "number" ||
    !Number.isInteger(helpfulVotes) ||
    helpfulVotes < 0 ||
    typeof totalVotes !== "number" ||
    !Number.isInteger(totalVotes) ||
    totalVotes < helpfulVotes
  ) {
    return null;
  }
  if (
    helpfulRate !== null &&
    (typeof helpfulRate !== "number" || helpfulRate < 0 || helpfulRate > 1)
  ) {
    return null;
  }
  return {
    helpfulVotes,
    totalVotes,
    helpfulRate: helpfulRate as number | null,
  };
}

// Remote static exports are cross-origin and anonymous; the managed runtime
// is same-origin and must carry the reader's own credential to the gateway.
function requestCredentials(config: ReaderAnalyticsConfig): RequestCredentials {
  if (config.analyticsEndpoint) return "same-origin";
  return config.coreBaseUrl ? "omit" : "same-origin";
}

export async function reportPageView(
  config: ReaderAnalyticsConfig,
  route: string,
  session: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(analyticsApiUrl(config, "page-views"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ route, anonymousSessionId: session }),
      keepalive: true,
      credentials: requestCredentials(config),
      mode: "cors",
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function fetchFeedbackTally(
  config: ReaderAnalyticsConfig,
  route: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FeedbackTally | null> {
  try {
    const response = await fetchImpl(
      `${analyticsApiUrl(config, "feedback")}?route=${encodeURIComponent(route)}`,
      {
        headers: { accept: "application/json" },
        credentials: requestCredentials(config),
        mode: "cors",
      },
    );
    if (!response.ok) return null;
    return parseTally(await response.json());
  } catch {
    return null;
  }
}

export async function submitFeedback(
  config: ReaderAnalyticsConfig,
  route: string,
  helpful: boolean,
  session: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FeedbackTally | null> {
  try {
    const response = await fetchImpl(analyticsApiUrl(config, "feedback"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route,
        vote: helpful ? "helpful" : "not_helpful",
        anonymousSessionId: session,
      }),
      credentials: requestCredentials(config),
      mode: "cors",
    });
    if (!response.ok) return null;
    return parseTally(await response.json());
  } catch {
    return null;
  }
}
