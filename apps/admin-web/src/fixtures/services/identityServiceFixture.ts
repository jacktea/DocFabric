// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import type {
  IdentityService,
  CoreIdentityProvider,
  CoreIdentityProviderWrite,
  IdentityAccountPage,
  CoreIdentityAccount,
} from "../../services/identityService.ts";
import { identityHttpError } from "../../services/identityService.ts";

export class FixtureIdentityService implements IdentityService {
  readonly demo = true;
  private state: FixtureIdentityState | null = null;
  private counter = 0;

  constructor() {
    this.state = {
      provider: {
        organizationId: FIXTURE_IDENTITY_ORGANIZATION,
        issuer: "https://idp.example.com",
        clientId: "docfabric-admin",
        hasClientSecret: true,
        callbackUrl: "https://docs.example.com/auth/oidc/callback",
        allowedReturnUrls: [
          "https://docs.example.com/admin",
          "https://docs.example.com/teams",
        ],
        enabled: true,
      },
      etag: '"identity-idp-0"',
      subject: "00u-fixture-admin",
      accounts: [
        {
          userId: "user-admin",
          displayName: FIXTURE_MEMBERS["user-admin"],
          subject: "00u-fixture-admin",
          linkedAt: "2026-11-01T09:00:00Z",
        },
      ],
    };
  }

  private nextEtag(): string {
    return `"identity-idp-${this.counter++}"`;
  }

  authorizeUrl(organizationId: string, returnTo: string): string {
    return `/api/v1/auth/oidc/${organizationId}/authorize?returnTo=${encodeURIComponent(returnTo)}`;
  }

  async logout(_signal?: AbortSignal): Promise<void> {
    // The fixture has no real browser session; logout is a no-op.
  }

  async getProvider(
    organizationId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider> | null> {
    if (
      !this.state ||
      this.state.provider.organizationId !== organizationId ||
      organizationId !== FIXTURE_IDENTITY_ORGANIZATION
    )
      return null;
    return {
      value: structuredClone(this.state.provider),
      etag: this.state.etag,
    };
  }

  async saveProvider(
    organizationId: string,
    input: CoreIdentityProviderWrite,
    etag: string | null,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider>> {
    if (organizationId !== FIXTURE_IDENTITY_ORGANIZATION)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (!input.issuer.startsWith("https://"))
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    if (input.allowedReturnUrls.some((url) => !url.startsWith("https://")))
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");

    if (!this.state) {
      if (etag !== null)
        throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
      this.state = {
        provider: {
          organizationId,
          issuer: input.issuer,
          clientId: input.clientId,
          hasClientSecret: Boolean(input.clientSecret?.trim()),
          callbackUrl: input.callbackUrl,
          allowedReturnUrls: [...input.allowedReturnUrls],
          enabled: input.enabled,
        },
        etag: this.nextEtag(),
        subject: "",
        accounts: [],
      };
      return {
        value: structuredClone(this.state.provider),
        etag: this.state.etag,
      };
    }
    if (etag === null)
      throw identityHttpError(
        409,
        { code: "IDENTITY_PROVIDER_EXISTS" },
        "fixture",
      );
    if (etag !== this.state.etag)
      throw identityHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    this.state.provider = {
      ...this.state.provider,
      issuer: input.issuer,
      clientId: input.clientId,
      callbackUrl: input.callbackUrl,
      allowedReturnUrls: [...input.allowedReturnUrls],
      enabled: input.enabled,
      hasClientSecret:
        this.state.provider.hasClientSecret ||
        Boolean(input.clientSecret?.trim()),
    };
    this.state.etag = this.nextEtag();
    return {
      value: structuredClone(this.state.provider),
      etag: this.state.etag,
    };
  }

  async deleteProvider(
    organizationId: string,
    etag: string,
    _signal?: AbortSignal,
  ): Promise<void> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (etag !== this.state.etag)
      throw identityHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    if (this.state.accounts.length > 0)
      throw identityHttpError(
        409,
        { code: "IDENTITY_PROVIDER_HAS_ACCOUNTS" },
        "fixture",
      );
    this.state = null;
  }

  async listAccounts(
    organizationId: string,
    _options: { cursor?: string; limit?: number } = {},
    _signal?: AbortSignal,
  ): Promise<IdentityAccountPage> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      return { items: [], nextCursor: null };
    return {
      items: structuredClone(
        [...this.state.accounts].sort((a, b) =>
          a.userId.localeCompare(b.userId),
        ),
      ),
      nextCursor: null,
    };
  }

  async bindAccount(
    organizationId: string,
    userId: string,
    subject: string,
    _signal?: AbortSignal,
  ): Promise<CoreIdentityAccount> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    const trimmed = subject.trim();
    if (!userId.trim() || !trimmed)
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    const displayName = FIXTURE_MEMBERS[userId];
    if (!displayName)
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    if (
      this.state.accounts.some(
        (account) => account.subject === trimmed && account.userId !== userId,
      )
    )
      throw identityHttpError(
        409,
        { code: "SUBJECT_ALREADY_LINKED" },
        "fixture",
      );
    const account: CoreIdentityAccount = {
      userId,
      displayName,
      subject: trimmed,
      linkedAt: new Date().toISOString(),
    };
    this.state.accounts = [
      ...this.state.accounts.filter((entry) => entry.userId !== userId),
      account,
    ];
    return structuredClone(account);
  }

  async unbindAccount(
    organizationId: string,
    userId: string,
    _signal?: AbortSignal,
  ): Promise<void> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (!this.state.accounts.some((account) => account.userId === userId))
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    this.state.accounts = this.state.accounts.filter(
      (account) => account.userId !== userId,
    );
  }
}

const FIXTURE_MEMBERS: Record<string, string> = {
  "user-admin": "李文华",
  "user-editor-1": "王敏",
  "user-reviewer": "陈静",
  "user-viewer": "赵晓",
};

export const FIXTURE_IDENTITY_ORGANIZATION = "org-1";

interface FixtureIdentityState {
  provider: CoreIdentityProvider;
  etag: string;
  subject: string;
  accounts: CoreIdentityAccount[];
}
