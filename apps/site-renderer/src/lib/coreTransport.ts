// P3-T022 server-side Core transport. The same-origin reader gateway must keep
// Core's exact status, Location and Set-Cookie bytes, and the Node HTTP client
// lets the caller set the request headers verbatim (unlike `fetch`, which
// normalizes some of them). Redirects are never followed: a 303 from Core is
// the answer, not an intermediate step.
import http from "node:http";
import https from "node:https";

export interface CoreTransportRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  timeoutMs?: number;
}

export interface CoreTransportResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** One explicit Core API URL; `coreBaseUrl` already carries `/api/v1`. */
export function coreApiUrl(coreBaseUrl: string, path: string): string {
  return `${coreBaseUrl.replace(/\/+$/, "")}${path}`;
}

export function coreRequest(
  request: CoreTransportRequest,
): Promise<CoreTransportResponse> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(request.url);
    } catch {
      reject(new Error("invalid Core URL"));
      return;
    }
    const transport = target.protocol === "https:" ? https : http;
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      reject(new Error("unsupported Core protocol"));
      return;
    }
    const timeoutMs = request.timeoutMs ?? 10_000;
    const nodeRequest = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: request.method ?? "GET",
        headers: request.headers ?? {},
        timeout: timeoutMs,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 502,
            headers: response.headers,
            body: Buffer.concat(chunks),
          });
        });
        response.on("error", reject);
      },
    );
    nodeRequest.on("timeout", () => {
      nodeRequest.destroy(new Error("Core request timed out"));
    });
    nodeRequest.on("error", reject);
    if (request.body !== undefined) nodeRequest.write(request.body);
    nodeRequest.end();
  });
}
