// P0-T011: deterministic generation from the unchanged formal contracts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
import openapiTS, { astToString } from "openapi-typescript";
import prettier from "prettier";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const outputs = [
  "backend/internal/coreapi/api.gen.go",
  "packages/core-client/src/schema.gen.ts",
  "tools/codegen/manifest.json",
  "backend/internal/codegenspike/replay.gen.go",
  "pkg/kdoc/schema.gen.go",
  "backend/internal/publicationcontract/schema.gen.go",
  "pkg/transfer/pkgschema/schema.gen.go",
  "backend/internal/coreapi/contract_version.gen.go",
];
export const publicationSchemaFiles = [
  "packages/publication-schema/schema.json",
  "packages/publication-schema/schema-v2.json",
  "packages/publication-schema/schema-v3.json",
  "packages/publication-schema/faq-payload.schema.json",
  "packages/publication-schema/faq-payload-v3.schema.json",
];
export const packageSchemaFiles = [
  "packages/package-schema/manifest.schema.json",
  "packages/package-schema/space.schema.json",
  "packages/package-schema/document.schema.json",
  "packages/package-schema/variant.schema.json",
  "packages/package-schema/resources.schema.json",
];
export const embeddedSchemaFiles = [
  ...publicationSchemaFiles,
  ...packageSchemaFiles,
];
export const inputs = [
  ...embeddedSchemaFiles,
  "api/openapi.yaml",
  "packages/kdoc-schema/schema.json",
  "tools/codegen/go-server.yaml",
  "tools/codegen/go.mod",
  "tools/codegen/go.sum",
  "package.json",
  "packages/core-client/package.json",
  "pnpm-lock.yaml",
  "scripts/api-codegen.mjs",
];

/** oapi-codegen names a non-JSON response envelope after its media type with
 * `SchemaNameToTypeName`, i.e. `ToCamelCase` over the type name. That normalizer
 * drops characters outside its separator set (a `/` is dropped, not a boundary)
 * and only uppercases letters at the start or after a separator. Mirror it so a
 * binary export response names the envelope the generator actually declared.
 * @param {string} mediaType @returns {string} */
export function mediaTypeTypeName(mediaType) {
  const separators = "-#@!$&=.+:;_~ (){}[]";
  let result = "";
  let capNext = true;
  for (const character of mediaType) {
    if (/[A-Z0-9]/.test(character)) result += character;
    if (/[a-z]/.test(character))
      result += capNext ? character.toUpperCase() : character;
    capNext = separators.includes(character);
  }
  return result;
}

/** Relocate KDoc $defs without dropping any assertion. Never a replacement contract.
/** Relocate KDoc $defs without dropping any assertion. Never a replacement contract.
 * @param {any} raw @param {any} kdoc @returns {any} */
export function generatorView(raw, kdoc) {
  const view = structuredClone(raw);
  const schemas = view.components.schemas;
  assert.deepEqual(schemas.KDoc.$ref, "../packages/kdoc-schema/schema.json");
  /** @param {string} name @param {any} source */
  const inlineKDoc = (name, source) => {
    const { $defs, ...document } = structuredClone(source);
    assert(
      $defs && Object.keys($defs).length,
      "Missing formal KDoc definitions",
    );
    /** @param {any} value */
    function relocate(value) {
      if (!value || typeof value !== "object") return;
      if (typeof value.$ref === "string") {
        assert(value.$ref.startsWith("#/$defs/"), "Unexpected KDoc reference");
        value.$ref = value.$ref.replace(
          "#/$defs/",
          `#/components/schemas/${name}_`,
        );
      }
      Object.values(value).forEach(relocate);
    }
    relocate(document);
    relocate($defs);
    const { $ref: _reference, ...annotations } = schemas[name];
    schemas[name] = { ...annotations, ...document };
    // Relocated refs now belong to the OpenAPI resource. Keeping KDoc's old $id
    // would resolve them against the standalone resource under JSON Schema rules.
    // Only this derived view loses that base URI; the source/hash remain intact.
    delete schemas[name].$id;
    for (const [key, value] of Object.entries($defs)) {
      assert(!schemas[`${name}_${key}`], "KDoc definition collision");
      schemas[`${name}_${key}`] = value;
    }
  };
  inlineKDoc("KDoc", kdoc);
  // No remote or unaccounted external references may reach either generator.
  /** @param {any} value */
  function localOnly(value) {
    if (!value || typeof value !== "object") return;
    if (value.$ref) assert(value.$ref.startsWith("#/"), value.$ref);
    Object.values(value).forEach(localOnly);
  }
  localOnly(view);
  return view;
}

/** @param {"write" | "check"} action @param {string} [repository] */
export async function generate(action, repository = root) {
  assert(["write", "check"].includes(action), "Use write or check");
  const development = JSON.parse(
    readFileSync(join(repository, "package.json"), "utf8"),
  ).devDependencies;
  assert.equal(development["openapi-typescript"], "7.13.0");
  assert.equal(
    JSON.parse(
      readFileSync(
        join(root, "node_modules/openapi-typescript/package.json"),
        "utf8",
      ),
    ).version,
    "7.13.0",
  );
  assert.equal(
    JSON.parse(
      readFileSync(
        join(repository, "packages/core-client/package.json"),
        "utf8",
      ),
    ).dependencies["openapi-fetch"],
    "0.17.0",
  );
  assert.match(
    readFileSync(join(repository, "tools/codegen/go.mod"), "utf8"),
    /github\.com\/oapi-codegen\/oapi-codegen\/v2 v2\.8\.0(?:\s|$)/,
  );
  const raw = /** @type {any} */ (
    await SwaggerParser.parse(join(repository, "api/openapi.yaml"))
  );
  const kdoc = JSON.parse(
    readFileSync(join(repository, "packages/kdoc-schema/schema.json"), "utf8"),
  );
  const view = generatorView(raw, kdoc);
  const temporary = mkdtempSync(join(tmpdir(), "docfabric-codegen-"));
  try {
    const source = join(temporary, "openapi.json");
    const goOutput = join(temporary, "api.gen.go");
    writeFileSync(source, JSON.stringify(view));
    execFileSync(
      "go",
      [
        "tool",
        "oapi-codegen",
        "-config",
        "go-server.yaml",
        "-o",
        goOutput,
        source,
      ],
      {
        cwd: join(repository, "tools/codegen"),
        env: {
          ...process.env,
          GOWORK: "off",
          GOTOOLCHAIN: "local",
          GOFLAGS: "-mod=readonly",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const ts = await prettier.format(astToString(await openapiTS(view)), {
      parser: "typescript",
    });
    // Test-only strict adapters: use the real generated request models and response
    // visitors for every operation/status, without implementing business behavior.
    let replay = `// Code generated by scripts/api-codegen.mjs. DO NOT EDIT.\npackage codegenspike\nimport ("context"; "fmt"; "github.com/jacktea/DocFabric/backend/internal/coreapi")\nvar _ coreapi.StrictServerInterface = (*Server)(nil)\n`;
    for (const item of Object.values(view.paths))
      for (const [method, op] of Object.entries(/** @type {any} */ (item))) {
        if (!op.operationId) continue;
        const name = op.operationId[0].toUpperCase() + op.operationId.slice(1);
        replay += `func (s *Server) ${name}(ctx context.Context, request coreapi.${name}RequestObject) (coreapi.${name}ResponseObject, error) {\ne, err := prepare(ctx, "${op.operationId}", request); if err != nil {return nil, err}; switch e.Response.Status {\n`;
        for (const [status, value] of Object.entries(op.responses)) {
          const response = /** @type {any} */ (value);
          const definition = response.$ref
            ? view.components.responses[response.$ref.split("/").at(-1)]
            : response;
          const media = Object.keys(definition.content ?? {});
          if (media.length === 0) {
            // Body-less responses (204) generate a bare envelope with headers only.
            replay += `case ${status}: var response coreapi.${name}${status}Response; return response, populate(&response, e)\n`;
            continue;
          }
          /** @param {string} contentType @returns {string} */
          const envelope = (contentType) =>
            contentType === "application/json"
              ? `${name}${status}JSONResponse`
              : contentType === "application/problem+json"
                ? `${name}${status}ApplicationProblemPlusJSONResponse`
                : contentType === "text/event-stream"
                  ? `${name}${status}TexteventStreamResponse`
                  : contentType === "text/plain"
                    ? `${name}${status}TextResponse`
                    : `${name}${status}${mediaTypeTypeName(contentType)}Response`;
          if (media.length === 1) {
            replay += `case ${status}: var response coreapi.${envelope(media[0])}; return response, populate(&response, e)\n`;
            continue;
          }
          // One status may offer alternative representations (a stream that is
          // Markdown or ZIP depending on embedded Assets, or PDF/ZIP/ZIP for the
          // whole-Space job). The recorded content type selects the envelope.
          assert.ok(
            status === "200" || status === "206",
            `multi-media non-success response: ${status}`,
          );
          replay += `case ${status}: switch responseContentType(e) {\n`;
          for (const contentType of media)
            replay += `case "${contentType}": var response coreapi.${envelope(contentType)}; return response, populate(&response, e)\n`;
          replay += `}; return nil, fmt.Errorf("unhandled fixture content type %q for ${op.operationId}", responseContentType(e))\n`;
        }
        replay += `}; return nil, fmt.Errorf("unhandled fixture status %d for ${method}", e.Response.Status)\n}\n`;
      }
    const replayFile = join(temporary, "replay.gen.go");
    writeFileSync(replayFile, replay);
    execFileSync("gofmt", ["-w", replayFile]);
    const schemaFile = join(temporary, "kdoc.schema.gen.go");
    const publicationSchemaFile = join(temporary, "publication.schema.gen.go");
    const packageSchemaFile = join(temporary, "package.schema.gen.go");
    const publicationContracts = publicationSchemaFiles.map((path) =>
      JSON.parse(readFileSync(join(repository, path), "utf8")),
    );
    const packageContracts = packageSchemaFiles.map((path) =>
      JSON.parse(readFileSync(join(repository, path), "utf8")),
    );
    /** @param {any} value */
    const goJSON = (value) =>
      JSON.stringify(JSON.stringify(value)).replace(
        /[\u007f-\uffff]/g,
        (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      );
    /** @param {string} pkgName @param {any[]} contracts */
    const serverSchemaSource = (pkgName, contracts) =>
      `// Code generated by scripts/api-codegen.mjs. DO NOT EDIT.
package ${pkgName}

import (
	"encoding/json"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

var formalSchemas = func() map[string]any {
	var schemas map[string]any
	if err := json.Unmarshal([]byte(${goJSON(Object.fromEntries(contracts.map((schema) => [schema.$id, schema])))}), &schemas); err != nil {
		panic(err)
	}
	schemas[kdoc.FormalSchemaID] = kdoc.FormalSchemaResource()
	return schemas
}()

// FormalSchema binds a validator to a known local contract resource.
func FormalSchema(id string) *kdoc.Validator {
	return kdoc.NewWithReferences(formalSchemas[id], formalSchemas)
}

// FormalSubschema binds a validator to one $defs entry of a known contract resource.
func FormalSubschema(id, defName string) *kdoc.Validator {
	root, _ := formalSchemas[id].(map[string]any)
	sub := map[string]any{"$ref": "#/$defs/" + defName}
	if defs, ok := root["$defs"]; ok {
		sub["$defs"] = defs
	}
	return kdoc.NewWithReferences(sub, formalSchemas)
}
`;
    writeFileSync(
      schemaFile,
      `// Code generated by scripts/api-codegen.mjs. DO NOT EDIT.
package kdoc

import "encoding/json"

// FormalSchemaID is the canonical JSON Schema resource ID for KDoc V1.
const FormalSchemaID = ${JSON.stringify(kdoc.$id)}

// NewFormal binds the write/legacy validator to the exact KDoc V1 schema.
func NewFormal() *Validator { return FormalSchema(FormalSchemaID) }

var formalSchemas = func() map[string]any {
	var schemas map[string]any
	if err := json.Unmarshal([]byte(${goJSON({ [kdoc.$id]: kdoc })}), &schemas); err != nil {
		panic(err)
	}
	return schemas
}()

// FormalSchemaResource returns the parsed KDoc V1 schema object for downstream
// schema registries resolving $ref against FormalSchemaID.
func FormalSchemaResource() any { return formalSchemas[FormalSchemaID] }

// FormalSchema binds a validator to a known local contract resource.
func FormalSchema(id string) *Validator { return NewWithReferences(formalSchemas[id], formalSchemas) }

// FormalSubschema binds a validator to one $defs entry of a known contract resource.
func FormalSubschema(id, defName string) *Validator {
	root, _ := formalSchemas[id].(map[string]any)
	sub := map[string]any{"$ref": "#/$defs/" + defName}
	if defs, ok := root["$defs"]; ok {
		sub["$defs"] = defs
	}
	return NewWithReferences(sub, formalSchemas)
}
`,
    );
    writeFileSync(
      publicationSchemaFile,
      serverSchemaSource("publicationcontract", publicationContracts),
    );
    writeFileSync(
      packageSchemaFile,
      serverSchemaSource("pkgschema", packageContracts),
    );
    execFileSync("gofmt", [
      "-w",
      schemaFile,
      publicationSchemaFile,
      packageSchemaFile,
    ]);
    const provenance = Object.fromEntries(
      inputs.map((file) => [
        file,
        createHash("sha256")
          .update(readFileSync(join(repository, file)))
          .digest("hex"),
      ]),
    );
    const manifest = {
      inputVersion: raw.info.version,
      openapi: raw.openapi,
      generators: {
        go: "github.com/oapi-codegen/oapi-codegen/v2@v2.8.0",
        typescript: "openapi-typescript@7.13.0",
        client: "openapi-fetch@0.17.0",
      },
      transformation:
        "KDoc $defs relocation to KDoc_* components; clear standalone $id in derived view; assertions retained; no contract edits",
      inputs: provenance,
    };
    const generated = [
      readFileSync(goOutput, "utf8"),
      ts,
      JSON.stringify(manifest, null, 2) + "\n",
      readFileSync(replayFile, "utf8"),
      readFileSync(schemaFile, "utf8"),
      readFileSync(publicationSchemaFile, "utf8"),
      readFileSync(packageSchemaFile, "utf8"),
      `// Code generated by scripts/api-codegen.mjs. DO NOT EDIT.
package coreapi

// ContractVersion is the OpenAPI info.version this package was generated from.
// Runtime surfaces that must advertise the API version (for example the MCP
// serverInfo.version) read this constant instead of hardcoding a number.
const ContractVersion = ${JSON.stringify(String(raw.info.version))}
`,
    ];
    for (const [index, file] of outputs.entries()) {
      const target = join(repository, file);
      if (action === "check")
        assert.equal(
          readFileSync(target, "utf8"),
          generated[index],
          `Codegen drift: ${file}`,
        );
      else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, generated[index]);
      }
    }
    console.log(
      `Codegen ${action}: ${raw.info.version}, ${Object.keys(view.paths).length ? Object.values(view.paths).reduce((n, item) => n + Object.values(item).filter((op) => op && op.operationId).length, 0) : 0} operations, Go interface / TS paths / manifest reproducible`,
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await generate(/** @type {"write" | "check"} */ (process.argv[2]));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
