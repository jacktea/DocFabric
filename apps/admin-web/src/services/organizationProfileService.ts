import { createCoreClient, type components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

export type OrganizationProfile = components["schemas"]["OrganizationProfile"];
export type UpdateOrganizationProfile =
  components["schemas"]["UpdateOrganizationProfile"];

export interface OrganizationProfileScope {
  organizationId: string;
  principalId: string;
}

type ProfileProblem = components["schemas"]["Problem"] &
  Partial<Pick<components["schemas"]["InvalidProblem"], "errors">>;

export interface TaggedOrganizationProfile {
  profile: OrganizationProfile;
  etag: string;
}

export class OrganizationProfileError extends Error {
  constructor(
    public readonly status: number,
    public readonly problem: ProfileProblem | undefined,
  ) {
    super(`Organization profile request failed (${status})`);
  }
}

const client = createCoreClient({
  baseUrl: DEFAULT_API_BASE_URL,
  fetch: (request) => apiFetch(request),
});

function tagged(
  scope: OrganizationProfileScope,
  data: OrganizationProfile | undefined,
  error: ProfileProblem | undefined,
  response: Response,
): TaggedOrganizationProfile {
  if (!response.ok) throw new OrganizationProfileError(response.status, error);
  const etag = response.headers.get("ETag");
  if (
    data?.organizationId !== scope.organizationId ||
    data.authorization.principalId !== scope.principalId ||
    !etag ||
    !/^"[^"]*"$/.test(etag)
  ) {
    throw new Error("Invalid Organization profile response");
  }
  return { profile: data, etag };
}

export interface OrganizationProfileService {
  read(
    scope: OrganizationProfileScope,
    signal: AbortSignal,
  ): Promise<TaggedOrganizationProfile>;
  update(
    scope: OrganizationProfileScope,
    etag: string,
    body: UpdateOrganizationProfile,
    signal: AbortSignal,
  ): Promise<TaggedOrganizationProfile>;
}

const route = "/organizations/{organizationId}";

export const organizationProfileService: OrganizationProfileService = {
  async read(scope: OrganizationProfileScope, signal: AbortSignal) {
    const { data, error, response } = await client.GET(route, {
      params: { path: { organizationId: scope.organizationId } },
      signal,
    });
    return tagged(scope, data, error, response);
  },

  async update(
    scope: OrganizationProfileScope,
    etag: string,
    body: UpdateOrganizationProfile,
    signal: AbortSignal,
  ) {
    const { data, error, response } = await client.PATCH(route, {
      params: {
        path: { organizationId: scope.organizationId },
        header: { "If-Match": etag },
      },
      body,
      signal,
    });
    return tagged(scope, data, error, response);
  },
};
