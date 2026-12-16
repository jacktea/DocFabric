import { demoServices } from "./demoServices.ts";
import type { components } from "@docfabric/core-client";
import type {
  KdocDrawingEditorRequest,
  KdocDrawingEditorResult,
  KdocDrawingPreview,
  KdocDrawingService,
} from "@docfabric/kdoc-editor/core";
import { randomId } from "../utils/randomId.ts";
import { DEFAULT_API_BASE_URL, managedFetch } from "./http.ts";

export type CoreCreateProjectDrawingRequest =
  components["schemas"]["CreateProjectDrawingRequest"];
export type CoreCreateDrawingRevisionRequest =
  components["schemas"]["CreateDrawingRevisionRequest"];
export type CoreDrawingRevision = components["schemas"]["DrawingRevision"];
export type CoreDrawingRevisionSchema =
  components["schemas"]["DrawingRevisionSchema"];

export class DrawingServiceError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "DrawingServiceError";
    this.status = status;
    this.code = code;
  }
}

export interface DrawingService {
  readonly demo: boolean;
  createDrawing(
    projectId: string,
    input: CoreCreateProjectDrawingRequest,
    idempotencyKey?: string,
  ): Promise<CoreDrawingRevision>;
  createRevision(
    projectId: string,
    drawingId: string,
    input: CoreCreateDrawingRevisionRequest,
    idempotencyKey?: string,
  ): Promise<CoreDrawingRevision>;
  getRevision(
    projectId: string,
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreDrawingRevision>;
  getRevisionSchema(
    projectId: string,
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreDrawingRevisionSchema>;
  getRevisionSvgUrl(
    projectId: string,
    drawingId: string,
    version: number,
  ): string;
  getRevisionSvgText(
    projectId: string,
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<string>;
}

const makeIdempotencyKey = (prefix: string) =>
  `${prefix}-${randomId().replace(/-/g, "").slice(0, 24)}`;

function mapDrawingProblemMessage(
  status: number,
  code?: string,
  fallback?: string,
): string {
  switch (code) {
    case "ARCHIVED":
      return "项目已归档，无法新建或修改画板";
    case "DRAWING_SCHEMA_INVALID":
      return "画板数据格式未通过校验，请检查画布内容后重试";
    case "DRAWING_SVG_UNSAFE":
      return "画板导出的 SVG 未通过安全扫描，已阻止保存";
    case "DRAWING_PAYLOAD_TOO_LARGE":
      return "画板内容超出体积上限（Schema/SVG 上限 4 MiB，PNG 上限 8 MiB）";
    case "FORBIDDEN":
      return "当前账号无权新建或编辑画板";
    case "NOT_FOUND":
      return "画板内容不可用或不存在";
    default:
      if (status === 409) return "项目已归档或请求幂等冲突，无法保存画板";
      if (status === 413) return "画板内容超出体积上限";
      if (status === 422) return "画板内容校验未通过";
      if (status === 403) return "当前账号无权操作此画板";
      if (status === 404) return "画板内容不可用";
      return fallback || `画板请求失败 (${status})`;
  }
}

async function parseErrorResponse(
  response: Response,
): Promise<DrawingServiceError> {
  let code: string | undefined;
  let detail: string | undefined;
  try {
    const body = (await response.json()) as {
      code?: string;
      detail?: string;
      title?: string;
    };
    code = body.code;
    detail = body.detail || body.title;
  } catch {
    // ignore non-json error body
  }
  return new DrawingServiceError(
    mapDrawingProblemMessage(response.status, code, detail),
    response.status,
    code,
  );
}

export class HttpDrawingService implements DrawingService {
  readonly demo = false;
  private readonly baseUrl: string;

  constructor(baseUrl: string = DEFAULT_API_BASE_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  getRevisionSvgUrl(
    projectId: string,
    drawingId: string,
    version: number,
  ): string {
    return `${this.baseUrl}/projects/${encodeURIComponent(projectId)}/drawings/${encodeURIComponent(drawingId)}/revisions/${version}/svg`;
  }

  async createDrawing(
    projectId: string,
    input: CoreCreateProjectDrawingRequest,
    idempotencyKey = makeIdempotencyKey("drw-create"),
  ): Promise<CoreDrawingRevision> {
    const response = await managedFetch(
      `${this.baseUrl}/projects/${encodeURIComponent(projectId)}/drawings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(input),
      },
    );
    if (!response.ok) throw await parseErrorResponse(response);
    return (await response.json()) as CoreDrawingRevision;
  }

  async createRevision(
    projectId: string,
    drawingId: string,
    input: CoreCreateDrawingRevisionRequest,
    idempotencyKey = makeIdempotencyKey("drw-rev"),
  ): Promise<CoreDrawingRevision> {
    const response = await managedFetch(
      `${this.baseUrl}/projects/${encodeURIComponent(projectId)}/drawings/${encodeURIComponent(drawingId)}/revisions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(input),
      },
    );
    if (!response.ok) throw await parseErrorResponse(response);
    return (await response.json()) as CoreDrawingRevision;
  }

  async getRevision(
    projectId: string,
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreDrawingRevision> {
    const response = await managedFetch(
      `${this.baseUrl}/projects/${encodeURIComponent(projectId)}/drawings/${encodeURIComponent(drawingId)}/revisions/${version}`,
      { headers: { accept: "application/json" }, signal },
    );
    if (!response.ok) throw await parseErrorResponse(response);
    return (await response.json()) as CoreDrawingRevision;
  }

  async getRevisionSchema(
    projectId: string,
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreDrawingRevisionSchema> {
    const response = await managedFetch(
      `${this.baseUrl}/projects/${encodeURIComponent(projectId)}/drawings/${encodeURIComponent(drawingId)}/revisions/${version}/schema`,
      { headers: { accept: "application/json" }, signal },
    );
    if (!response.ok) throw await parseErrorResponse(response);
    return (await response.json()) as CoreDrawingRevisionSchema;
  }

  async getRevisionSvgText(
    projectId: string,
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await managedFetch(
      this.getRevisionSvgUrl(projectId, drawingId, version),
      { headers: { accept: "image/svg+xml" }, signal },
    );
    if (!response.ok) throw await parseErrorResponse(response);
    return await response.text();
  }
}

export function encodeSvgDataUrl(svg: string): string {
  if (typeof Buffer !== "undefined") {
    return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
  }
  const bytes = new TextEncoder().encode(svg);
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

export function createDrawingService(demo = false): DrawingService {
  return demo
    ? demoServices().drawing()
    : new HttpDrawingService(DEFAULT_API_BASE_URL);
}

/**
 * 将宿主 DrawingService 收窄为 kdoc-editor 引擎接口 KdocDrawingService。
 */
export function createKdocDrawingService(
  drawingService: DrawingService,
  projectId: string,
  openDrawingEditor?: (
    request: KdocDrawingEditorRequest,
  ) => Promise<KdocDrawingEditorResult | null>,
): KdocDrawingService {
  return {
    getRevisionSvgUrl: (drawingId, version) =>
      drawingService.getRevisionSvgUrl(projectId, drawingId, version),
    ...(openDrawingEditor ? { openDrawingEditor } : {}),
    async getDrawingPreview(
      drawingId,
      version,
      signal,
    ): Promise<KdocDrawingPreview | null> {
      const svgText = await drawingService.getRevisionSvgText(
        projectId,
        drawingId,
        version,
        signal,
      );
      if (!svgText) return null;
      if (
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function" &&
        typeof Blob !== "undefined"
      ) {
        const blob = new Blob([svgText], {
          type: "image/svg+xml;charset=utf-8",
        });
        const objectUrl = URL.createObjectURL(blob);
        return {
          src: objectUrl,
          release: () => URL.revokeObjectURL(objectUrl),
        };
      }
      return {
        src: encodeSvgDataUrl(svgText),
      };
    },
  };
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { FixtureDrawingService } from "../fixtures/services/drawingServiceFixture.ts";
