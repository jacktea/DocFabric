import net from "node:net";

export type BoundedBodyResult =
  { tooLarge: true } | { tooLarge: false; bytes: Buffer };

/**
 * 流式读取请求体并强制上限，防止 `Transfer-Encoding: chunked` 或缺失
 * `Content-Length` 的超大请求将全量缓冲打爆进程内存。
 */
export async function readRequestBodyWithinLimit(
  request: Request,
  maxBytes: number,
): Promise<BoundedBodyResult> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength.trim());
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      if (request.body) {
        await request.body.cancel().catch(() => undefined);
      }
      return { tooLarge: true };
    }
  }
  if (!request.body) {
    const ab = await request.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return { tooLarge: true };
    }
    return { tooLarge: false, bytes: Buffer.from(ab) };
  }
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { tooLarge: true };
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return { tooLarge: false, bytes: Buffer.concat(chunks, total) };
}

function normalizeIpLiteral(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;
  if (candidate.startsWith("[") && candidate.includes("]")) {
    const end = candidate.indexOf("]");
    candidate = candidate.slice(1, end);
  } else if (
    candidate.includes(":") &&
    candidate.includes(".") &&
    !candidate.startsWith("::ffff:")
  ) {
    // IPv4:port
    const colon = candidate.lastIndexOf(":");
    const host = candidate.slice(0, colon);
    if (net.isIPv4(host)) candidate = host;
  } else if (candidate.includes(":") && net.isIPv4(candidate.split(":")[0])) {
    candidate = candidate.split(":")[0];
  }
  const zoneIdx = candidate.indexOf("%");
  if (zoneIdx !== -1) candidate = candidate.slice(0, zoneIdx);
  if (candidate.startsWith("::ffff:")) {
    const mapped = candidate.slice("::ffff:".length);
    if (net.isIPv4(mapped)) candidate = mapped;
  }
  const family = net.isIP(candidate);
  if (family === 0) return null;
  return candidate;
}

function buildTrustedProxyBlockList(rawEnv: string | undefined): net.BlockList {
  const list = new net.BlockList();
  if (!rawEnv) return list;
  for (const part of rawEnv.split(",")) {
    const entry = part.trim();
    if (!entry) continue;
    const slash = entry.indexOf("/");
    if (slash === -1) {
      const ip = normalizeIpLiteral(entry);
      if (ip) list.addAddress(ip, net.isIPv6(ip) ? "ipv6" : "ipv4");
      continue;
    }
    const ip = normalizeIpLiteral(entry.slice(0, slash));
    const prefix = Number.parseInt(entry.slice(slash + 1), 10);
    if (!ip || !Number.isInteger(prefix)) continue;
    const isV6 = net.isIPv6(ip);
    const maxPrefix = isV6 ? 128 : 32;
    if (prefix < 0 || prefix > maxPrefix) continue;
    list.addSubnet(ip, prefix, isV6 ? "ipv6" : "ipv4");
  }
  return list;
}

function isTrustedProxyIp(blockList: net.BlockList, ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 0) return false;
  return blockList.check(ip, family === 6 ? "ipv6" : "ipv4");
}

/**
 * 仅在明确配置 `DOCFABRIC_TRUSTED_PROXIES` 时解析受信任的代理链：
 * - 默认未配置可信代理时，由于 Astro `@astrojs/node` 会将客户端伪造的
 *   `x-forwarded-for` 首跳写入 `context.clientAddress`，凡是带有 `x-forwarded-for`
 *   的请求一律剥离，返回 `null`（不透传任何 `x-forwarded-for` 到 Core）；仅无该请求头
 *   时才允许透传 `clientAddress`。
 * - 配置 `DOCFABRIC_TRUSTED_PROXIES` 后，从右向左跳过可信代理，取最右侧首个合法非代理 IP。
 */
export function resolveForwardedClientIp(
  request: Request,
  clientAddress?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const peerIp = normalizeIpLiteral(clientAddress);
  const trustedRaw = (env.DOCFABRIC_TRUSTED_PROXIES ?? "").trim();
  const xff = request.headers.get("x-forwarded-for");
  if (!trustedRaw) {
    if (xff) return null;
    return peerIp;
  }
  if (!xff) return peerIp;
  const trustedProxies = buildTrustedProxyBlockList(trustedRaw);
  const hops = xff
    .split(",")
    .map((item) => normalizeIpLiteral(item))
    .filter((item): item is string => item !== null);
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    const hop = hops[i];
    if (!isTrustedProxyIp(trustedProxies, hop)) {
      return hop;
    }
  }
  return hops[0] ?? peerIp;
}
