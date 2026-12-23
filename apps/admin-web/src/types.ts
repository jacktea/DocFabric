export interface Organization {
  id: string;
  name: string;
  fullName: string;
  plan: string;
  badge?: string;
  projectsCount: number;
  membersCount: number;
  isCurrent?: boolean;
}

export interface ProjectSite {
  id: string;
  name: string;
  type:
    | "help_center"
    | "developer_portal"
    | "internal_kb"
    | "community"
    | "console";
  status: "active" | "draft";
}

export interface Project {
  id: string;
  orgId: string;
  code: string;
  name: string;
  description: string;
  team: string;
  contentCount: number;
  sitesCount: number;
  sites: ProjectSite[];
  risksCount: number;
  membersCount: number;
  lastVisited: string;
  lastUpdated: string;
  starred?: boolean;
  status: "active" | "archived";
  defaultLocale?: string;
  role?: "administrator" | "editor" | "reviewer" | "viewer";
  /**
   * false when the representation comes from Core: the formal contract has no
   * content/site/member counts or activity timestamps, so the Hub renders them
   * as unavailable instead of fabricated numbers.
   */
  metricsAvailable?: boolean;
}

export interface OperatorUser {
  name: string;
  initials: string;
  englishName: string;
  email: string;
  username?: string;
  title: string;
  role: "admin" | "editor" | "reviewer" | "viewer";
}

export type ProjectNavSection =
  "overview" | "content" | "knowledge" | "operations" | "management";

export interface ProjectNavItem {
  id: string;
  label: string;
  icon: string;
  section: ProjectNavSection;
  path: string;
}

export type OrgNavSection = "workspace" | "settings";

export interface OrgNavItem {
  id: string;
  label: string;
  icon: string;
  section: OrgNavSection;
  path: string;
}

// ================= Document & Space Unified Tree Types (ADR-056) =================

export type EditorialState = "draft" | "in_review" | "approved" | "archived";

export type SpaceNodeKind = "folder" | "document";

export interface SpaceNodeAncestor {
  nodeId: string;
  kind: SpaceNodeKind;
  title: string;
  slug?: string;
}

export interface SpaceSiteRef {
  id: string;
  name: string;
  type: string;
  docCount: number;
}

export interface SpaceItem {
  id: string;
  projectId: string;
  name: string;
  lifecycle: "active" | "archived";
  slug?: string;
  description?: string;
  docCount?: number;
  folderCount?: number;
  defaultLocale?: string | null;
  role?: Project["role"];
  ownerTeamId?: string | null;
  ownerUserId?: string | null;
  defaultAudience?: "public" | "customer" | "partner" | "internal" | "private";
  ownerTeam?: string;
  ownerName?: string;
  coverImageAssetId?: string | null;
  sitesCount?: number;
  sites?: SpaceSiteRef[];
  updatedAt?: string;
  permissionMode?: "inherit" | "restricted";
  metadataVersion?: string;
  etag?: string;
}

export type DocumentKind = "kdoc" | "file" | "board";

export type DocumentFilePreviewKind = "none" | "pdf" | "image" | "text";

export interface DocumentFileSummary {
  currentVersion: number;
  editorialState: EditorialState;
  reviewVersion: number | null;
  approvedVersion: number | null;
  originalFilename: string;
  extension: string;
  declaredMediaType: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  note: string;
  createdAt: string;
  createdByUserId: string | null;
  canConvertToKdoc: boolean;
  previewKind?: DocumentFilePreviewKind;
  previewDowngraded?: boolean;
  assignedReviewerUserId?: string | null;
  assignedReviewerDisplayName?: string | null;
  assignedAt?: string | null;
}

export interface DocumentBoardSummary {
  title: string;
  draftVersion: string;
  draftWidthPx: number;
  draftHeightPx: number;
  draftUpdatedAt: string;
  draftUpdatedByUserId: string | null;
  hasUnapprovedChanges: boolean;
  currentVersion: number | null;
  editorialState: EditorialState;
  reviewVersion: number | null;
  approvedVersion: number | null;
  editorialVersion: string;
  assignedReviewerUserId: string | null;
  assignedReviewerDisplayName: string | null;
  assignedAt: string | null;
}

export interface SpaceTreeNodeItem {
  nodeId: string;
  kind: SpaceNodeKind;
  documentKind?: DocumentKind;
  description?: string;
  file?: DocumentFileSummary;
  board?: DocumentBoardSummary;
  parentNodeId: string | null;
  position: number;
  etag: string;
  name: string | null;
  labels?: Record<string, string>;
  slug?: string;
  documentId: string | null;
  ownerUserId: string | null;
  displayTitle: string | null;
  missingRequestedLocale: boolean;
  editorialState: EditorialState | null;
  variants: DocumentVariantItem[];
}

export interface SpaceTreeData {
  spaceId: string;
  projectId: string;
  defaultLocale: string;
  requestedLocale: string | null;
  nodes: SpaceTreeNodeItem[];
  summary: {
    totalNodes: number;
    folderCount: number;
    documentCount: number;
  };
  role: NonNullable<Project["role"]>;
}

export interface SpaceDirectGrant {
  id: string;
  targetId: string;
  targetName: string;
  targetType: "user" | "team";
  email?: string;
  role: "administrator" | "editor" | "reviewer" | "viewer";
  source: string;
  grantedBy: string;
  grantedAt: string;
}

export interface SpaceStats {
  totalDocs: number;
  draftDocs: number;
  inReviewDocs: number;
  approvedDocs: number;
  folderCount: number;
  maxDepth: number;
  rootNodesCount: number;
  rootDocsCount: number;
  approvedRate: number;
}

export interface DocumentVariantItem {
  locale: string;
  title: string;
  editorialState: EditorialState;
  approvedRevision: number | null;
  reviewRevision: number | null;
  audience?: string;
  hasUnapprovedChanges?: boolean;
  assignedReviewerUserId?: string | null;
  assignedReviewerDisplayName?: string | null;
  assignedAt?: string | null;
  unresolvedAnnotationCount?: number;
}

export interface DocumentItem {
  slug?: string;
  documentKind?: DocumentKind;
  description?: string;
  file?: DocumentFileSummary;
  authorization?: { canEdit: boolean; canReview: boolean };
  spaceLifecycle?: SpaceItem["lifecycle"];
  id: string;
  projectId: string;
  spaceId: string;
  spaceName: string;
  parentNodeId: string | null;
  position: number;
  ancestorPath: SpaceNodeAncestor[];
  title: string;
  summary: string;
  editorialState: EditorialState;
  revisionText: string;
  approvedRevision: number | null;
  reviewRevision: number | null;
  variants: DocumentVariantItem[];
  totalUnresolvedAnnotationCount?: number;
  locales: string[];
  audience: string;
  audiences: string[];
  ownerUserId: string | null;
  ownerName: string;
  ownerTeam: string;
  lastUpdated: string;
  lastUpdatedBy: string;
  icon: string;
}

export type SavedViewType =
  | "all"
  | "assigned_to_me"
  | "owned_by_me"
  | "in_review"
  | "my"
  | "pending_review"
  | "recent"
  | "stale_draft";

export interface DocumentFilterParams {
  search?: string;
  spaceId?: string;
  subtreeRootNodeId?: string;
  editorialState?: EditorialState | "all";
  audience?: string;
  locale?: string;
  owner?: string;
  assignedReviewerUserId?: string;
  hasOpenAnnotations?: boolean;
  view?: SavedViewType;
}

export interface DocumentSummaryCounts {
  total: number;
  draft: number;
  inReview: number;
  approved: number;
  archived: number;
}
