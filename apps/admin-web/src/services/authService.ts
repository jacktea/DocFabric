import { DEFAULT_API_BASE_URL, apiFetch } from "./http.ts";

export type AuthMethod = "oidc" | "password";
export type OrganizationRole =
  "administrator" | "editor" | "reviewer" | "viewer";

export interface AuthSession {
  principalId: string;
  displayName: string;
  email?: string;
  username?: string;
  organizationId: string;
  organizationName?: string;
  role?: OrganizationRole;
  authMethod?: AuthMethod;
  mustChangePassword?: boolean;
  expiresAt: string;
}

export interface AuthOrganization {
  organizationId: string;
  name: string;
  role: OrganizationRole;
  current: boolean;
}

export type PasswordLoginResult =
  | { status: "authenticated"; session: AuthSession }
  | {
      status: "organization_selection_required";
      selectionToken: string;
      organizations: AuthOrganization[];
    };

export interface AuthServiceError extends Error {
  status?: number;
  code?: string;
}

export function authError(status: number, body: unknown): AuthServiceError {
  const problem = (body ?? {}) as { code?: string };
  const messages: Record<string, string> = {
    UNAUTHENTICATED: "用户名、邮箱或密码不正确，或账号已被停用。",
    TOO_MANY_ATTEMPTS: "尝试次数过多，请稍后重试。",
    ORGANIZATION_ACCESS_DENIED: "该账号不属于所选组织。",
    LOGIN_SELECTION_INVALID: "组织选择已失效，请重新登录。",
    PASSWORD_CHANGE_REQUIRED: "请先修改临时密码。",
    PASSWORD_NOT_SET: "该账号没有本地密码，请使用组织 SSO。",
    ORGANIZATION_SWITCH_REQUIRES_LOGIN: "该组织需要通过 SSO 重新登录。",
    EMAIL_EXISTS: "该邮箱已存在账号。",
    USERNAME_EXISTS: "该用户名已被占用。",
    USER_HAS_OTHER_ORGANIZATIONS:
      "该账号还属于其他组织，资料、状态与密码只能由本人或平台运维处理。",
    CANNOT_DISABLE_SELF: "不能停用当前登录账号。",
    SELF_PASSWORD_RESET: "请在用户菜单中修改自己的密码。",
  };
  const message =
    (problem.code && messages[problem.code]) ??
    (status === 401
      ? "登录已失效，请重新登录。"
      : `请求失败（HTTP ${status}）。`);
  const err = new Error(message) as AuthServiceError;
  err.status = status;
  err.code = problem.code;
  return err;
}

const BASE = DEFAULT_API_BASE_URL;

async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ data: T; response: Response }> {
  const url = `${BASE}${path}`;
  const response = await apiFetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // status-only error remains visible
    }
    throw authError(response.status, body);
  }
  const data =
    response.status === 204 ? (undefined as T) : ((await response.json()) as T);
  return { data, response };
}

export function authorizeUrl(
  organizationId: string,
  returnTo?: string,
): string {
  const base = `${BASE}/auth/oidc/${encodeURIComponent(organizationId)}/authorize`;
  return returnTo ? `${base}?returnTo=${encodeURIComponent(returnTo)}` : base;
}

export const authService = {
  async getSession(): Promise<AuthSession | null> {
    const response = await apiFetch(`${BASE}/auth/session`, {
      headers: { Accept: "application/json" },
    });
    if (response.status === 401) return null;
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // status-only
      }
      throw authError(response.status, body);
    }
    return (await response.json()) as AuthSession;
  },

  async login(
    identifier: string,
    password: string,
    organizationId?: string,
  ): Promise<PasswordLoginResult> {
    const trimmed = identifier.trim();
    const credential = trimmed.includes("@")
      ? { email: trimmed.toLowerCase() }
      : { username: trimmed.toLowerCase() };
    const { data } = await request<PasswordLoginResult>("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        ...credential,
        password,
        ...(organizationId ? { organizationId } : {}),
      }),
    });
    return data;
  },

  async selectOrganization(
    selectionToken: string,
    organizationId: string,
  ): Promise<AuthSession> {
    const { data } = await request<AuthSession>("/auth/login/organization", {
      method: "POST",
      body: JSON.stringify({ selectionToken, organizationId }),
    });
    return data;
  },

  async listOrganizations(): Promise<AuthOrganization[]> {
    const { data } = await request<{ items: AuthOrganization[] }>(
      "/auth/organizations",
    );
    return data.items;
  },

  async switchOrganization(organizationId: string): Promise<AuthSession> {
    const { data } = await request<AuthSession>("/auth/session/organization", {
      method: "POST",
      body: JSON.stringify({ organizationId }),
    });
    return data;
  },

  async changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<AuthSession> {
    const { data } = await request<AuthSession>("/auth/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    return data;
  },

  async logout(): Promise<void> {
    await request<void>("/auth/logout", { method: "POST" });
  },
};
