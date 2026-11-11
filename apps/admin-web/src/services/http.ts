/**
 * One same-origin HTTP entry point for the console (P7-T008/ADR-043).
 * The browser session cookie is the only credential; no bearer token, API
 * base URL or Organization ID is collected from the user. A 401 from a
 * non-auth endpoint invalidates the session and returns the console to the
 * login page.
 */
export const DEFAULT_API_BASE_URL = "/api/v1";

/** Header callback for service constructors that still accept one. */
export const NO_HEADERS = (): Record<string, string> => ({});

export const UNAUTHORIZED_EVENT = "docfabric:unauthorized";
export const PASSWORD_CHANGE_EVENT = "docfabric:password-change-required";

export const unauthorizedEvent = () => new CustomEvent(UNAUTHORIZED_EVENT);
export const passwordChangeEvent = () => new CustomEvent(PASSWORD_CHANGE_EVENT);

/**
 * Fetch with credentials included. Authentication endpoints are allowed to
 * answer 401/403 without invalidating the console (wrong password, no
 * session, invalid selection); other endpoints signal the auth provider.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(input, {
    ...init,
    credentials: "include",
  });
  const url = typeof input === "string" ? input : input.toString();
  const authEndpoint = url.includes("/auth/");
  if (typeof window === "undefined") return response;
  if (!authEndpoint && response.status === 401) {
    window.dispatchEvent(unauthorizedEvent());
  }
  if (!authEndpoint && response.status === 403) {
    // Peek at a clone so the caller still owns the body.
    void response
      .clone()
      .json()
      .then((body: { code?: string } | null) => {
        if (body?.code === "PASSWORD_CHANGE_REQUIRED") {
          window.dispatchEvent(passwordChangeEvent());
        }
      })
      .catch(() => {});
  }
  return response;
}
