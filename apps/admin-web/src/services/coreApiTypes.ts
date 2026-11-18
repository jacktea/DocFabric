/**
 * Core API Schema Types (OpenAPI 0.11.0)
 *
 * 严格对应 api/openapi.yaml 与 packages/core-client/src/schema.gen.ts 中定义的契约。
 * 遵循 ADR-009、ADR-010、ADR-011、ADR-012、ADR-014。
 */

import type { components } from "@docfabric/core-client";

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

export type CoreSpace = components["schemas"]["Space"];
export type CoreSpaceIdentity = Pick<
  CoreSpace,
  "spaceId" | "projectId" | "name" | "lifecycle" | "authorization"
>;

export interface CoreSpaceListResponse {
  items: CoreSpace[];
  nextCursor: string | null;
}

export interface CoreCollection {
  slug?: string;
  collectionId: string;
  spaceId: string;
  projectId: string;
  parentId: string | null;
  name: string;
  /** Dense 1-based sibling slot under the same parent (contract required). */
  position?: number;
  path?: string;
}

export interface CoreCollectionListResponse {
  items: CoreCollection[];
  nextCursor: string | null;
}

export interface CoreMembership {
  collectionIds: string[];
  primaryCollectionId: string | null;
}

export type CoreEditorialState =
  "draft" | "in_review" | "approved" | "archived";

export interface CoreVariantSummary {
  locale: string;
  title: string;
  editorialState: CoreEditorialState;
  approvedRevision: number | null;
  reviewRevision: number | null;
  /** 正式契约 Audience 枚举（首字母大写），与 OpenAPI 0.11.0 一致。 */
  audience?: "Public" | "Customer" | "Partner" | "Internal" | "Private";
  applicableProductVersionIds?: string[];
}

export interface CoreDocument {
  slug?: string;
  spaceLifecycle?: CoreSpaceIdentity["lifecycle"];
  documentId: string;
  projectId: string;
  spaceId: string;
  ownerUserId?: string | null;
  membership: CoreMembership;
  variants: CoreVariantSummary[];
  authorization: CoreAuthorizationContext;
}

export interface CoreDocumentListResponse {
  items: CoreDocument[];
  nextCursor: string | null;
}

export interface CoreCreateDocumentRequest {
  ownerUserId?: string | null;
  locale: string;
  title: string;
  /** 正式契约 Audience 枚举（首字母大写），与 OpenAPI 0.11.0 一致。 */
  audience: "Public" | "Customer" | "Partner" | "Internal" | "Private";
  applicableProductVersionIds?: string[];
  body: Record<string, unknown>;
  membership: CoreMembership;
}

export interface CoreCreateSpaceRequest {
  name: string;
}

export interface CoreUpdateSpaceRequest {
  name: string;
}

export interface CoreCreateCollectionRequest {
  name: string;
  parentId?: string | null;
}

export interface CoreUpdateCollectionRequest {
  name?: string;
  parentId?: string | null;
  position?: number;
}

export interface CorePermissionSource {
  scope: "project" | "space" | "document";
  scopeId: string;
  role: "administrator" | "editor" | "reviewer" | "viewer";
  inherited: boolean;
}

export interface CorePermissionView {
  principalId: string;
  organizationId: string;
  projectId: string;
  spaceId: string | null;
  documentId: string | null;
  mode: "inherit" | "restricted" | "custom";
  actions: string[];
  sources: CorePermissionSource[];
}

export interface CorePermissionUpdate {
  userId?: string;
  role?: "administrator" | "editor" | "reviewer" | "viewer" | null;
  mode?: "inherit" | "restricted" | "custom";
}

export interface CoreApiErrorResponse {
  code: string;
  message: string;
  target?: string;
  details?: Record<string, unknown>;
}
