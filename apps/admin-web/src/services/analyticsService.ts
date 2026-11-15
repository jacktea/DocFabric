import type { components, operations } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

export type ProjectAnalytics = components["schemas"]["ProjectAnalytics"];
export type AnalyticsSiteReport = components["schemas"]["AnalyticsSiteReport"];
export type AnalyticsFilters = NonNullable<
  operations["getProjectAnalytics"]["parameters"]["query"]
>;

export async function getProjectAnalytics(
  projectId: string,
  filters: AnalyticsFilters,
  signal: AbortSignal,
): Promise<ProjectAnalytics> {
  const params = new URLSearchParams(filters);
  const response = await apiFetch(
    `${DEFAULT_API_BASE_URL}/projects/${encodeURIComponent(projectId)}/analytics?${params}`,
    {
      signal,
      headers: { Accept: "application/json, application/problem+json" },
    },
  );
  if (!response.ok)
    throw Object.assign(new Error("Analytics read failed"), {
      status: response.status,
    });
  return response.json();
}
