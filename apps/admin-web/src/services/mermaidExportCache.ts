import {
  canonicalMermaidCode,
  hashMermaidCodeSha256,
  renderMermaidToPng,
} from "@docfabric/kdoc-renderer";
import type {
  MermaidRenderMissingRequest,
  PutMermaidRenderCacheRequest,
  TransferService,
} from "./transferService.ts";

const MERMAID_CACHE_BATCH_LIMIT = 20;
const MERMAID_MAX_BASE64_LEN = 11_000_000;
const sessionCachedKeys = new Set<string>();

export interface ExtractedMermaidCode {
  codeSha256: string;
  code: string;
}

function collectRawMermaidCodes(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (
    obj.type === "mermaidBlock" &&
    obj.attrs &&
    typeof obj.attrs === "object"
  ) {
    const rawCode = (obj.attrs as Record<string, unknown>).code;
    if (typeof rawCode === "string") {
      const canonical = canonicalMermaidCode(rawCode);
      if (canonical) {
        out.push(canonical);
      }
    }
  }
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) {
      collectRawMermaidCodes(child, out);
    }
  }
}

export async function extractUniqueMermaidDiagramsFromBody(
  body: unknown,
): Promise<ExtractedMermaidCode[]> {
  const rawCodes: string[] = [];
  collectRawMermaidCodes(body, rawCodes);
  if (rawCodes.length === 0) return [];
  const seen = new Set<string>();
  const out: ExtractedMermaidCode[] = [];
  for (const code of rawCodes) {
    const codeSha256 = await hashMermaidCodeSha256(code);
    if (seen.has(codeSha256)) continue;
    seen.add(codeSha256);
    out.push({ codeSha256, code });
  }
  return out;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export async function renderAndUploadMissingMermaidDiagrams(
  service: TransferService,
  projectId: string,
  items: ReadonlyArray<{ codeSha256: string; code: string }>,
  signal?: AbortSignal,
): Promise<void> {
  if (
    service.demo ||
    !projectId ||
    items.length === 0 ||
    typeof document === "undefined"
  ) {
    return;
  }

  const batch: PutMermaidRenderCacheRequest["items"] = [];
  const flushBatch = async () => {
    if (batch.length === 0) return;
    const payload: PutMermaidRenderCacheRequest = {
      items: batch.splice(0, batch.length),
    };
    await service.putMermaidRenderCache(projectId, payload, signal);
    for (const entry of payload.items) {
      sessionCachedKeys.add(`${projectId}:${entry.codeSha256}`);
    }
  };

  for (const item of items) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const cacheKey = `${projectId}:${item.codeSha256}`;
    if (sessionCachedKeys.has(cacheKey)) {
      continue;
    }
    const rendered = await renderMermaidToPng(item.code, {
      scale: 2,
      maxWidthPx: 2400,
    });
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (
      !rendered.ok ||
      !rendered.pngBase64 ||
      rendered.pngBase64.length > MERMAID_MAX_BASE64_LEN
    ) {
      continue;
    }
    batch.push({
      codeSha256: item.codeSha256,
      mediaType: "image/png",
      content: rendered.pngBase64,
    });
    if (batch.length >= MERMAID_CACHE_BATCH_LIMIT) {
      await flushBatch();
    }
  }
  await flushBatch();
}

export async function syncMermaidCacheForKdocBody(
  service: TransferService,
  projectId: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<void> {
  if (service.demo || !projectId || typeof document === "undefined") {
    return;
  }
  try {
    const diagrams = await extractUniqueMermaidDiagramsFromBody(body);
    if (diagrams.length === 0) return;
    const uncachedLocally = diagrams.filter(
      (d) => !sessionCachedKeys.has(`${projectId}:${d.codeSha256}`),
    );
    if (uncachedLocally.length === 0) return;

    const hashes = uncachedLocally.slice(0, 200).map((d) => d.codeSha256);
    const missingRes = await service.findMissingMermaidRenders(
      projectId,
      { hashes },
      signal,
    );
    const missingSet = new Set(missingRes.items.map((i) => i.codeSha256));
    for (const d of uncachedLocally) {
      if (!missingSet.has(d.codeSha256)) {
        sessionCachedKeys.add(`${projectId}:${d.codeSha256}`);
      }
    }
    const toRender = uncachedLocally.filter((d) =>
      missingSet.has(d.codeSha256),
    );
    await renderAndUploadMissingMermaidDiagrams(
      service,
      projectId,
      toRender,
      signal,
    );
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) {
      return;
    }
    // Best-effort cache population must never interrupt editing or saving.
  }
}

export async function ensureMermaidCacheForScope(
  service: TransferService,
  projectId: string,
  scope: MermaidRenderMissingRequest,
  signal?: AbortSignal,
): Promise<void> {
  if (service.demo || !projectId || typeof document === "undefined") {
    return;
  }
  try {
    const missing = await service.findMissingMermaidRenders(
      projectId,
      scope,
      signal,
    );
    const toRender = missing.items
      .filter((item): item is { codeSha256: string; code: string } =>
        Boolean(item.code && item.code.trim()),
      )
      .map((item) => ({
        codeSha256: item.codeSha256,
        code: item.code,
      }));
    await renderAndUploadMissingMermaidDiagrams(
      service,
      projectId,
      toRender,
      signal,
    );
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) {
      throw err;
    }
    // Viewer (403) / Archived (409) or transient browser raster issues fall back
    // safely to server-side source card degradation rather than blocking export.
  }
}

export function clearSessionMermaidCacheForTest(): void {
  sessionCachedKeys.clear();
}
