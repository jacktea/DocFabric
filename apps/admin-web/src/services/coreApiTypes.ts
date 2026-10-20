/**
 * Core API Schema Types (OpenAPI 0.11.0)
 *
 * 严格对应 api/openapi.yaml 与 packages/core-client/src/schema.gen.ts 中定义的 Project 相关契约。
 * 遵循 ADR-009 与 ADR-010。
 */

export interface CoreAuthorizationContext {
  principalId: string;
  organizationId: string;
  projectId: string;
  spaceId: string | null;
  role: "administrator" | "editor" | "reviewer" | "viewer";
}

export interface CoreProject {
  projectId: string;
  organizationId: string;
  name: string;
  lifecycle: "active" | "archived";
  defaultLocale: string;
  defaultProductVersionId: string | null;
  authorization: CoreAuthorizationContext;
}

export interface CoreProjectListResponse {
  items: CoreProject[];
  nextCursor: string | null;
}

export interface CoreCreateProjectRequest {
  organizationId: string;
  name: string;
  defaultLocale: string;
  /**
   * One-time initialization of an empty Project; omission means blank.
   * No permanent Project type or Site template.
   */
  template?: "blank";
}

export interface CoreApiErrorResponse {
  code: string;
  message: string;
  target?: string;
  details?: Record<string, unknown>;
}
