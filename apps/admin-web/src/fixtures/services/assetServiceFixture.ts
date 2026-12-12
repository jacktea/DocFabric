// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import type { components } from "@docfabric/core-client";
import type {
  AssetService,
  AssetCapabilities,
  CoreAssetFolder,
  Asset,
  AssetVersion,
  AssetCitation,
  CoreAssetVersionContent,
  CoreAssetFolderList,
  CoreCreateAssetFolder,
  CoreRenameAssetFolder,
  CoreMoveAssets,
  CoreMoveAssetsResult,
  AssetQueryOptions,
  AssetQueryParams,
  AssetQueryPage,
  AssetPreviewVariant,
  CoreAssetPreviewResponse,
  CoreCreateAsset,
  CoreImportAssetFromUrl,
  CoreUpdateAsset,
  CoreReplaceAsset,
  CoreAssetVersionDetails,
} from "../../services/assetService.ts";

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

const FIXTURE_PREVIEW_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==";

const FIXTURE_PREVIEW_BYTES = {
  width: 64,
  height: 36,
  byteSize: 151,
  sha256: "3226cac5f1caacd64f862ea80b9814dd17896a811e4219edb3eb0cb159040a42",
};

function fixtureImageInfo(asset: Asset): CoreAssetImageInfo {
  const inspection = fixtureInspection(asset);
  return {
    inspection,
    previewState: inspection.canInsertImage ? "ready" : "unavailable",
  };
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

export function parseFixedDimensions(
  dimensions: string | undefined,
): { width: number; height: number } | null {
  const match = /^(\d+)\s*[×x]\s*(\d+)$/.exec((dimensions ?? "").trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

export type CoreAssetImageInspection =
  components["schemas"]["AssetImageInspection"];

export type CoreAssetImageInfo = components["schemas"]["AssetImageInfo"];

function fixtureProblem(status: number, code: string): Error {
  const err = new Error(`${code} (${status})`);
  (err as Error & { status: number }).status = status;
  (err as Error & { code: string }).code = code;
  return err;
}

export type CoreAssetFolderSummary =
  components["schemas"]["AssetFolderSummary"];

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
