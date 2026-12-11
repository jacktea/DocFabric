import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkMcpProtocolFixture,
  validateMcpToolErrorEnvelope,
} from "./mcp-protocol-contract.mjs";

test("shared mcp-protocol.json satisfies Streamable HTTP and JSON-RPC 2.0 invariants", () => {
  const summary = checkMcpProtocolFixture();
  assert(summary.cases >= 18);
  assert(summary.toolErrorEnvelopes >= 4);
});

test("validateMcpToolErrorEnvelope rejects mismatched text and unknown error codes", () => {
  assert.equal(
    validateMcpToolErrorEnvelope({
      isError: false,
      content: [{ type: "text", text: "{}" }],
      structuredContent: { code: "NOT_FOUND", message: "x", retryable: false },
    }).valid,
    false,
  );
  assert.equal(
    validateMcpToolErrorEnvelope({
      isError: true,
      content: [{ type: "text", text: '{"code":"NOT_FOUND"}' }],
      structuredContent: {
        code: "NOT_FOUND",
        message: "missing",
        retryable: false,
      },
    }).valid,
    false,
  );
  assert.equal(
    validateMcpToolErrorEnvelope({
      isError: true,
      content: [
        {
          type: "text",
          text: '{"code":"UNREGISTERED","message":"bad","retryable":false}',
        },
      ],
      structuredContent: {
        code: "UNREGISTERED",
        message: "bad",
        retryable: false,
      },
    }).valid,
    false,
  );
});
