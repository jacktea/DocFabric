/**
 * Core API Schema Types (OpenAPI 0.79.0)
 *
 * 严格对应 api/openapi.yaml 与 packages/core-client/src/schema.gen.ts 中定义的契约。
 * 遵循 ADR-009、ADR-010、ADR-011、ADR-014、ADR-056。
 */

import type { components } from "@docfabric/core-client";

export type CoreAuthorizationContext =
  components["schemas"]["AuthorizationContext"];

export type CoreProject = components["schemas"]["Project"];

export interface CoreProjectListResponse {
  items: CoreProject[];
  nextCursor: string | null;
}

export type CoreCreateProjectRequest = components["schemas"]["CreateProject"];

export type CoreSpace = components["schemas"]["Space"];
export type CoreSpaceIdentity = Pick<
  CoreSpace,
  "spaceId" | "projectId" | "name" | "lifecycle" | "authorization"
>;

export interface CoreSpaceListResponse {
  items: CoreSpace[];
  nextCursor: string | null;
}

export type CoreSpaceNodeKind = components["schemas"]["SpaceNodeKind"];
export type CoreSpaceNodeAncestor = components["schemas"]["SpaceNodeAncestor"];
export type CoreSpaceNode = components["schemas"]["SpaceNode"];
export type CoreSpaceTreeNode = components["schemas"]["SpaceTreeNode"];
export type CoreSpaceTreeSummary = components["schemas"]["SpaceTreeSummary"];
export type CoreSpaceTreeResponse = components["schemas"]["SpaceTreeResponse"];
export type CoreCreateSpaceFolderRequest =
  components["schemas"]["CreateSpaceFolder"];
export type CoreUpdateSpaceNodeRequest =
  components["schemas"]["UpdateSpaceNode"];

export type CoreEditorialState = components["schemas"]["EditorialState"];
export type CoreEditorialDecision = components["schemas"]["EditorialDecision"];
export type CoreDocumentFileVersion =
  components["schemas"]["DocumentFileVersion"];
export type CoreDocumentFileVersionList =
  components["schemas"]["DocumentFileVersionList"];
export type CoreFileEditorial = components["schemas"]["FileEditorial"];
export type CoreFileEditorialAction =
  components["schemas"]["FileEditorialAction"];
export type CoreVariantSummary = components["schemas"]["VariantSummary"];
export type CoreDocument = components["schemas"]["Document"];

export interface CoreDocumentListResponse {
  items: CoreDocument[];
  nextCursor: string | null;
}

export type CoreCreateDocumentRequest = components["schemas"]["CreateDocument"];
export type CoreDuplicateDocumentRequest =
  components["schemas"]["DuplicateDocument"];
export type CoreCreateDocumentVariantRequest =
  components["schemas"]["CreateDocumentVariant"];

export type CoreCreateSpaceRequest = components["schemas"]["CreateSpace"];
export type CoreUpdateSpaceRequest = components["schemas"]["UpdateSpace"];

export type CorePermissionSource = components["schemas"]["PermissionSource"];
export type CorePermissionView = components["schemas"]["PermissionView"];
export type CorePermissionUpdate = components["schemas"]["PermissionUpdate"];

export interface CoreApiErrorResponse {
  code: string;
  message: string;
  target?: string;
  details?: Record<string, unknown>;
}
