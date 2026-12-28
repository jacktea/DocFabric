import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import SwaggerParser from "@apidevtools/swagger-parser";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  generatorView,
  generate,
  root,
  inputs,
  outputs,
} from "./api-codegen.mjs";
import { routes, loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
import { validateExchange } from "./api-protocol.mjs";

test("KDoc relocation retains every definition/assertion; stale generation and missing input fail", async (t) => {
  const raw = /** @type {any} */ (
    await SwaggerParser.parse(join(root, "api/openapi.yaml"))
  );
  const kdoc = JSON.parse(
    readFileSync(join(root, "api/schemas/kdoc.schema.json"), "utf8"),
  );
  const view = generatorView(raw, kdoc);
  /** @param {string} name @param {any} source */
  const restore = (name, source) => {
    const restored = structuredClone(view.components.schemas[name]);
    restored.$id = source.$id;
    restored.$defs = Object.fromEntries(
      Object.keys(source.$defs).map((key) => [
        key,
        view.components.schemas[`${name}_${key}`],
      ]),
    );
    const text = JSON.stringify(restored).replaceAll(
      `#/components/schemas/${name}_`,
      "#/$defs/",
    );
    assert.deepEqual(JSON.parse(text), source);
  };
  restore("KDoc", kdoc);
  const restoredAPI = structuredClone(view);
  for (const [name, source] of [["KDoc", kdoc]]) {
    restoredAPI.components.schemas[name] = raw.components.schemas[name];
    for (const key of Object.keys(source.$defs))
      delete restoredAPI.components.schemas[`${name}_${key}`];
  }
  assert.deepEqual(restoredAPI, raw);
  assert.equal(view.openapi, "3.1.0");
  const ajv = new Ajv2020({ strict: false });
  // All published API assertions, including nullable unions, still appear verbatim.
  for (const [name, schema] of Object.entries(raw.components.schemas))
    if (name !== "KDoc")
      assert.deepEqual(view.components.schemas[name], schema);
  assert(
    ajv.compile(kdoc)(
      JSON.parse(
        readFileSync(
          join(root, "api/schemas/fixtures/kdoc-valid.json"),
          "utf8",
        ),
      ),
    ),
  );
  // Also compile the relocated view as JSON Schema, so a stale resource $id
  // cannot make the new local refs unresolvable even if generators ignore it.
  const relocated = new Ajv2020({ strict: false }).compile({
    $ref: "#/components/schemas/KDoc",
    components: view.components,
  });
  const original = new Ajv2020({ strict: false }).compile(kdoc);
  const sampleValid = JSON.parse(
    readFileSync(join(root, "api/schemas/fixtures/kdoc-valid.json"), "utf8"),
  );
  const cases = [
    ["kdoc-valid", sampleValid],
    [
      "kdoc-valid-document-links",
      JSON.parse(
        readFileSync(
          join(root, "api/schemas/fixtures/kdoc-valid-document-links.json"),
          "utf8",
        ),
      ),
    ],
    [
      "kdoc-rich-document",
      JSON.parse(
        readFileSync(
          join(root, "api/schemas/fixtures/kdoc-rich-document.json"),
          "utf8",
        ),
      ),
    ],
    ["unsupported-version", { ...sampleValid, version: 2 }],
    [
      "forbidden-html",
      { ...sampleValid, content: [{ type: "html", id: "bad-html" }] },
    ],
  ];
  for (const [name, value] of cases) {
    assert.equal(
      relocated(value),
      original(value),
      `relocated Schema: ${name}`,
    );
  }
  await generate("check");
  const copy = mkdtempSync(join(tmpdir(), "docfabric-codegen-drift-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const file of new Set([...inputs, ...outputs])) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    writeFileSync(join(copy, file), readFileSync(join(root, file)));
  }
  writeFileSync(join(copy, outputs[0]), "// stale output\n");
  await assert.rejects(generate("check", copy), /Codegen drift/);
  rmSync(join(copy, "api/schemas/kdoc.schema.json"));
  await assert.rejects(generate("check", copy), /ENOENT/);
});

test(
  "TS fetch client and generated Go strict HTTP binding preserve complete shared exchanges",
  { timeout: 60000 },
  async (t) => {
    const protocol = JSON.parse(
      readFileSync(join(root, "api/fixtures/protocol.json"), "utf8"),
    );
    const cases = JSON.parse(
      readFileSync(join(root, "api/fixtures/cases.json"), "utf8"),
    );
    /** @type {any[]} */
    const exchanges = protocol.entries.filter(
      (/** @type {any} */ e) => e.expect === "valid",
    );
    for (const sequence of protocol.sequences.filter(
      (/** @type {any} */ s) => s.expect === "valid",
    ))
      for (const [i, exchange] of sequence.exchanges.entries())
        exchanges.push({ ...exchange, id: `${sequence.id}-${i}` });
    for (const [id] of Object.entries(routes)) {
      const request = cases.entries.find(
        (/** @type {any} */ c) =>
          c.operationId === id &&
          c.direction === "request" &&
          c.expect === "valid",
      );
      const response = cases.entries.find(
        (/** @type {any} */ c) =>
          c.operationId === id &&
          c.direction === "response" &&
          c.expect === "valid" &&
          c.status < 400,
      );
      assert(request && response, id);
      exchanges.push({
        id: `base-${id}`,
        operationId: id,
        request: request.input,
        response: { status: response.status, input: response.input },
      });
    }
    for (const e of exchanges) {
      const [route, method] =
        routes[/** @type {keyof typeof routes} */ (e.operationId)];
      e.route = route;
      e.method = method.toUpperCase();
    }
    const directory = mkdtempSync(join(tmpdir(), "docfabric-codegen-http-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const fixture = join(directory, "exchanges.json");
    writeFileSync(fixture, JSON.stringify(exchanges));
    const binary = join(directory, "probe");
    execFileSync("go", ["build", "-o", binary, "./cmd/codegenspike"], {
      cwd: join(root, "backend"),
      env: { ...process.env, GOTOOLCHAIN: "local" },
    });
    const child = spawn(binary, [fixture], { stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout });
    const [baseUrl] = await Promise.race([
      once(lines, "line"),
      once(child, "exit").then(() => {
        throw new Error("probe exited before ready");
      }),
    ]);
    const { createCoreClient } = await import(
      new URL("../packages/core-client/src/index.ts", import.meta.url).href
    );
    const client = createCoreClient({ baseUrl });
    const api = await loadOpenAPI();
    const validator = compileAPI(api);
    for (const e of exchanges) {
      const contentType =
        e.response.input.headers?.["content-type"] ??
        e.response.input.headers?.["Content-Type"];
      const isStream =
        typeof contentType === "string" &&
        contentType.startsWith("text/event-stream");
      // Non-JSON success bodies (Markdown text, ZIP, OOXML, PDF) are read as
      // text so the client does not attempt JSON parsing. A binary export body
      // is then base64 text of the exact bytes and is compared decoded.
      const nonJsonBody =
        typeof contentType === "string" &&
        !contentType.startsWith("text/event-stream") &&
        !contentType.startsWith("application/json") &&
        !contentType.startsWith("application/problem+json");
      const isBinary = nonJsonBody && !String(contentType).startsWith("text/");
      // P2-T109: a multipart upload fixture records its parts as one object. The
      // generated client must send real parts (a FormData body), never JSON, so
      // the probe can verify the declared file plus every text field.
      const multipart =
        e.request.body !== undefined &&
        api.paths[e.route][e.method.toLowerCase()].requestBody?.content?.[
          "multipart/form-data"
        ] !== undefined;
      let requestBody = e.request.body;
      if (multipart) {
        requestBody = new FormData();
        const fields = { ...e.request.body };
        // The filename parameter is the multipart part's own name; the contract
        // also declares an explicit `fileName` text field, which stays a field.
        // Only a single-file upload carries the binary part; an archive commit
        // sends the staged previewJobId and no file at all.
        if (fields.file !== null && fields.file !== undefined) {
          requestBody.append(
            "file",
            new Blob([fields.file], { type: "application/octet-stream" }),
            fields.fileName ?? "upload.bin",
          );
        }
        delete fields.file;
        // A multipart text part cannot be null: the fixture records null for a
        // part the other commit shape carries, which means "absent here".
        for (const [name, value] of Object.entries(fields))
          if (value !== null && value !== undefined)
            requestBody.append(
              name,
              typeof value === "string" ? value : JSON.stringify(value),
            );
      }
      const result = await /** @type {any} */ (client).request(
        e.method,
        e.route,
        {
          params: {
            path: e.request.path,
            query: e.request.query,
            header: e.request.headers,
          },
          body: requestBody,
          headers: {
            "X-Spike-Case": e.id,
            Authorization: "Bearer fixture-only",
          },
          ...(isStream
            ? { parseAs: "text" }
            : isBinary
              ? { parseAs: "arrayBuffer" }
              : nonJsonBody
                ? { parseAs: "text" }
                : {}),
          // Login endpoints answer with a 303 to an external IdP/return URL;
          // the API client must surface it, never follow it.
          redirect: "manual",
        },
      );
      assert.equal(
        result.response.status,
        e.response.status,
        `${e.id}: ${JSON.stringify(result.error)}`,
      );
      // A content-free response (e.g. 204 or 304) carries no JSON body; the
      // fixtures represent that as null while openapi-fetch reports undefined
      // (204) or "" (304 without Content-Length).
      const body =
        result.response.status === 304
          ? null
          : (result.data ?? result.error ?? null);
      // A binary body crosses the client as bytes; the fixture records the same
      // bytes as base64 text, which is also what the protocol validator compares.
      const fixtureBody = isBinary
        ? Buffer.from(body).toString("base64")
        : body;
      if (isBinary)
        assert.equal(
          fixtureBody,
          e.response.input.body,
          `${e.id}: complete binary response body`,
        );
      else
        assert.deepEqual(
          body,
          e.response.input.body,
          `${e.id}: complete generated response body`,
        );
      for (const [name, value] of Object.entries(e.response.input.headers))
        assert.equal(
          result.response.headers.get(name),
          value,
          `${e.id}: ${name}`,
        );
      const actual = {
        ...e,
        response: {
          status: result.response.status,
          input: {
            headers: Object.fromEntries(
              Object.keys(e.response.input.headers).map((name) => [
                name,
                result.response.headers.get(name),
              ]),
            ),
            body: fixtureBody,
          },
        },
      };
      assert.deepEqual(
        validateExchange(api, actual, validator),
        { valid: true, errors: [] },
        e.id,
      );
    }
    // A changed request must not silently receive a recorded success response.
    const save = exchanges.find((e) => e.id === "base-saveWorkingCopy");
    assert(save);
    const changed = await /** @type {any} */ (client).request(
      save.method,
      save.route,
      {
        params: {
          path: save.request.path,
          query: save.request.query,
          header: save.request.headers,
        },
        body: { ...save.request.body, title: "unexpected fixture mutation" },
        headers: { "X-Spike-Case": save.id },
        parseAs: "text",
      },
    );
    assert.equal(changed.response.status, 500);
    assert.match(changed.error, /wire body drift/);
    child.stdin.end("stop\n");
    const [exit] = await once(child, "exit");
    assert.equal(exit, 0);
    console.log(
      `HTTP strict adapter: ${exchanges.length} complete exchanges, all ${Object.keys(routes).length} operations; fixture replay only`,
    );
  },
);
