// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type {
  DrawingService,
  CoreCreateProjectDrawingRequest,
  CoreDrawingRevision,
  CoreCreateDrawingRevisionRequest,
  CoreDrawingRevisionSchema,
} from "../../services/drawingService.ts";
import { DrawingServiceError } from "../../services/drawingService.ts";
import { encodeSvgDataUrl } from "../../services/drawingService.ts";

export class FixtureDrawingService implements DrawingService {
  readonly demo = true;
  private readonly store = new Map<
    string,
    { projectId: string; title: string; revisions: FixtureRevisionRecord[] }
  >();
  private seq = 1;

  constructor() {
    this.store.set("drw_demo_arch", {
      projectId: "proj-docfabric",
      title: "系统架构示例图",
      revisions: [
        {
          meta: {
            drawingId: "drw_demo_arch",
            version: 1,
            title: "系统架构示例图",
            widthPx: 400,
            heightPx: 220,
            svgSha256: "0".repeat(64),
            hasPng: false,
            createdAt: "2026-12-04T00:00:00Z",
          },
          schemaJson: DEMO_SCHEMA_JSON,
          svgContent: DEMO_SVG_CONTENT,
        },
      ],
    });
  }

  private requireEntry(projectId: string, drawingId: string) {
    const entry = this.store.get(drawingId);
    if (!entry || entry.projectId !== projectId) {
      throw new DrawingServiceError("画板内容不可用", 404, "NOT_FOUND");
    }
    return entry;
  }

  private requireRevision(
    projectId: string,
    drawingId: string,
    version: number,
  ) {
    const entry = this.requireEntry(projectId, drawingId);
    const rev = entry.revisions.find((r) => r.meta.version === version);
    if (!rev) {
      throw new DrawingServiceError("画板内容不可用", 404, "NOT_FOUND");
    }
    return rev;
  }

  getRevisionSvgUrl(
    projectId: string,
    drawingId: string,
    version: number,
  ): string {
    const entry = this.store.get(drawingId);
    if (!entry || entry.projectId !== projectId) return "";
    const rev = entry.revisions.find((r) => r.meta.version === version);
    if (!rev) return "";
    return encodeSvgDataUrl(rev.svgContent);
  }

  async createDrawing(
    projectId: string,
    input: CoreCreateProjectDrawingRequest,
  ): Promise<CoreDrawingRevision> {
    const id = `drw_demo_${this.seq++}`;
    const title = input.title?.trim() ?? "";
    const meta: CoreDrawingRevision = {
      drawingId: id,
      version: 1,
      title,
      widthPx: input.widthPx,
      heightPx: input.heightPx,
      svgSha256: "1".repeat(64),
      hasPng: Boolean(input.pngBase64),
      createdAt: new Date().toISOString(),
    };
    this.store.set(id, {
      projectId,
      title,
      revisions: [
        {
          meta,
          schemaJson: input.schemaJson,
          svgContent: input.svgContent,
        },
      ],
    });
    return meta;
  }

  async createRevision(
    projectId: string,
    drawingId: string,
    input: CoreCreateDrawingRevisionRequest,
  ): Promise<CoreDrawingRevision> {
    const entry = this.requireEntry(projectId, drawingId);
    const nextVersion = entry.revisions.length + 1;
    const title = input.title !== undefined ? input.title.trim() : entry.title;
    entry.title = title;
    const meta: CoreDrawingRevision = {
      drawingId,
      version: nextVersion,
      title,
      widthPx: input.widthPx,
      heightPx: input.heightPx,
      svgSha256: String(nextVersion).repeat(64).slice(0, 64),
      hasPng: Boolean(input.pngBase64),
      createdAt: new Date().toISOString(),
    };
    entry.revisions.push({
      meta,
      schemaJson: input.schemaJson,
      svgContent: input.svgContent,
    });
    return meta;
  }

  async getRevision(
    projectId: string,
    drawingId: string,
    version: number,
  ): Promise<CoreDrawingRevision> {
    return this.requireRevision(projectId, drawingId, version).meta;
  }

  async getRevisionSchema(
    projectId: string,
    drawingId: string,
    version: number,
  ): Promise<CoreDrawingRevisionSchema> {
    const rev = this.requireRevision(projectId, drawingId, version);
    return {
      drawingId,
      version,
      title: rev.meta.title,
      schemaJson: rev.schemaJson,
      schemaSha256: rev.meta.svgSha256,
    };
  }

  async getRevisionSvgText(
    projectId: string,
    drawingId: string,
    version: number,
  ): Promise<string> {
    return this.requireRevision(projectId, drawingId, version).svgContent;
  }
}

const DEMO_SVG_CONTENT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 220" width="400" height="220"><rect x="0" y="0" width="400" height="220" fill="#ffffff"/><rect x="80" y="78" width="240" height="64" rx="10" fill="#eef2ff" stroke="#4f46e5" stroke-width="2"/><text x="200" y="115" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="600" fill="#1e293b">DocFabric Drawing Demo</text></svg>`;

const DEMO_SCHEMA_JSON = JSON.stringify({
  schemaVersion: 1,
  settings: {
    background: "#ffffff",
    grid: { visible: true, size: 16, color: "#e2e8f0", snap: true },
  },
  elements: [
    {
      visualId: "node_1",
      parentVisualId: null,
      zIndex: 1,
      locked: false,
      kind: "decoration-node",
      shape: "rectangle",
      transform: { x: 80, y: 80, width: 160, height: 64, rotation: 0 },
      text: { value: "DocFabric Core" },
      style: {
        fill: { color: "#eef2ff", opacity: 100 },
        stroke: { style: "solid", width: 1.5, color: "#4f46e5", opacity: 100 },
        opacity: 100,
        text: {
          color: "#1e293b",
          background: { color: "transparent", opacity: 0 },
          fontFamily: "sans-serif",
          fontSize: 14,
          fontWeight: 600,
          italic: false,
          underline: false,
          strikeThrough: false,
          horizontalAlign: "center",
          verticalAlign: "middle",
        },
      },
    },
  ],
  edges: [],
});

interface FixtureRevisionRecord {
  meta: CoreDrawingRevision;
  schemaJson: string;
  svgContent: string;
}
