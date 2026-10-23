import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/**
 * One Core connection for the whole admin session. ADR-009 has no login/SSO
 * operation, so the browser still needs a bearer credential — but it is
 * entered once and every view derives its Http service from this context
 * instead of asking again per feature. Credentials stay in page memory only;
 * nothing is written to browser storage, and a reload requires reconnecting.
 */
export interface CoreConnection {
  baseUrl: string;
  token: string;
  /**
   * Explicit Organization ID for entry points whose contract operation needs
   * one (OpenAPI has no organization-listing operation).
   */
  organizationId?: string;
}

export const DEFAULT_CORE_BASE_URL = "/api/v1";

interface CoreConnectionValue {
  connection: CoreConnection | null;
  connect: (next: CoreConnection) => void;
  disconnect: () => void;
}

const CoreConnectionContext = createContext<CoreConnectionValue>({
  connection: null,
  connect: () => {},
  disconnect: () => {},
});

export function CoreConnectionProvider({ children }: { children: ReactNode }) {
  const [connection, setConnection] = useState<CoreConnection | null>(null);
  const connect = useCallback(
    (next: CoreConnection) => setConnection({ ...next }),
    [],
  );
  const disconnect = useCallback(() => setConnection(null), []);
  const value = useMemo(
    () => ({ connection, connect, disconnect }),
    [connection, connect, disconnect],
  );
  return (
    <CoreConnectionContext.Provider value={value}>
      {children}
    </CoreConnectionContext.Provider>
  );
}

export function useCoreConnection() {
  return useContext(CoreConnectionContext);
}

/** Base URL for Http service constructors; views default to the relative root. */
export function coreBaseUrl(connection: CoreConnection | null): string {
  return connection?.baseUrl ?? DEFAULT_CORE_BASE_URL;
}

/** Header provider for Http service constructors that take `getHeaders`. */
export function coreHeaders(
  connection: CoreConnection | null,
): () => Record<string, string> {
  return (): Record<string, string> => {
    if (!connection?.token) return {};
    return { Authorization: `Bearer ${connection.token}` };
  };
}
