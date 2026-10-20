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
    if (this.snapshot) return structuredClone(this.snapshot);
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
    };
    return structuredClone(this.snapshot);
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
