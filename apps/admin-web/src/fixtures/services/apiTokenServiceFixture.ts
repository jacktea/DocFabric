// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { components } from "@docfabric/core-client";
import type {
  ApiTokenService,
  OrganizationApiTokenList,
  CreateOrganizationApiToken,
  OrganizationApiTokenSecret,
} from "../../services/apiTokenService.ts";

export class FixtureApiTokenService implements ApiTokenService {
  readonly demo = true;
  private tokens: OrganizationApiToken[] = [];

  async list(
    _organizationId: string,
    _cursor?: string,
    _limit = 100,
    _signal?: AbortSignal,
  ): Promise<OrganizationApiTokenList> {
    return {
      items: this.tokens.map((token) => ({ ...token })),
      nextCursor: null,
    };
  }

  async create(
    organizationId: string,
    input: CreateOrganizationApiToken,
    _signal?: AbortSignal,
  ): Promise<OrganizationApiTokenSecret> {
    const tokenId = `tok-${Date.now()}`;
    const now = new Date();
    const apiToken: OrganizationApiToken = {
      tokenId,
      organizationId,
      userId: input.userId,
      userDisplayName: input.userId,
      name: input.name,
      prefix: "Fixture12",
      accessScope: input.accessScope ?? "read_write",
      createdAt: now.toISOString(),
      expiresAt: new Date(
        now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000,
      ).toISOString(),
      revokedAt: null,
    };
    this.tokens = [apiToken, ...this.tokens];
    return { token: `fixture-token-${tokenId}`, apiToken };
  }

  async revoke(
    _organizationId: string,
    tokenId: string,
    _signal?: AbortSignal,
  ): Promise<void> {
    this.tokens = this.tokens.map((token) =>
      token.tokenId === tokenId
        ? { ...token, revokedAt: new Date().toISOString() }
        : token,
    );
  }

  async purge(
    _organizationId: string,
    tokenId: string,
    _signal?: AbortSignal,
  ): Promise<void> {
    const target = this.tokens.find((token) => token.tokenId === tokenId);
    if (!target) {
      throw new Error("令牌或组织不可见（404）。");
    }
    if (!target.revokedAt) {
      throw new Error("只有已撤销的令牌记录可以删除（409）。");
    }
    this.tokens = this.tokens.filter((token) => token.tokenId !== tokenId);
  }
}

export type OrganizationApiToken =
  components["schemas"]["OrganizationApiToken"];
