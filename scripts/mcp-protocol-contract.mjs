import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const mcpProtocolFiles = [
  "api/fixtures/mcp-protocol.json",
  "scripts/mcp-protocol-contract.mjs",
];

const ALLOWED_VERSIONS = new Set(["2025-06-18", "2025-03-26"]);
const ALLOWED_SURFACES = new Set(["both", "admin", "reader"]);
const ALLOWED_JSONRPC_ERROR_CODES = new Set([
  -32700, -32600, -32601, -32602, -32603,
]);
const ALLOWED_TOOL_ERROR_CODES = new Set([
  "NOT_FOUND",
  "FORBIDDEN",
  "TOKEN_SCOPE_READ_ONLY",
  "ARCHIVED",
  "PRECONDITION_FAILED",
  "LOSSY_OVERWRITE_REQUIRES_CONFIRMATION",
  "VALIDATION_FAILED",
  "SEARCH_UNAVAILABLE",
  "RATE_LIMITED",
]);

/**
 * Validates a structured `isError: true` MCP tool result envelope against the
 * ADR-069 / mcp-server-spec §1.3 contract.
 * @param {unknown} result
 */
export function validateMcpToolErrorEnvelope(result) {
  if (!result || typeof result !== "object") {
    return { valid: false, reason: "result must be an object" };
  }
  const r = /** @type {Record<string, unknown>} */ (result);
  if (r.isError !== true) {
    return { valid: false, reason: "isError must be true" };
  }
  if (!Array.isArray(r.content) || r.content.length !== 1) {
    return { valid: false, reason: "content must be a single-element array" };
  }
  const first = r.content[0];
  if (
    !first ||
    typeof first !== "object" ||
    first.type !== "text" ||
    typeof first.text !== "string"
  ) {
    return { valid: false, reason: "content[0] must be a text entry" };
  }
  const sc = r.structuredContent;
  if (!sc || typeof sc !== "object" || Array.isArray(sc)) {
    return { valid: false, reason: "structuredContent must be an object" };
  }
  const errObj = /** @type {Record<string, unknown>} */ (sc);
  if (
    typeof errObj.code !== "string" ||
    !ALLOWED_TOOL_ERROR_CODES.has(errObj.code)
  ) {
    return {
      valid: false,
      reason: `unexpected tool error code: ${String(errObj.code)}`,
    };
  }
  if (typeof errObj.message !== "string" || errObj.message.trim() === "") {
    return {
      valid: false,
      reason: "structuredContent.message must be non-empty",
    };
  }
  if (typeof errObj.retryable !== "boolean") {
    return {
      valid: false,
      reason: "structuredContent.retryable must be a boolean",
    };
  }
  let parsedText;
  try {
    parsedText = JSON.parse(first.text);
  } catch {
    return { valid: false, reason: "content[0].text must be valid JSON" };
  }
  try {
    assert.deepEqual(parsedText, errObj);
  } catch {
    return {
      valid: false,
      reason: "content[0].text JSON must match structuredContent",
    };
  }
  return { valid: true };
}

/**
 * Validates `api/fixtures/mcp-protocol.json` structure and invariants.
 * @param {string} [fixturePath]
 */
export function checkMcpProtocolFixture(
  fixturePath = resolve(repoRoot, "api/fixtures/mcp-protocol.json"),
) {
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  // The MCP serverInfo.version is the OpenAPI contract version; read it from
  // the generated codegen manifest so a contract bump cannot leave the shared
  // MCP fixture advertising a stale version.
  const contractVersion = JSON.parse(
    readFileSync(resolve(repoRoot, "tools/codegen/manifest.json"), "utf8"),
  ).inputVersion;
  assert.equal(fixture.version, contractVersion);
  assert.deepEqual(fixture.supportedProtocolVersions, [
    "2025-06-18",
    "2025-03-26",
  ]);
  assert.equal(fixture.preferredProtocolVersion, "2025-06-18");
  assert.equal(fixture.limits?.adminMaxBodyBytes, 1_048_576);
  assert.equal(fixture.limits?.readerMaxBodyBytes, 131_072);

  assert.equal(fixture.surfaces?.admin?.endpoint, "/mcp/v1");
  assert.equal(
    fixture.surfaces?.admin?.serverInfo?.name,
    "docfabric-admin-mcp",
  );
  assert.equal(fixture.surfaces?.admin?.serverInfo?.version, contractVersion);
  assert.equal(fixture.surfaces?.admin?.supportsResources, false);

  assert.equal(fixture.surfaces?.reader?.endpoint, "/_mcp");
  assert.equal(
    fixture.surfaces?.reader?.serverInfo?.name,
    "docfabric-reader-mcp",
  );
  assert.equal(fixture.surfaces?.reader?.serverInfo?.version, contractVersion);
  assert.equal(fixture.surfaces?.reader?.supportsResources, true);

  assert(
    Array.isArray(fixture.cases) && fixture.cases.length >= 16,
    "cases must contain the Streamable HTTP matrix",
  );
  const seenCaseIds = new Set();
  for (const tc of fixture.cases) {
    assert.equal(typeof tc.id, "string");
    assert(!seenCaseIds.has(tc.id), `duplicate MCP fixture case id: ${tc.id}`);
    seenCaseIds.add(tc.id);
    assert(
      ALLOWED_SURFACES.has(tc.surface),
      `invalid surface on ${tc.id}: ${tc.surface}`,
    );
    assert.equal(typeof tc.request?.method, "string");
    assert.equal(typeof tc.expect?.status, "number");
    if (tc.expect.status === 405) {
      assert.equal(tc.expect.headers?.allow, "POST");
    }
    if (tc.expect.status === 202) {
      assert.equal(tc.expect.emptyBody, true);
    }
    if (tc.expect.jsonrpc) {
      if (tc.expect.jsonrpc.errorCode !== undefined) {
        assert(
          ALLOWED_JSONRPC_ERROR_CODES.has(tc.expect.jsonrpc.errorCode),
          `unexpected JSON-RPC error code on ${tc.id}: ${tc.expect.jsonrpc.errorCode}`,
        );
      }
      if (tc.expect.jsonrpc.protocolVersion !== undefined) {
        assert(
          ALLOWED_VERSIONS.has(tc.expect.jsonrpc.protocolVersion),
          `unexpected protocolVersion on ${tc.id}`,
        );
      }
    }
  }

  for (const requiredId of [
    "get-method-not-allowed",
    "delete-method-not-allowed",
    "non-json-content-type",
    "notification-initialized",
    "batch-array-rejected",
    "malformed-json-parse-error",
    "unknown-method-not-found",
    "initialize-negotiate-2025-06-18",
    "initialize-negotiate-2025-03-26",
    "initialize-negotiate-fallback-preferred",
  ]) {
    assert(
      seenCaseIds.has(requiredId),
      `missing required MCP case ${requiredId}`,
    );
  }

  assert(
    Array.isArray(fixture.toolErrorEnvelopes) &&
      fixture.toolErrorEnvelopes.length >= 4,
    "toolErrorEnvelopes must include structured isError examples",
  );
  const seenEnvIds = new Set();
  for (const env of fixture.toolErrorEnvelopes) {
    assert.equal(typeof env.id, "string");
    assert(!seenEnvIds.has(env.id), `duplicate envelope id: ${env.id}`);
    seenEnvIds.add(env.id);
    assert(ALLOWED_SURFACES.has(env.surface));
    const check = validateMcpToolErrorEnvelope(env.result);
    assert.equal(check.valid, true, `${env.id}: ${check.reason}`);
  }
  return {
    cases: fixture.cases.length,
    toolErrorEnvelopes: fixture.toolErrorEnvelopes.length,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const summary = checkMcpProtocolFixture();
  console.log(
    `MCP protocol fixture valid (${summary.cases} cases, ${summary.toolErrorEnvelopes} tool error envelopes).`,
  );
}
