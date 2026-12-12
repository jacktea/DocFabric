import { errorMessage, errorStatus } from "../components/common/listStates.ts";

/**
 * Optional/auxiliary reads (navigation labels, category pickers, space trees,
 * asset versions) must degrade visibly but recoverably:
 * - 404 means "no such optional resource": empty is the correct state and no
 *   user-facing error is needed.
 * - 401/403 mean authorization changed: the caller must stop showing private
 *   data and surface a permission message.
 * - 5xx/network failures are transient and must stay retryable instead of
 *   being cached as a permanent empty/null result.
 */
export function isOptionalResourceMissing(error: unknown): boolean {
  return errorStatus(error) === 404;
}

export function isOptionalAuthFailure(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 401 || status === 403;
}

export function optionalLoadFailure(
  error: unknown,
  subject: string,
): string | null {
  const status = errorStatus(error);
  if (status === 404) return null;
  if (status === 401) return "登录已失效，请重新登录后重试。";
  if (status === 403) return `当前账号无权读取${subject}，请检查权限后重试。`;
  if (status !== undefined && status >= 500)
    return `${subject}暂时不可用（HTTP ${status}），请稍后重试。`;
  if (status !== undefined)
    return `${subject}读取失败（HTTP ${status}）：${errorMessage(error)}`;
  return `${subject}加载失败：${errorMessage(error)}`;
}
