import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { apiFetch, unauthorizedEvent } from "./http.ts";

export type AssetCleanupJob = components["schemas"]["AssetCleanupJob"];
export type AssetCleanupAction =
  components["schemas"]["AssetCleanupCommand"]["action"];

export type CoreAsset = components["schemas"]["Asset"];
export type CoreAssetVersion = components["schemas"]["AssetVersion"];
export type CoreAssetVersionDetails =
  components["schemas"]["AssetVersionDetails"];
export type CoreAssetVersionContent =
  components["schemas"]["AssetVersionContent"];
export type CoreAssetImageInfo = components["schemas"]["AssetImageInfo"];
export type CoreAssetImageInspection =
  components["schemas"]["AssetImageInspection"];
export type CoreAssetPreviewResponse =
  components["schemas"]["AssetPreviewResponse"];
export type CoreAssetQueryItem = components["schemas"]["AssetQueryItem"];
export type AssetPreviewVariant = components["schemas"]["AssetPreviewVariant"];
export type AssetQuerySortKey = components["schemas"]["AssetQuerySort"];
export type CoreAssetFolder = components["schemas"]["AssetFolder"];
export type CoreAssetFolderSummary =
  components["schemas"]["AssetFolderSummary"];
export type CoreAssetFolderList = components["schemas"]["AssetFolderList"];
export type CoreCreateAssetFolder = components["schemas"]["CreateAssetFolder"];
export type CoreRenameAssetFolder = components["schemas"]["RenameAssetFolder"];
export type CoreMoveAssets = components["schemas"]["MoveAssets"];
export type CoreMoveAssetsResult = components["schemas"]["MoveAssetsResult"];
export type CoreCreateAsset = components["schemas"]["CreateAsset"];
export type CoreImportAssetFromUrl =
  components["schemas"]["ImportAssetFromUrl"];
export type CoreReplaceAsset = components["schemas"]["ReplaceAsset"];
export type CoreUpdateAsset = components["schemas"]["UpdateAsset"];

export interface Asset extends CoreAsset {
  byteSize?: number;
  mediaType?: string;
  dimensions?: string;
  tags?: string[];
  updatedAt?: string;
  uploader?: string;
}

export interface AssetVersion extends CoreAssetVersion {}

/**
 * One current-version summary exactly as `queryAssets` returns it. The extra
 * optional fields exist only for the offline fixture (tags/uploader are not in
 * the formal contract and must stay undefined for real Core responses).
 */
export interface AssetQueryItem extends CoreAssetQueryItem {
  tags?: string[];
  uploader?: string;
}

export interface AssetQueryPage {
  items: AssetQueryItem[];
  nextCursor: string | null;
}

/** Formal `queryAssets` filters; every page re-sends the same normalized set. */
export interface AssetQueryParams {
  /** Literal case-insensitive substring of name or defaultAltText. */
  q?: string;
  /** Exact declared media type of the current version. */
  mediaType?: string;
  /** Server-verified image insertion capability of the current version. */
  canInsertImage?: boolean;
  /** One exact folder of this Project; absent means every folder. */
  folderId?: string;
  /** System view: whole Project (`all`) or only Assets without a folder. */
  scope?: "all" | "ungrouped";
  sort?: AssetQuerySortKey;
  direction?: "asc" | "desc";
  limit?: number;
  cursor?: string;
}

export interface AssetCitation {
  id: string;
  type: "document" | "publication";
  title: string;
  documentId?: string;
  publicationNo?: number;
  lockedVersion: number;
  channel?: string;
}

export interface AssetUploadTask {
  id: string;
  fileName: string;
  fileSize: number;
  progress: number;
  status: "uploading" | "failed" | "completed";
  error?: string;
}

export interface AssetQueryOptions {
  cursor?: string;
  limit?: number;
  /** Legacy fixture-only filters; `queryAssets` carries the formal ones. */
  search?: string;
  type?: string;
  usage?: "all" | "used" | "unused";
  sort?: "updated" | "name" | "citations";
}

/**
 * Which derived fields the service can actually fill. `queryAssets` returns the
 * current version summary (media type, byte size, created time, inspection), so
 * the library list renders metadata without any extra request. Tags, uploader,
 * citation aggregation and a same-range total stay absent from the contract.
 */
export interface AssetCapabilities {
  byteSize: boolean;
  dimensions: boolean;
  tags: boolean;
  updatedAt: boolean;
  uploader: boolean;
  citations: boolean;
  /** The list response has no total-count field; false means loaded-count only. */
  totalCount: boolean;
  usageFilter: boolean;
  /** `listAssetFolders`/folder CRUD/move are contracted (P2-T039). */
  folders: boolean;
}

export interface AssetService {
  readonly demo: boolean;
  /** Calibers the underlying representation can honestly provide. */
  readonly capabilities: AssetCapabilities;
  /**
   * One page of current-version summaries (P2-T038 browse path). Filters,
   * ordering and continuation happen server-side; never loop this to
   * accumulate the whole library.
   */
  queryAssets(
    projectId: string,
    params?: AssetQueryParams,
    signal?: AbortSignal,
  ): Promise<AssetQueryPage>;
  /**
   * Legacy full-list operation (`listAssets`). Kept for contract completeness
   * and older callers; the library list, grid and both pickers use
   * `queryAssets` instead.
   */
  listAssets(
    projectId: string,
    options?: AssetQueryOptions,
  ): Promise<{
    items: Asset[];
    nextCursor: string | null;
    totalCount: number;
  }>;
  getAsset(assetId: string, signal?: AbortSignal): Promise<Tagged<Asset>>;
  createAsset(
    projectId: string,
    input: CoreCreateAsset,
    idempotencyKey?: string,
    /** 真实请求字节进度（0..1）；重试必须复用同一 idempotencyKey。 */
    onProgress?: (fraction: number) => void,
  ): Promise<Asset>;
  importAssetFromUrl(
    projectId: string,
    input: CoreImportAssetFromUrl,
    idempotencyKey?: string,
  ): Promise<Asset>;
  updateAsset(
    assetId: string,
    input: CoreUpdateAsset,
    etag: string,
  ): Promise<Tagged<Asset>>;
  listAssetVersions(
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AssetVersion[]>;
  replaceAsset(
    assetId: string,
    input: CoreReplaceAsset,
    idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<AssetVersion>;
  /** Exact immutable version metadata plus the inspection/preview state. */
  getAssetVersion(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionDetails>;
  /** Derived PNG preview of one exact version; never the source bytes. */
  getAssetVersionPreview(
    assetId: string,
    version: number,
    variant: AssetPreviewVariant,
    signal?: AbortSignal,
  ): Promise<CoreAssetPreviewResponse>;
  getAssetVersionContent(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionContent>;
  getCitations(assetId: string, projectId: string): Promise<AssetCitation[]>;
  /** One flat folder navigation page plus the "未分组" count. */
  listAssetFolders(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreAssetFolderList>;
  /** One folder representation; the ETag is the rename If-Match basis. */
  getAssetFolder(folderId: string): Promise<Tagged<CoreAssetFolder>>;
  createAssetFolder(
    projectId: string,
    input: CoreCreateAssetFolder,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreAssetFolder>>;
  renameAssetFolder(
    folderId: string,
    input: CoreRenameAssetFolder,
    etag: string,
  ): Promise<Tagged<CoreAssetFolder>>;
  deleteAssetFolder(folderId: string): Promise<void>;
  /** All-or-nothing batch move to one folder or to "未分组". */
  moveAssets(
    projectId: string,
    input: CoreMoveAssets,
    idempotencyKey?: string,
  ): Promise<CoreMoveAssetsResult>;
}

// --------------------------------------------------------------------------
// Fixture Implementation for Offline / Mock / UI Prototype Testing
// --------------------------------------------------------------------------

interface MockAssetEntry {
  asset: Asset;
  versions: AssetVersion[];
  contents: Map<number, CoreAssetVersionContent>;
  citations: AssetCitation[];
  etag: string;
  /** Nullable primary location and its rotating library metadata basis. */
  folderId: string | null;
  metadataVersion: string;
}

// Fixture-only derived preview: a real 64 × 36 PNG (three bars) that stands in
// for the Worker-generated thumbnail/large object. It is deliberately honest:
// the envelope reports the actual preview bytes, never the source dimensions.
const FIXTURE_PREVIEW_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==";
const FIXTURE_PREVIEW_BYTES = {
  width: 64,
  height: 36,
  byteSize: 151,
  sha256: "3226cac5f1caacd64f862ea80b9814dd17896a811e4219edb3eb0cb159040a42",
};

/** "1920 × 1080" → fixed source pixels; anything else (矢量可缩放) → null. */
export function parseFixedDimensions(
  dimensions: string | undefined,
): { width: number; height: number } | null {
  const match = /^(\d+)\s*[×x]\s*(\d+)$/.exec((dimensions ?? "").trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Fixture-mode problem with the same status/code the real Core would return. */
function fixtureProblem(status: number, code: string): Error {
  const err = new Error(`${code} (${status})`);
  (err as Error & { status: number }).status = status;
  (err as Error & { code: string }).code = code;
  return err;
}

function fixtureInspection(asset: Asset): CoreAssetImageInspection {
  const mediaType = (asset.mediaType ?? "").toLowerCase();
  const fixed = parseFixedDimensions(asset.dimensions);
  if (mediaType === "application/pdf")
    return { kind: "pdf", contentStatus: "verified", canInsertImage: false };
  if (mediaType === "image/svg+xml")
    return {
      kind: "vector",
      contentStatus: "verified",
      canInsertImage: true,
      ...(fixed ?? {}),
    };
  if (mediaType.startsWith("image/"))
    return {
      kind: "raster",
      contentStatus: "verified",
      canInsertImage: true,
      ...(fixed ?? {}),
    };
  return {
    kind: "unknown",
    contentStatus: "unrecognized",
    canInsertImage: false,
  };
}

function fixtureImageInfo(asset: Asset): CoreAssetImageInfo {
  const inspection = fixtureInspection(asset);
  return {
    inspection,
    previewState: inspection.canInsertImage ? "ready" : "unavailable",
  };
}

export class FixtureAssetService implements AssetService {
  readonly demo = true;
  readonly capabilities: AssetCapabilities = {
    byteSize: true,
    dimensions: true,
    tags: true,
    updatedAt: true,
    uploader: true,
    citations: true,
    totalCount: true,
    usageFilter: true,
    folders: true,
  };
  private entries = new Map<string, MockAssetEntry>();
  private folders = new Map<
    string,
    { folder: CoreAssetFolder; etag: string }
  >();
  private folderSeq = 0;

  constructor() {
    this.initDefaultFixtures();
  }

  private createFixtureFolder(
    projectId: string,
    name: string,
  ): CoreAssetFolder {
    const folder: CoreAssetFolder = {
      assetFolderId: `af-fixture-${++this.folderSeq}`,
      projectId,
      name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.folders.set(folder.assetFolderId, {
      folder,
      etag: `"af-etag-${folder.assetFolderId}-1"`,
    });
    return folder;
  }

  /**
   * The offline journey starts with one organized library so the folder
   * navigation is explorable without Core; the two extra entries stay
   * "未分组". These names are fixture data, never a formal default.
   */
  private seedFolderFixtures() {
    const projectId = "project-airplm";
    const orders = this.createFixtureFolder(projectId, "订单模块");
    const brand = this.createFixtureFolder(projectId, "品牌素材");
    const assign: Record<string, string> = {
      "ast-db-schema": orders.assetFolderId,
      "ast-bom-sample": orders.assetFolderId,
      "ast-logo": brand.assetFolderId,
      "ast-auth-flow": brand.assetFolderId,
    };
    for (const [assetId, folderId] of Object.entries(assign)) {
      const entry = this.entries.get(assetId);
      if (entry) entry.folderId = folderId;
    }
  }

  private fixtureFolderName(folderId: string | null): string | null {
    if (!folderId) return null;
    return this.folders.get(folderId)?.folder.name ?? null;
  }

  private rotateBasis(entry: MockAssetEntry) {
    entry.metadataVersion = `mv-${entry.asset.assetId}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }

  private initDefaultFixtures() {
    const defaultAssets: {
      asset: Asset;
      versions: AssetVersion[];
      citations: AssetCitation[];
    }[] = [
      {
        asset: {
          assetId: "ast-arch-diagram",
          projectId: "project-airplm",
          name: "system_architecture_diagram.png",
          defaultAltText: "AirPLM 系统核心架构与微服务交互流图",
          currentVersion: 2,
          authorization: {
            principalId: "user-admin",
            organizationId: "org-demo",
            projectId: "project-airplm",
            spaceId: null,
            role: "administrator",
          },
          byteSize: 1258291,
          mediaType: "image/png",
          dimensions: "1920 × 1080",
          tags: ["架构", "流程"],
          updatedAt: "2026-10-18T10:30:00Z",
          uploader: "王敏 (系统架构团队)",
        },
        versions: [
          {
            assetId: "ast-arch-diagram",
            version: 1,
            mediaType: "image/png",
            byteSize: 1105920,
            sha256:
              "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            createdAt: "2026-10-12T08:15:00Z",
          },
          {
            assetId: "ast-arch-diagram",
            version: 2,
            mediaType: "image/png",
            byteSize: 1258291,
            sha256:
              "cca7c5c0c8dfa43585db49b1a0397cc96123984d72cf01efd457632616f743ac",
            createdAt: "2026-10-18T10:30:00Z",
          },
        ],
        citations: [
          {
            id: "cit-1",
            type: "document",
            title: "《AirPLM 系统架构综述》",
            documentId: "doc-1",
            lockedVersion: 2,
          },
          {
            id: "cit-2",
            type: "document",
            title: "《开发者 API 接入指南》",
            documentId: "doc-2",
            lockedVersion: 2,
          },
          {
            id: "cit-3",
            type: "publication",
            title: "开发者门户 (Pub #18)",
            publicationNo: 18,
            lockedVersion: 1,
            channel: "developer-portal",
          },
          {
            id: "cit-4",
            type: "publication",
            title: "帮助中心 (Pub #42)",
            publicationNo: 42,
            lockedVersion: 2,
            channel: "help-center",
          },
          {
            id: "cit-5",
            type: "document",
            title: "《微服务交互拓扑图》",
            documentId: "doc-topology",
            lockedVersion: 2,
          },
          {
            id: "cit-6",
            type: "publication",
            title: "运维交付站点 (Pub #9)",
            publicationNo: 9,
            lockedVersion: 2,
            channel: "ops-site",
          },
        ],
      },
      {
        asset: {
          assetId: "ast-auth-flow",
          projectId: "project-airplm",
          name: "auth_oauth2_flow.svg",
          defaultAltText: "OAuth2 统一身份认证交互时序流程图",
          currentVersion: 1,
          authorization: {
            principalId: "user-admin",
            organizationId: "org-demo",
            projectId: "project-airplm",
            spaceId: null,
            role: "administrator",
          },
          byteSize: 49152,
          mediaType: "image/svg+xml",
          dimensions: "矢量可缩放",
          tags: ["认证", "OpenAPI"],
          updatedAt: "2026-10-15T09:00:00Z",
          uploader: "李文华 (安全团队)",
        },
        versions: [
          {
            assetId: "ast-auth-flow",
            version: 1,
            mediaType: "image/svg+xml",
            byteSize: 49152,
            sha256:
              "fb5c59703f8a427181c000d6bbdc3088001e74f76239169600e1cfebfa788390",
            createdAt: "2026-10-15T09:00:00Z",
          },
        ],
        citations: [
          {
            id: "cit-7",
            type: "document",
            title: "《开发者 API 接入指南》",
            documentId: "doc-2",
            lockedVersion: 1,
          },
          {
            id: "cit-8",
            type: "document",
            title: "《SAML 2.0 与 OIDC 统一单点登录》",
            documentId: "doc-sso",
            lockedVersion: 1,
          },
          {
            id: "cit-9",
            type: "publication",
            title: "开发者门户 (Pub #18)",
            publicationNo: 18,
            lockedVersion: 1,
          },
        ],
      },
      {
        asset: {
          assetId: "ast-role-matrix",
          projectId: "project-airplm",
          name: "user_role_matrix_banner.webp",
          defaultAltText: "企业用户角色与权限矩阵示意条幅",
          currentVersion: 1,
          authorization: {
            principalId: "user-admin",
            organizationId: "org-demo",
            projectId: "project-airplm",
            spaceId: null,
            role: "administrator",
          },
          byteSize: 245760,
          mediaType: "image/webp",
          dimensions: "800 × 450",
          tags: ["权限系统"],
          updatedAt: "2026-10-14T14:20:00Z",
          uploader: "张敏 (产品运营)",
        },
        versions: [
          {
            assetId: "ast-role-matrix",
            version: 1,
            mediaType: "image/webp",
            byteSize: 245760,
            sha256:
              "723b726618588f06ecfe99b537c355fb50730d24e93ff5b4f6cf765983f4b407",
            createdAt: "2026-10-14T14:20:00Z",
          },
        ],
        citations: [
          {
            id: "cit-10",
            type: "document",
            title: "《权限管理与成员角色指引》",
            documentId: "doc-perm",
            lockedVersion: 1,
          },
        ],
      },
      {
        asset: {
          assetId: "ast-db-schema",
          projectId: "project-airplm",
          name: "database_migration_schema.png",
          defaultAltText: "AirPLM 关系数据表迁移与 ER 架构图",
          currentVersion: 1,
          authorization: {
            principalId: "user-admin",
            organizationId: "org-demo",
            projectId: "project-airplm",
            spaceId: null,
            role: "administrator",
          },
          byteSize: 911360,
          mediaType: "image/png",
          dimensions: "1440 × 900",
          tags: ["数据表", "v3迁移"],
          updatedAt: "2026-10-16T16:45:00Z",
          uploader: "赵亮 (数据库运维)",
        },
        versions: [
          {
            assetId: "ast-db-schema",
            version: 1,
            mediaType: "image/png",
            byteSize: 911360,
            sha256:
              "e34b998cfb620cf6a178e20f18c6426fe41ef194cc286c435be7be2ae3fe5f98",
            createdAt: "2026-10-16T16:45:00Z",
          },
        ],
        citations: [
          {
            id: "cit-11",
            type: "document",
            title: "《AirPLM 系统架构综述》",
            documentId: "doc-1",
            lockedVersion: 1,
          },
          {
            id: "cit-12",
            type: "document",
            title: "《数据库迁移与性能调优》",
            documentId: "doc-db",
            lockedVersion: 1,
          },
          {
            id: "cit-13",
            type: "publication",
            title: "帮助中心 (Pub #42)",
            publicationNo: 42,
            lockedVersion: 1,
          },
          {
            id: "cit-14",
            type: "publication",
            title: "开发者门户 (Pub #18)",
            publicationNo: 18,
            lockedVersion: 1,
          },
        ],
      },
      {
        asset: {
          assetId: "ast-logo",
          projectId: "project-airplm",
          name: "enterprise_logo_monochrome.svg",
          defaultAltText: "DocFabric 极简单色企业矢量标识",
          currentVersion: 1,
          authorization: {
            principalId: "user-admin",
            organizationId: "org-demo",
            projectId: "project-airplm",
            spaceId: null,
            role: "administrator",
          },
          byteSize: 12288,
          mediaType: "image/svg+xml",
          dimensions: "矢量可缩放",
          tags: ["品牌资产"],
          updatedAt: "2026-10-10T11:00:00Z",
          uploader: "设计系统团队",
        },
        versions: [
          {
            assetId: "ast-logo",
            version: 1,
            mediaType: "image/svg+xml",
            byteSize: 12288,
            sha256:
              "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
            createdAt: "2026-10-10T11:00:00Z",
          },
        ],
        citations: [
          {
            id: "cit-15",
            type: "document",
            title: "《企业品牌视觉指南》",
            documentId: "doc-brand",
            lockedVersion: 1,
          },
          {
            id: "cit-16",
            type: "document",
            title: "《AirPLM 产品概览与用户手册》",
            documentId: "doc-manual",
            lockedVersion: 1,
          },
          {
            id: "cit-17",
            type: "publication",
            title: "开发者门户 (Pub #18)",
            publicationNo: 18,
            lockedVersion: 1,
          },
          {
            id: "cit-18",
            type: "publication",
            title: "帮助中心 (Pub #42)",
            publicationNo: 42,
            lockedVersion: 1,
          },
          {
            id: "cit-19",
            type: "document",
            title: "《安全白皮书与合规指南》",
            documentId: "doc-sec",
            lockedVersion: 1,
          },
          {
            id: "cit-20",
            type: "document",
            title: "《设计系统与前端规范》",
            documentId: "doc-ds",
            lockedVersion: 1,
          },
          {
            id: "cit-21",
            type: "publication",
            title: "运维交付站点 (Pub #9)",
            publicationNo: 9,
            lockedVersion: 1,
          },
          {
            id: "cit-22",
            type: "document",
            title: "《API 快速入门指南》",
            documentId: "doc-quickstart",
            lockedVersion: 1,
          },
          {
            id: "cit-23",
            type: "document",
            title: "《制造工程与 BOM 协作系统》",
            documentId: "doc-bom-guide",
            lockedVersion: 1,
          },
          {
            id: "cit-24",
            type: "publication",
            title: "合作伙伴专区 (Pub #5)",
            publicationNo: 5,
            lockedVersion: 1,
          },
          {
            id: "cit-25",
            type: "document",
            title: "《多组织跨项目协同指南》",
            documentId: "doc-collab",
            lockedVersion: 1,
          },
          {
            id: "cit-26",
            type: "publication",
            title: "客户成功中心 (Pub #31)",
            publicationNo: 31,
            lockedVersion: 1,
          },
        ],
      },
      {
        asset: {
          assetId: "ast-bom-sample",
          projectId: "project-airplm",
          name: "bom_export_sample_preview.png",
          defaultAltText: "BOM 结构树与物料清单样表导出预览",
          currentVersion: 1,
          authorization: {
            principalId: "user-admin",
            organizationId: "org-demo",
            projectId: "project-airplm",
            spaceId: null,
            role: "administrator",
          },
          byteSize: 522240,
          mediaType: "image/png",
          dimensions: "1024 × 768",
          tags: ["BOM清单"],
          updatedAt: "2026-10-17T15:20:00Z",
          uploader: "制造工程团队",
        },
        versions: [
          {
            assetId: "ast-bom-sample",
            version: 1,
            mediaType: "image/png",
            byteSize: 522240,
            sha256: "47bce5c74f589f4867dbd57e9ca9f808",
            createdAt: "2026-10-17T15:20:00Z",
          },
        ],
        citations: [], // 未引用 / unreferenced
      },
    ];

    for (const item of defaultAssets) {
      const contents = new Map<number, CoreAssetVersionContent>();
      for (const v of item.versions) {
        contents.set(v.version, {
          assetId: v.assetId,
          version: v.version,
          mediaType: v.mediaType,
          byteSize: v.byteSize,
          sha256: v.sha256,
          createdAt: v.createdAt,
          content:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        });
      }
      this.entries.set(item.asset.assetId, {
        asset: item.asset,
        versions: item.versions,
        contents,
        citations: item.citations,
        etag: `"ast-etag-${item.asset.assetId}-${item.asset.currentVersion}"`,
        folderId: null,
        metadataVersion: `mv-${item.asset.assetId}-1`,
      });
    }
    this.seedFolderFixtures();
  }

  async listAssetFolders(projectId: string): Promise<CoreAssetFolderList> {
    const counts = new Map<string, number>();
    let ungrouped = 0;
    for (const entry of this.entries.values()) {
      if (entry.asset.projectId !== projectId) continue;
      if (entry.folderId) {
        counts.set(entry.folderId, (counts.get(entry.folderId) ?? 0) + 1);
      } else {
        ungrouped += 1;
      }
    }
    const items: CoreAssetFolderSummary[] = [...this.folders.values()]
      .filter(({ folder }) => folder.projectId === projectId)
      .map(({ folder }) => ({
        assetFolderId: folder.assetFolderId,
        name: folder.name,
        assetCount: counts.get(folder.assetFolderId) ?? 0,
      }))
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.assetFolderId.localeCompare(b.assetFolderId),
      );
    return { items, ungroupedAssetCount: ungrouped };
  }

  async getAssetFolder(folderId: string): Promise<Tagged<CoreAssetFolder>> {
    const entry = this.folders.get(folderId);
    if (!entry) throw fixtureProblem(404, "NOT_FOUND");
    return { value: { ...entry.folder }, etag: entry.etag };
  }

  async createAssetFolder(
    projectId: string,
    input: CoreCreateAssetFolder,
  ): Promise<Tagged<CoreAssetFolder>> {
    const name = input.name.trim();
    if (!name) throw fixtureProblem(422, "VALIDATION_FAILED");
    if (this.folderNamed(projectId, name)) {
      throw fixtureProblem(409, "ASSET_FOLDER_NAME_CONFLICT");
    }
    const folder = this.createFixtureFolder(projectId, name);
    const stored = this.folders.get(folder.assetFolderId)!;
    return { value: { ...folder }, etag: stored.etag };
  }

  async renameAssetFolder(
    folderId: string,
    input: CoreRenameAssetFolder,
    etag: string,
  ): Promise<Tagged<CoreAssetFolder>> {
    const stored = this.folders.get(folderId);
    if (!stored) throw fixtureProblem(404, "NOT_FOUND");
    if (stored.etag !== etag) throw fixtureProblem(412, "RESOURCE_CONFLICT");
    const name = input.name.trim();
    if (!name) throw fixtureProblem(422, "VALIDATION_FAILED");
    const clash = this.folderNamed(stored.folder.projectId, name);
    if (clash && clash.folder.assetFolderId !== folderId) {
      throw fixtureProblem(409, "ASSET_FOLDER_NAME_CONFLICT");
    }
    stored.folder = {
      ...stored.folder,
      name,
      updatedAt: new Date().toISOString(),
    };
    stored.etag = `"af-etag-${folderId}-${Date.now().toString(36)}"`;
    return { value: { ...stored.folder }, etag: stored.etag };
  }

  async deleteAssetFolder(folderId: string): Promise<void> {
    const stored = this.folders.get(folderId);
    if (!stored) throw fixtureProblem(404, "NOT_FOUND");
    const held = [...this.entries.values()].some(
      (entry) => entry.folderId === folderId,
    );
    if (held) throw fixtureProblem(409, "ASSET_FOLDER_NOT_EMPTY");
    this.folders.delete(folderId);
  }

  async moveAssets(
    projectId: string,
    input: CoreMoveAssets,
  ): Promise<CoreMoveAssetsResult> {
    if (input.folderId) {
      const target = this.folders.get(input.folderId);
      if (!target || target.folder.projectId !== projectId) {
        throw fixtureProblem(404, "NOT_FOUND");
      }
    }
    const conflicts: { pointer: string; code: string }[] = [];
    const entries: MockAssetEntry[] = [];
    for (const [index, item] of input.items.entries()) {
      const entry = this.entries.get(item.assetId);
      if (!entry || entry.asset.projectId !== projectId) {
        throw fixtureProblem(404, "NOT_FOUND");
      }
      if (entry.metadataVersion !== item.metadataVersion) {
        conflicts.push({
          pointer: `/items/${index}`,
          code: "asset_metadata_changed",
        });
      }
      entries.push(entry);
    }
    if (conflicts.length > 0) {
      const err = fixtureProblem(412, "RESOURCE_CONFLICT");
      (err as Error & { body?: unknown }).body = { errors: conflicts };
      throw err;
    }
    for (const entry of entries) {
      entry.folderId = input.folderId ?? null;
      this.rotateBasis(entry);
    }
    return {
      movedCount: input.items.length,
      folderId: input.folderId ?? null,
      assetIds: input.items.map((item) => item.assetId),
    };
  }

  private folderNamed(projectId: string, name: string) {
    const needle = name.trim().toLowerCase();
    for (const stored of this.folders.values()) {
      if (
        stored.folder.projectId === projectId &&
        stored.folder.name.trim().toLowerCase() === needle
      ) {
        return stored;
      }
    }
    return undefined;
  }

  async listAssets(
    projectId: string,
    options: AssetQueryOptions = {},
  ): Promise<{
    items: Asset[];
    nextCursor: string | null;
    totalCount: number;
  }> {
    const list: Asset[] = [];
    for (const entry of this.entries.values()) {
      if (entry.asset.projectId !== projectId) continue;

      // Filter by search
      if (options.search) {
        const query = options.search.toLowerCase();
        const matchName = entry.asset.name.toLowerCase().includes(query);
        const matchAlt = entry.asset.defaultAltText
          .toLowerCase()
          .includes(query);
        const matchTags = entry.asset.tags?.some((t) =>
          t.toLowerCase().includes(query),
        );
        const matchCitations = entry.citations.some((c) =>
          c.title.toLowerCase().includes(query),
        );
        if (!matchName && !matchAlt && !matchTags && !matchCitations) {
          continue;
        }
      }

      // Filter by type
      if (options.type && options.type !== "all") {
        const t = options.type.toLowerCase();
        const media = (entry.asset.mediaType ?? "").toLowerCase();
        const name = entry.asset.name.toLowerCase();
        if (t === "image" && !media.startsWith("image/")) continue;
        if (t === "svg" && !name.endsWith(".svg")) continue;
        if (t === "pdf" && !name.endsWith(".pdf")) continue;
        if (t === "png" && !name.endsWith(".png")) continue;
      }

      // Filter by usage
      if (options.usage === "used" && entry.citations.length === 0) continue;
      if (options.usage === "unused" && entry.citations.length > 0) continue;

      list.push({ ...entry.asset });
    }

    // Sort
    if (options.sort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else if (options.sort === "citations") {
      list.sort((a, b) => {
        const ca = this.entries.get(a.assetId)?.citations.length ?? 0;
        const cb = this.entries.get(b.assetId)?.citations.length ?? 0;
        return cb - ca;
      });
    } else {
      // Default: sort by assetId ascending as per OpenAPI spec
      list.sort((a, b) => a.assetId.localeCompare(b.assetId));
    }

    const totalCount = list.length;
    const limit = options.limit ?? 20;
    const offset = options.cursor ? parseInt(options.cursor, 10) : 0;
    const pageItems = list.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextCursor = nextOffset < totalCount ? String(nextOffset) : null;

    return {
      items: pageItems,
      nextCursor,
      totalCount,
    };
  }

  /**
   * Same query shape as `GET /projects/{projectId}/assets/query`: one page,
   * server-style filters, deterministic ordering with assetId tie-break and an
   * opaque continuation token. No preview request and no per-row version read.
   */
  async queryAssets(
    projectId: string,
    params: AssetQueryParams = {},
  ): Promise<AssetQueryPage> {
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
    const q = (params.q ?? "").trim().toLowerCase();
    const mediaType = params.mediaType?.toLowerCase();
    const entries = [...this.entries.values()].filter(
      (entry) => entry.asset.projectId === projectId,
    );
    const latestVersion = (entry: MockAssetEntry) =>
      entry.versions[entry.versions.length - 1];
    const matches = entries.filter((entry) => {
      if (q) {
        const haystack = `${entry.asset.name}\n${entry.asset.defaultAltText}`;
        if (!haystack.toLowerCase().includes(q)) return false;
      }
      if (mediaType && latestVersion(entry).mediaType !== mediaType)
        return false;
      if (
        params.canInsertImage !== undefined &&
        fixtureInspection(entry.asset).canInsertImage !== params.canInsertImage
      )
        return false;
      if (params.folderId && entry.folderId !== params.folderId) return false;
      if (params.scope === "ungrouped" && entry.folderId) return false;
      return true;
    });

    const sort = params.sort ?? "updatedAt";
    const direction = params.direction ?? (sort === "name" ? "asc" : "desc");
    const sign = direction === "asc" ? 1 : -1;
    const sortValue = (entry: MockAssetEntry): string | number => {
      const latest = latestVersion(entry);
      if (sort === "name") return entry.asset.name;
      if (sort === "byteSize") return latest.byteSize;
      if (sort === "addedAt") return entry.versions[0].createdAt;
      return latest.createdAt;
    };
    matches.sort((a, b) => {
      const left = sortValue(a);
      const right = sortValue(b);
      if (left !== right) return (left < right ? -1 : 1) * sign;
      return a.asset.assetId < b.asset.assetId ? -1 : 1;
    });

    const offset = params.cursor ? Number(params.cursor) : 0;
    const page = matches.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    return {
      items: page.map((entry) => {
        const latest = latestVersion(entry);
        return {
          assetId: entry.asset.assetId,
          name: entry.asset.name,
          defaultAltText: entry.asset.defaultAltText,
          addedAt: entry.versions[0].createdAt,
          metadataVersion: entry.metadataVersion,
          folderId: entry.folderId,
          folderName: this.fixtureFolderName(entry.folderId),
          currentVersion: {
            version: latest.version,
            mediaType: latest.mediaType,
            byteSize: latest.byteSize,
            createdAt: latest.createdAt,
            image: fixtureImageInfo(entry.asset),
          },
          tags: entry.asset.tags,
          uploader: entry.asset.uploader,
        };
      }),
      nextCursor: nextOffset < matches.length ? String(nextOffset) : null,
    };
  }

  async getAssetVersionPreview(
    assetId: string,
    version: number,
    variant: AssetPreviewVariant,
  ): Promise<CoreAssetPreviewResponse> {
    const { image } = await this.getAssetVersion(assetId, version);
    const response: CoreAssetPreviewResponse = {
      assetId,
      version,
      variant,
      image,
    };
    if (image.previewState === "ready") {
      response.preview = {
        mediaType: "image/png",
        ...FIXTURE_PREVIEW_BYTES,
        content: FIXTURE_PREVIEW_PNG,
      };
    }
    return response;
  }

  async getAsset(assetId: string): Promise<Tagged<Asset>> {
    const entry = this.entries.get(assetId);
    if (!entry) {
      const err = new Error("Asset not found");
      (err as any).status = 404;
      throw err;
    }
    return {
      value: { ...entry.asset },
      etag: entry.etag,
    };
  }

  async createAsset(
    projectId: string,
    input: CoreCreateAsset,
    _idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<Asset> {
    onProgress?.(0.35);
    const assetId = `ast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const newAsset: Asset = {
      assetId,
      projectId,
      name: input.name,
      defaultAltText: input.defaultAltText ?? "",
      currentVersion: 1,
      authorization: {
        principalId: "user-admin",
        organizationId: "org-demo",
        projectId,
        spaceId: null,
        role: "administrator",
      },
      byteSize: Math.floor(input.content.length * 0.75),
      mediaType: input.mediaType,
      dimensions: input.mediaType.includes("svg") ? "矢量可缩放" : "自定义",
      tags: ["新上传"],
      updatedAt: new Date().toISOString(),
      uploader: "当前用户",
    };

    const v1: AssetVersion = {
      assetId,
      version: 1,
      mediaType: input.mediaType,
      byteSize: newAsset.byteSize ?? 1024,
      sha256: "computed-sha256-" + Date.now(),
      createdAt: new Date().toISOString(),
    };

    const contents = new Map<number, CoreAssetVersionContent>();
    contents.set(1, {
      ...v1,
      content: input.content,
    });

    this.entries.set(assetId, {
      asset: newAsset,
      versions: [v1],
      contents,
      citations: [],
      etag: `"ast-etag-${assetId}-1"`,
      folderId: input.folderId ?? null,
      metadataVersion: `mv-${assetId}-1`,
    });

    onProgress?.(1);
    return { ...newAsset };
  }

  async importAssetFromUrl(
    projectId: string,
    input: CoreImportAssetFromUrl,
  ): Promise<Asset> {
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      throw fixtureProblem(422, "invalid_url");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw fixtureProblem(422, "invalid_url");
    }
    const rawSegment = parsed.pathname.split("/").filter(Boolean).at(-1) ?? "";
    const derivedName =
      input.name ||
      (rawSegment ? decodeURIComponent(rawSegment) : "imported-image.png");
    return this.createAsset(projectId, {
      name: derivedName,
      defaultAltText: input.defaultAltText ?? "",
      mediaType: "image/png",
      content: FIXTURE_PREVIEW_PNG,
      folderId: input.folderId ?? null,
    });
  }

  async updateAsset(
    assetId: string,
    input: CoreUpdateAsset,
    etag: string,
  ): Promise<Tagged<Asset>> {
    const entry = this.entries.get(assetId);
    if (!entry) {
      const err = new Error("Asset not found");
      (err as any).status = 404;
      throw err;
    }
    if (entry.etag !== etag) {
      const err = new Error("Precondition Failed: Stale ETag");
      (err as any).status = 412;
      throw err;
    }

    if (input.name !== undefined) {
      entry.asset.name = input.name;
    }
    if (input.defaultAltText !== undefined) {
      entry.asset.defaultAltText = input.defaultAltText;
    }
    entry.asset.updatedAt = new Date().toISOString();
    entry.etag = `"ast-etag-${assetId}-${Date.now()}"`;
    this.rotateBasis(entry);

    return {
      value: { ...entry.asset },
      etag: entry.etag,
    };
  }

  async listAssetVersions(
    assetId: string,
    _signal?: AbortSignal,
  ): Promise<AssetVersion[]> {
    const entry = this.entries.get(assetId);
    if (!entry) {
      const err = new Error("Asset not found");
      (err as any).status = 404;
      throw err;
    }
    return entry.versions.map((v) => ({ ...v }));
  }

  async replaceAsset(
    assetId: string,
    input: CoreReplaceAsset,
    _idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<AssetVersion> {
    onProgress?.(0.35);
    const entry = this.entries.get(assetId);
    if (!entry) {
      const err = new Error("Asset not found");
      (err as any).status = 404;
      throw err;
    }

    const nextVer = entry.asset.currentVersion + 1;
    const newVersion: AssetVersion = {
      assetId,
      version: nextVer,
      mediaType: input.mediaType,
      byteSize: Math.floor(input.content.length * 0.75),
      sha256: `sha256-v${nextVer}-${Date.now()}`,
      createdAt: new Date().toISOString(),
    };

    // Append immutable version without modifying prior versions
    entry.versions.push(newVersion);
    entry.contents.set(nextVer, {
      ...newVersion,
      content: input.content,
    });

    // Bump current version and rotate ETag
    entry.asset.currentVersion = nextVer;
    entry.asset.mediaType = input.mediaType;
    entry.asset.byteSize = newVersion.byteSize;
    entry.asset.updatedAt = new Date().toISOString();
    entry.etag = `"ast-etag-${assetId}-${nextVer}"`;
    this.rotateBasis(entry);

    onProgress?.(1);
    return { ...newVersion };
  }

  async getAssetVersion(
    assetId: string,
    version: number,
  ): Promise<CoreAssetVersionDetails> {
    const entry = this.entries.get(assetId);
    if (!entry) {
      const err = new Error("Asset not found");
      (err as any).status = 404;
      throw err;
    }
    const found = entry.versions.find((v) => v.version === version);
    if (!found) {
      const err = new Error(`Asset version ${version} not found`);
      (err as any).status = 404;
      throw err;
    }
    return {
      ...found,
      image: fixtureImageInfo({ ...entry.asset, mediaType: found.mediaType }),
    };
  }

  async getAssetVersionContent(
    assetId: string,
    version: number,
  ): Promise<CoreAssetVersionContent> {
    const entry = this.entries.get(assetId);
    if (!entry) {
      const err = new Error("Asset not found");
      (err as any).status = 404;
      throw err;
    }
    const content = entry.contents.get(version);
    if (!content) {
      const err = new Error(`Asset version content for v${version} not found`);
      (err as any).status = 404;
      throw err;
    }
    return { ...content };
  }

  async getCitations(
    assetId: string,
    _projectId: string,
  ): Promise<AssetCitation[]> {
    const entry = this.entries.get(assetId);
    if (!entry) return [];
    return entry.citations.map((c) => ({ ...c }));
  }
}

// --------------------------------------------------------------------------
// Real HTTP Core API Client Implementation
// --------------------------------------------------------------------------

interface AssetProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

export function assetHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as AssetProblemBody;
  let message: string;
  switch (problem.code) {
    case "ASSET_CLEANUP_STATE":
      message = "清理任务状态已变化。请刷新任务后继续。";
      break;
    case "ASSET_FOLDER_NAME_CONFLICT":
      message = "同一项目内已存在同名文件夹（忽略大小写与首尾空白）。";
      break;
    case "ASSET_FOLDER_NOT_EMPTY":
      message = "文件夹中仍有素材：请先把素材移动到其他文件夹或「未分组」。";
      break;
    case "ARCHIVED":
      message = "目标已归档冻结：归档的项目拒绝素材写入。";
      break;
    case "RESOURCE_CONFLICT":
      message = "素材表示已被并发修改（ETag 不一致），请重新加载。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件，无法安全提交。";
      break;
    case "FORBIDDEN":
      message = "服务器拒绝：当前身份不具备该素材操作权限（403）。";
      break;
    case "NOT_FOUND":
      message = "素材不存在或不可见（同形 404，不区分无权与缺失）。";
      break;
    case "VALIDATION_FAILED": {
      // 管理端严格上传模式（P2-T040）在 errors[] 里给出可操作的原因；
      // 旧调用没有这些 code，仍使用通用文案。
      const issue = problem.errors?.[0]?.code;
      if (issue === "unsupported_media_type")
        message = "仅支持 PNG、JPEG、WebP、SVG 与 PDF；该文件类型不在此范围。";
      else if (issue === "media_type_mismatch")
        message = "文件内容与声明的媒体类型不符，请重新选择正确的类型。";
      else if (issue === "content_corrupt")
        message = "文件无法解码或已损坏，请重新导出后再上传。";
      else message = "素材内容或元数据校验失败（422）。";
      break;
    }
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404) message = "素材不存在或不可见（404）。";
      else if (status === 409) message = "目标状态拒绝该操作（409）。";
      else if (status === 412)
        message = "并发前置条件失败（412），请重新加载。";
      else if (status === 503)
        message = "对象存储暂不可用（503）；元数据未提交，可用同一幂等键重试。";
      else message = `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export class HttpAssetService implements AssetService {
  readonly demo = false;
  readonly capabilities: AssetCapabilities = {
    // One page of current-version summaries already carries media type, byte
    // size, created time and the server-side inspection; tags, uploader,
    // citation aggregation and a same-range library total are not contracted.
    byteSize: true,
    dimensions: true,
    tags: false,
    updatedAt: true,
    uploader: false,
    citations: false,
    totalCount: false,
    usageFilter: false,
    folders: true,
  };
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const headers = new Headers({
      Accept: "application/json",
      ...this.getHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers as Record<string, string>),
    });

    const res = await apiFetch(url, { ...options, headers });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // status-only error remains visible
      }
      throw assetHttpError(res.status, body, url);
    }

    const data = (res.status === 204 ? null : await res.json()) as T;
    return { data, headers: res.headers };
  }

  /**
   * 上传专用请求：需要真实字节进度时使用 XHR（fetch 不暴露上传进度）。
   * 错误仍走同一条 assetHttpError 映射；认证失效按 apiFetch 的口径广播。
   */
  private uploadJson<T>(
    endpoint: string,
    body: unknown,
    headers: Record<string, string>,
    onProgress?: (fraction: number) => void,
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", url);
      request.responseType = "text";
      new Headers({
        Accept: "application/json",
        ...this.getHeaders(),
        "Content-Type": "application/json",
        ...headers,
      }).forEach((value, key) => request.setRequestHeader(key, value));
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0)
          onProgress?.(event.loaded / event.total);
      };
      request.onerror = () => reject(new Error("网络请求失败，请重试。"));
      request.onload = () => {
        let parsed: unknown = null;
        if (request.responseText) {
          try {
            parsed = JSON.parse(request.responseText);
          } catch {
            // status-only error remains visible
          }
        }
        if (request.status < 200 || request.status >= 300) {
          if (request.status === 401) window.dispatchEvent(unauthorizedEvent());
          reject(assetHttpError(request.status, parsed, url));
          return;
        }
        const responseHeaders = new Headers();
        request
          .getAllResponseHeaders()
          .trim()
          .split(/[\r\n]+/)
          .forEach((line) => {
            const separator = line.indexOf(":");
            if (separator > 0)
              responseHeaders.append(
                line.slice(0, separator).trim(),
                line.slice(separator + 1).trim(),
              );
          });
        resolve({ data: parsed as T, headers: responseHeaders });
      };
      request.send(JSON.stringify(body));
    });
  }

  async latestCleanup(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<AssetCleanupJob | null> {
    const { data } = await this.request<AssetCleanupJob | null>(
      `/projects/${projectId}/asset-cleanup`,
      { signal },
    );
    return data;
  }

  async startCleanup(projectId: string, key: string): Promise<AssetCleanupJob> {
    const { data } = await this.request<AssetCleanupJob>(
      `/projects/${projectId}/asset-cleanup`,
      { method: "POST", headers: { "Idempotency-Key": key } },
    );
    return data;
  }

  async getCleanup(
    projectId: string,
    jobId: string,
    after?: string,
    signal?: AbortSignal,
  ): Promise<AssetCleanupJob> {
    const query = after ? `?${new URLSearchParams({ after })}` : "";
    const { data } = await this.request<AssetCleanupJob>(
      `/projects/${projectId}/asset-cleanup/${jobId}${query}`,
      { signal },
    );
    return data;
  }

  async actOnCleanup(
    projectId: string,
    jobId: string,
    action: AssetCleanupAction,
  ): Promise<AssetCleanupJob> {
    const { data } = await this.request<AssetCleanupJob>(
      `/projects/${projectId}/asset-cleanup/${jobId}`,
      { method: "POST", body: JSON.stringify({ action }) },
    );
    return data;
  }

  async queryAssets(
    projectId: string,
    params: AssetQueryParams = {},
    signal?: AbortSignal,
  ): Promise<AssetQueryPage> {
    const query = new URLSearchParams();
    if (params.q) query.set("q", params.q);
    if (params.mediaType) query.set("mediaType", params.mediaType);
    if (params.canInsertImage !== undefined)
      query.set("canInsertImage", String(params.canInsertImage));
    if (params.folderId) query.set("folderId", params.folderId);
    if (params.scope) query.set("scope", params.scope);
    if (params.sort) query.set("sort", params.sort);
    if (params.direction) query.set("direction", params.direction);
    if (params.limit) query.set("limit", String(params.limit));
    if (params.cursor) query.set("cursor", params.cursor);
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<AssetQueryPage>(
      `/projects/${projectId}/assets/query${qs}`,
      { signal },
    );
    return data;
  }

  /**
   * Legacy `listAssets`: exactly one page of Asset identities. This path never
   * accumulates the library and never filters client-side; browsing uses
   * `queryAssets`, which also returns the current-version summary.
   */
  async listAssets(
    projectId: string,
    options: AssetQueryOptions = {},
  ): Promise<{
    items: Asset[];
    nextCursor: string | null;
    totalCount: number;
  }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<{
      items: CoreAsset[];
      nextCursor: string | null;
    }>(`/projects/${projectId}/assets${qs}`);
    const items = data.items.map((asset) => ({ ...asset }));
    return {
      items,
      nextCursor: data.nextCursor,
      // The contract has no total; report only this page's visible count.
      totalCount: items.length,
    };
  }

  async getAsset(
    assetId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Asset>> {
    const { data, headers } = await this.request<CoreAsset>(
      `/assets/${assetId}`,
      { signal },
    );
    const etag = headers.get("ETag") ?? "";
    return {
      value: { ...data },
      etag,
    };
  }

  async createAsset(
    projectId: string,
    input: CoreCreateAsset,
    idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<Asset> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey ?? randomId(),
    };
    const endpoint = `/projects/${projectId}/assets`;
    const { data } = onProgress
      ? await this.uploadJson<CoreAsset>(endpoint, input, headers, onProgress)
      : await this.request<CoreAsset>(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
        });
    return { ...data };
  }

  async importAssetFromUrl(
    projectId: string,
    input: CoreImportAssetFromUrl,
    idempotencyKey?: string,
  ): Promise<Asset> {
    const { data } = await this.request<CoreAsset>(
      `/projects/${projectId}/assets/import-url`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey ?? randomId(),
        },
        body: JSON.stringify(input),
      },
    );
    return { ...data };
  }

  async updateAsset(
    assetId: string,
    input: CoreUpdateAsset,
    etag: string,
  ): Promise<Tagged<Asset>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "If-Match": etag,
    };

    const { data, headers: resHeaders } = await this.request<CoreAsset>(
      `/assets/${assetId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify(input),
      },
    );
    return {
      value: { ...data },
      etag: resHeaders.get("ETag") ?? "",
    };
  }

  async listAssetVersions(
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AssetVersion[]> {
    const items: CoreAssetVersion[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreAssetVersion[];
        nextCursor: string | null;
      }>(`/assets/${assetId}/versions?${query.toString()}`, { signal });
      items.push(...data.items);
      if (data.nextCursor === cursor) break;
      cursor = data.nextCursor;
    } while (cursor);
    return items;
  }

  async replaceAsset(
    assetId: string,
    input: CoreReplaceAsset,
    idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<AssetVersion> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey ?? randomId(),
    };
    const endpoint = `/assets/${assetId}/versions`;
    const { data } = onProgress
      ? await this.uploadJson<CoreAssetVersion>(
          endpoint,
          input,
          headers,
          onProgress,
        )
      : await this.request<CoreAssetVersion>(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
        });
    return { ...data };
  }

  async getAssetVersion(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionDetails> {
    const { data } = await this.request<CoreAssetVersionDetails>(
      `/assets/${assetId}/versions/${version}`,
      { signal },
    );
    return { ...data };
  }

  async getAssetVersionPreview(
    assetId: string,
    version: number,
    variant: AssetPreviewVariant,
    signal?: AbortSignal,
  ): Promise<CoreAssetPreviewResponse> {
    const { data } = await this.request<CoreAssetPreviewResponse>(
      `/assets/${assetId}/versions/${version}/previews/${variant}`,
      { signal },
    );
    return { ...data };
  }

  async getAssetVersionContent(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionContent> {
    const { data } = await this.request<CoreAssetVersionContent>(
      `/assets/${assetId}/versions/${version}/content`,
      { signal },
    );
    return { ...data };
  }

  async getCitations(
    assetId: string,
    _projectId: string,
  ): Promise<AssetCitation[]> {
    // The formal contract has no citation/usage aggregation operation. Return
    // an empty list and let the view render the explicit unavailable state
    // (capabilities.citations=false); never fabricate citation rows.
    void assetId;
    return [];
  }

  async listAssetFolders(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreAssetFolderList> {
    const { data } = await this.request<CoreAssetFolderList>(
      `/projects/${projectId}/asset-folders`,
      { signal },
    );
    return data;
  }

  async getAssetFolder(folderId: string): Promise<Tagged<CoreAssetFolder>> {
    const { data, headers } = await this.request<CoreAssetFolder>(
      `/asset-folders/${folderId}`,
    );
    return { value: { ...data }, etag: headers.get("ETag") ?? "" };
  }

  async createAssetFolder(
    projectId: string,
    input: CoreCreateAssetFolder,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreAssetFolder>> {
    const { data, headers } = await this.request<CoreAssetFolder>(
      `/projects/${projectId}/asset-folders`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey ?? randomId(),
        },
        body: JSON.stringify(input),
      },
    );
    return { value: { ...data }, etag: headers.get("ETag") ?? "" };
  }

  async renameAssetFolder(
    folderId: string,
    input: CoreRenameAssetFolder,
    etag: string,
  ): Promise<Tagged<CoreAssetFolder>> {
    const { data, headers } = await this.request<CoreAssetFolder>(
      `/asset-folders/${folderId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: { ...data }, etag: headers.get("ETag") ?? "" };
  }

  async deleteAssetFolder(folderId: string): Promise<void> {
    await this.request<null>(`/asset-folders/${folderId}`, {
      method: "DELETE",
    });
  }

  async moveAssets(
    projectId: string,
    input: CoreMoveAssets,
    idempotencyKey?: string,
  ): Promise<CoreMoveAssetsResult> {
    const { data } = await this.request<CoreMoveAssetsResult>(
      `/projects/${projectId}/assets/move`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey ?? randomId(),
        },
        body: JSON.stringify(input),
      },
    );
    return data;
  }
}
