import { FIXTURE_DOCUMENTS } from "./mockData.ts";
import {
  EditorError,
  type EditorService,
  type EditorSnapshot,
  type SaveDraft,
  type Tagged,
  type WorkingCopy,
  type Editorial,
  type Revision,
} from "../services/editorService.ts";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";

const body: KDocDocument = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "editor-intro",
      attrs: { level: 2 },
      content: [{ type: "text", text: "配置用户与角色权限" }],
    },
    {
      type: "paragraph",
      id: "editor-description",
      content: [
        {
          type: "text",
          text: "在 AirPLM 中，知识空间承载内容归属与权限。通过以下步骤，为团队配置合适的角色与访问范围。",
        },
      ],
    },
    {
      type: "callout",
      id: "editor-tip",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "editor-tip-text",
          content: [
            {
              type: "text",
              text: "集合用于组织同一文档的多个入口，不形成独立权限边界。",
              marks: [{ type: "bold" }],
            },
          ],
        },
      ],
    },
    {
      type: "heading",
      id: "editor-steps",
      attrs: { level: 2 },
      content: [{ type: "text", text: "配置步骤" }],
    },
    {
      type: "bulletList",
      id: "editor-list",
      content: [
        {
          type: "listItem",
          id: "editor-item-1",
          content: [
            {
              type: "paragraph",
              id: "editor-item-text-1",
              content: [
                { type: "text", text: "在项目设置中确认成员与默认角色。" },
              ],
            },
          ],
        },
        {
          type: "listItem",
          id: "editor-item-2",
          content: [
            {
              type: "paragraph",
              id: "editor-item-text-2",
              content: [
                {
                  type: "text",
                  text: "按知识空间设置继承规则，再核对文档的有效权限。",
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "codeBlock",
      id: "editor-code",
      attrs: { language: "shell" },
      content: [
        {
          type: "text",
          text: "# 检查文档与空间的权限范围\nGET /projects/{projectId}/permissions?documentId={documentId}",
        },
      ],
    },
    {
      type: "image",
      id: "editor-asset-img",
      attrs: {
        assetId: "ast-arch-diagram",
        altText: "AirPLM 权限架构示意图",
      },
    },
    {
      type: "snippetRef",
      id: "editor-snippet-disclaimer",
      attrs: {
        snippetId: "snp-security-disclaimer",
        revision: 3,
      },
    },
  ],
};

/** Explicit in-memory demo only. Production errors never fall back to this service. */
export class FixtureEditorService implements EditorService {
  readonly demo = true;
  snapshot: EditorSnapshot | null = null;
  revisions: Revision[] = [];
  readonly scenario: string;
  constructor(scenario = "") {
    this.scenario = scenario;
  }
  async load(id: string, locale: string): Promise<EditorSnapshot> {
    if (this.scenario === "loading")
      await new Promise((resolve) => setTimeout(resolve, 10000));
    if (this.scenario === "error") throw new EditorError(503, null);
    if (this.scenario === "unauthorized") throw new EditorError(401, null);
    if (
      this.snapshot &&
      this.snapshot.document.documentId === id &&
      this.snapshot.draft.value.locale === locale
    ) {
      return structuredClone(this.snapshot);
    }
    const d = FIXTURE_DOCUMENTS.find((d) => d.id === id);
    const variant = d?.variants.find((v) => v.locale === locale);
    if (!d || !variant) throw new EditorError(404, null);
    const frozen =
      this.scenario === "archived" || d.editorialState === "archived";
    const draft: WorkingCopy = {
      documentId: id,
      locale,
      title: variant.title,
      audience: (variant.audience as WorkingCopy["audience"]) ?? "Customer",
      applicableProductVersionIds: variant.applicableProductVersionIds ?? [],
      workingCopyVersion: "demo-v1",
      approvedRevision: variant.approvedRevision,
      body: (this.scenario === "empty"
        ? { ...body, content: [] }
        : structuredClone(body)) as WorkingCopy["body"],
    };
    const editorial: Editorial = {
      documentId: id,
      locale,
      editorialState: frozen ? "archived" : variant.editorialState,
      reviewRevision: variant.reviewRevision,
      approvedRevision: variant.approvedRevision,
      decisions: [],
    };
    this.snapshot = {
      document: {
        documentId: id,
        projectId: d.projectId,
        spaceId: d.spaceId,
        ownerUserId: d.ownerUserId,
        membership: {
          collectionIds: d.collections.map((c) => c.id),
          primaryCollectionId:
            d.collections.find((c) => c.isPrimary)?.id ?? null,
        },
        variants: d.variants.map((v) => ({
          ...v,
          audience: v.audience as WorkingCopy["audience"],
        })),
        authorization: {
          principalId: "demo-user",
          organizationId: "demo-org",
          projectId: d.projectId,
          spaceId: d.spaceId,
          role: "editor",
        },
      },
      documentEtag: '"demo-doc-v1"',
      draft: { value: draft, etag: '"demo-v1"' },
      editorial: { value: editorial, etag: '"demo-e1"' },
      actions:
        this.scenario === "viewer"
          ? ["read"]
          : ["read", "edit", "submit_review"],
      frozen,
      spaceName: d.spaceName,
      collections: d.collections.map((c) => ({
        collectionId: c.id,
        name: c.name,
      })),
      availableCollections: [
        { collectionId: "col-admin-guide", name: "管理员指南" },
        { collectionId: "col-security-compliance", name: "安全与合规" },
        { collectionId: "col-api-ref", name: "API 接口参考" },
        { collectionId: "col-quick-start", name: "快速入门手册" },
      ],
      availableVersions: [
        {
          versionId: "ver-2-1",
          projectId: d.projectId,
          key: "v2.1",
          name: "AirPLM v2.1 LTS",
          status: "maintenance",
          authorization: {
            principalId: "demo-user",
            organizationId: "demo-org",
            projectId: d.projectId,
            spaceId: d.spaceId,
            role: "editor",
          },
        },
        {
          versionId: "ver-3-0",
          projectId: d.projectId,
          key: "v3.0",
          name: "AirPLM v3.0 Current",
          status: "active",
          authorization: {
            principalId: "demo-user",
            organizationId: "demo-org",
            projectId: d.projectId,
            spaceId: d.spaceId,
            role: "editor",
          },
        },
        {
          versionId: "ver-3-1",
          projectId: d.projectId,
          key: "v3.1",
          name: "AirPLM v3.1 Preview",
          status: "active",
          authorization: {
            principalId: "demo-user",
            organizationId: "demo-org",
            projectId: d.projectId,
            spaceId: d.spaceId,
            role: "editor",
          },
        },
      ],
    };
    return structuredClone(this.snapshot!);
  }
  async updateMembership(
    _id: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
    etag: string,
  ): Promise<Tagged<EditorSnapshot["document"]>> {
    if (!this.snapshot || this.snapshot.frozen)
      throw new EditorError(409, null);
    if (this.scenario === "conflict" || etag !== this.snapshot.documentEtag)
      throw new EditorError(412, null);
    const availableIds = new Set(
      this.snapshot.availableCollections.map((c) => c.collectionId),
    );
    for (const cid of membership.collectionIds) {
      if (!availableIds.has(cid)) throw new EditorError(422, null);
    }
    if (
      membership.primaryCollectionId !== null &&
      !membership.collectionIds.includes(membership.primaryCollectionId)
    ) {
      throw new EditorError(422, null);
    }
    const newDocEtag = `"demo-doc-${crypto.randomUUID()}"`;
    this.snapshot.document = {
      ...this.snapshot.document,
      membership: {
        collectionIds: [...membership.collectionIds],
        primaryCollectionId: membership.primaryCollectionId,
      },
    };
    this.snapshot.documentEtag = newDocEtag;
    const availableMap = new Map(
      this.snapshot.availableCollections.map((c) => [c.collectionId, c.name]),
    );
    this.snapshot.collections = membership.collectionIds.map((cid) => ({
      collectionId: cid,
      name: availableMap.get(cid) ?? cid,
    }));
    return {
      value: structuredClone(this.snapshot.document),
      etag: newDocEtag,
    };
  }
  async getDocument(id: string): Promise<Tagged<EditorSnapshot["document"]>> {
    if (!this.snapshot || this.snapshot.document.documentId !== id)
      throw new EditorError(404, null);
    return {
      value: structuredClone(this.snapshot.document),
      etag: this.snapshot.documentEtag,
    };
  }
  async save(
    _id: string,
    _locale: string,
    input: SaveDraft,
    etag: string,
  ): Promise<Tagged<WorkingCopy>> {
    if (!this.snapshot || this.snapshot.frozen)
      throw new EditorError(409, null);
    if (this.scenario === "conflict" || etag !== this.snapshot.draft.etag)
      throw new EditorError(412, null);
    const version = `demo-${crypto.randomUUID()}`;
    const newDocEtag = `"demo-doc-${crypto.randomUUID()}"`;
    this.snapshot.draft = {
      value: {
        ...this.snapshot.draft.value,
        title: input.title,
        audience: input.audience,
        applicableProductVersionIds: input.applicableProductVersionIds,
        body: structuredClone(input.body),
        workingCopyVersion: version,
      },
      etag: `"${version}"`,
    };
    this.snapshot.documentEtag = newDocEtag;
    this.snapshot.document = {
      ...this.snapshot.document,
      variants: this.snapshot.document.variants.map((v) =>
        v.locale === _locale
          ? {
              ...v,
              title: input.title,
              audience: input.audience,
              applicableProductVersionIds: input.applicableProductVersionIds,
            }
          : v,
      ),
    };
    return structuredClone(this.snapshot.draft);
  }
  async freeze(
    _id: string,
    _locale: string,
    input: {
      expectedWorkingCopyVersion: string;
      expectedApprovedRevision: number | null;
    },
    _key: string,
  ) {
    if (
      !this.snapshot ||
      this.snapshot.frozen ||
      input.expectedWorkingCopyVersion !==
        this.snapshot.draft.value.workingCopyVersion
    )
      throw new EditorError(409, null);
    const {
      workingCopyVersion,
      approvedRevision: _approved,
      ...content
    } = this.snapshot.draft.value;
    const revision = {
      ...structuredClone(content),
      sourceWorkingCopyVersion: workingCopyVersion,
      revision:
        (this.snapshot.editorial.value.approvedRevision ?? 0) +
        this.revisions.length +
        1,
    };
    this.revisions.push(revision);
    return structuredClone(revision);
  }
  async decide(
    _id: string,
    _locale: string,
    input: { action: string; revision: number | null },
    etag: string,
    _key: string,
  ): Promise<Tagged<Editorial>> {
    if (
      !this.snapshot ||
      etag !== this.snapshot.editorial.etag ||
      this.snapshot.frozen
    )
      throw new EditorError(412, null);
    this.snapshot.editorial = {
      value: {
        ...this.snapshot.editorial.value,
        editorialState: input.action === "archive" ? "archived" : "in_review",
        reviewRevision: input.action === "submit" ? input.revision : null,
      },
      etag: `"demo-e-${crypto.randomUUID()}"`,
    };
    this.snapshot.frozen = input.action === "archive";
    return structuredClone(this.snapshot.editorial);
  }
  async history() {
    return structuredClone(this.revisions);
  }
}
