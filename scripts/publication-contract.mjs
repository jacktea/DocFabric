// P0-T007: offline snapshot integrity, not a resolver or business authorization.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { schemaPath as kdocPath } from "./kdoc-contract.mjs";
import { inspectDocumentLinks } from "../packages/kdoc-tiptap/src/document-links.mjs";
import { createKDocValidator, sortIssues } from "./kdoc-validator.mjs";

export const schemaPath = new URL(
  "../packages/publication-schema/schema.json",
  import.meta.url,
);
export const schemaPathV2 = new URL(
  "../packages/publication-schema/schema-v2.json",
  import.meta.url,
);
export const schemaPathV3 = new URL(
  "../packages/publication-schema/schema-v3.json",
  import.meta.url,
);
/** @param {object} [schema] */
export function compilePublication(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  ajv.addSchema(JSON.parse(readFileSync(kdocPath, "utf8")));
  return ajv.compile(schema);
}

/** JSON Pointer token escaping follows the existing KDoc diagnostic convention.
 * @param {string} token */
const escapeToken = (token) => token.replace(/~/g, "~0").replace(/\//g, "~1");
/** Tuple keys preserve opaque identity boundaries. @param {...any} parts */
const key = (...parts) => JSON.stringify(parts);
/** @param {any} body @returns {any[]} */
const nodes = (body) => [body, ...(body.content ?? []).flatMap(nodes)];

export function createPublicationValidator() {
  const structuralV1 = compilePublication();
  const structuralV2 = compilePublication(
    JSON.parse(readFileSync(schemaPathV2, "utf8")),
  );
  const structuralV3 = compilePublication(
    JSON.parse(readFileSync(schemaPathV3, "utf8")),
  );
  const kdoc = createKDocValidator();
  /** @param {unknown} input */
  function validate(input) {
    /** @type {{path:string, code:string, message:string}[]} */
    const issues = [];
    /** @param {string} path @param {string} message @param {string} [code] */
    const issue = (path, message, code = "snapshot") =>
      issues.push({ path, code, message });
    const rawVersion =
      input !== null && typeof input === "object" && !Array.isArray(input)
        ? /** @type {any} */ (input).version
        : undefined;
    const version = rawVersion === 3 ? 3 : rawVersion === 2 ? 2 : 1;
    const structural =
      version === 3
        ? structuralV3
        : version === 2
          ? structuralV2
          : structuralV1;
    const ok = structural(input);
    if (!ok) {
      for (const error of structural.errors ?? []) {
        const suffix =
          error.keyword === "additionalProperties"
            ? "/" + escapeToken(String(error.params.additionalProperty))
            : "";
        issue(
          error.instancePath + suffix,
          error.message ?? error.keyword,
          "schema",
        );
      }
      return { verdict: "invalid", issues: sortIssues(issues) };
    }
    // Ajv has established the closed JSON structure before cross-field access.
    const manifest = /** @type {any} */ (input);
    /** @param {any[]} entries @param {(entry:any)=>string} identity @param {string} path */
    const index = (entries, identity, path) => {
      const found = new Map();
      entries.forEach((entry, i) => {
        const id = identity(entry);
        if (found.has(id)) issue(path + "/" + i, "duplicate snapshot identity");
        else found.set(id, entry);
      });
      return found;
    };
    const docs = index(
      manifest.documents,
      (e) => key(e.documentId, e.locale.target),
      "/documents",
    );
    const faqs = index(
      manifest.faqs,
      (e) => key(e.faqId, e.locale.target),
      "/faqs",
    );
    const apis = index(
      manifest.apis,
      (e) => key(e.apiDefinitionId, e.locale.target),
      "/apis",
    );
    const snippets = index(
      manifest.snippets,
      (e) => key(e.snippetId, e.revision, e.locale),
      "/snippets",
    );
    const assets = index(
      manifest.assets,
      (e) => key(e.assetId, e.version),
      "/assets",
    );
    const drawings = index(
      manifest.drawings ?? [],
      (e) => key(e.drawingId, e.version),
      "/drawings",
    );
    const files = index(
      manifest.files ?? [],
      (e) => key(e.documentId, e.locale.target),
      "/files",
    );
    const boards = index(
      manifest.boards ?? [],
      (e) => key(e.documentId, e.locale.target),
      "/boards",
    );
    const targets = new Set(manifest.locales.targets);
    if (!targets.has(manifest.locales.default))
      issue("/locales/default", "default locale must be a target");
    const routes = new Set();
    const spaces = new Map();
    const resourcePaths = new Map();
    const checkResource = (
      /** @type {any} */ resource,
      /** @type {string} */ pointer,
    ) => {
      if (!resource) return;
      const prior = resourcePaths.get(resource.path);
      if (
        prior &&
        key(prior.sha256, prior.mediaType) !==
          key(resource.sha256, resource.mediaType)
      )
        issue(pointer, "resource path has conflicting immutable metadata");
      resourcePaths.set(resource.path, resource);
    };
    for (const collection of ["assets", "drawings", "faqs", "apis", "files"]) {
      (manifest[collection] ?? []).forEach(
        (/** @type {any} */ e, /** @type {number} */ i) => {
          checkResource(e.resource ?? e.payload, "/" + collection + "/" + i);
        },
      );
    }
    (manifest.boards ?? []).forEach(
      (/** @type {any} */ e, /** @type {number} */ i) => {
        checkResource(e.svg, "/boards/" + i + "/svg");
        if (e.png) checkResource(e.png, "/boards/" + i + "/png");
      },
    );
    for (const collection of ["documents", "faqs", "apis", "files", "boards"]) {
      (manifest[collection] ?? []).forEach(
        (/** @type {any} */ e, /** @type {number} */ i) => {
          const path = "/" + collection + "/" + i;
          const l = e.locale;
          if (!targets.has(l.target))
            issue(path + "/locale/target", "locale is not a configured target");
          if (l.fallback) {
            if (
              manifest.locales.missingTranslation !== "fallback-to-default" ||
              l.actual !== manifest.locales.default ||
              l.target === l.actual
            )
              issue(
                path + "/locale",
                "fallback must explicitly use a different default locale under fallback policy",
              );
          } else if (l.target !== l.actual)
            issue(
              path + "/locale",
              "translated output must use the target locale",
            );
          if (
            collection !== "documents" &&
            collection !== "files" &&
            collection !== "boards" &&
            e.projectId !== manifest.site.projectId
          )
            issue(
              path + "/projectId",
              "source must belong to the manifest project",
            );
          if (
            collection === "documents" ||
            collection === "files" ||
            collection === "boards"
          ) {
            if (
              spaces.has(e.documentId) &&
              spaces.get(e.documentId) !== e.spaceId
            )
              issue(
                path + "/spaceId",
                "one document identity must belong to one Space",
              );
            spaces.set(e.documentId, e.spaceId);
            if (manifest.resolution.archivedSpaces.includes(e.spaceId))
              issue(
                path + "/spaceId",
                "excluded archived Space cannot also contribute a document",
              );
          }
          if (routes.has(e.route))
            issue(path + "/route", "duplicate reader route");
          routes.add(e.route);
        },
      );
    }
    const hidden = index(
      manifest.resolution.hidden,
      (e) => key(e.kind, e.documentId ?? e.faqId, e.targetLocale),
      "/resolution/hidden",
    );
    for (const [i, e] of manifest.resolution.hidden.entries()) {
      const path = "/resolution/hidden/" + i;
      if (!targets.has(e.targetLocale))
        issue(path + "/targetLocale", "locale is not a configured target");
      const table = e.kind === "document" ? docs : faqs;
      if (table.has(key(e.documentId ?? e.faqId, e.targetLocale)))
        issue(path, "hidden output cannot also be included");
      if (e.kind === "faq" && e.projectId !== manifest.site.projectId)
        issue(
          path + "/projectId",
          "source must belong to the manifest project",
        );
      if (e.kind === "document") {
        if (spaces.has(e.documentId) && spaces.get(e.documentId) !== e.spaceId)
          issue(
            path + "/spaceId",
            "one document identity must belong to one Space",
          );
        spaces.set(e.documentId, e.spaceId);
        if (manifest.resolution.archivedSpaces.includes(e.spaceId))
          issue(
            path + "/spaceId",
            "archived Space must use the archived exclusion warning",
          );
      }
    }
    // A selected Document/FAQ identity has one resolved or hidden result per
    // target. API translation lifecycle is deliberately outside this protocol.
    for (const [
      collection,
      table,
      idField,
      kind,
    ] of /** @type {[string, Map<string,any>, string, string][]} */ ([
      ["documents", docs, "documentId", "document"],
      ["faqs", faqs, "faqId", "faq"],
    ])) {
      const ids = new Set([
        ...manifest[collection].map((/** @type {any} */ e) => e[idField]),
        ...manifest.resolution.hidden
          .filter((/** @type {any} */ e) => e.kind === kind)
          .map((/** @type {any} */ e) => e[idField]),
      ]);
      for (const id of ids)
        for (const target of targets) {
          if (!table.has(key(id, target)) && !hidden.has(key(kind, id, target)))
            issue(
              "/resolution/hidden",
              "selected identity is missing a locale result: " +
                key(kind, id, target),
            );
          if (
            manifest.locales.missingTranslation === "fallback-to-default" &&
            hidden.has(key(kind, id, target)) &&
            table.has(key(id, manifest.locales.default))
          )
            issue(
              "/resolution/hidden",
              "fallback-to-default identity with default locale snapshot cannot be hidden: " +
                key(kind, id, target),
            );
        }
    }
    const navLocales = new Set();
    manifest.navigation.forEach(
      (/** @type {any} */ nav, /** @type {number} */ i) => {
        const base = "/navigation/" + i;
        if (!targets.has(nav.targetLocale) || navLocales.has(nav.targetLocale))
          issue(
            base + "/targetLocale",
            "navigation must occur once per configured target locale",
          );
        navLocales.add(nav.targetLocale);
        const ids = new Set();
        const visit = (
          /** @type {any[]} */ entries,
          /** @type {string} */ path,
        ) =>
          entries.forEach((n, j) => {
            const p = path + "/" + j;
            if (ids.has(n.id))
              issue(p + "/id", "duplicate navigation node identity");
            ids.add(n.id);
            if (Array.isArray(n.children)) visit(n.children, p + "/children");
            if (n.kind === "group") return;
            else {
              const t = n.target;
              const table =
                t.kind === "document"
                  ? docs
                  : t.kind === "file"
                    ? files
                    : t.kind === "board"
                      ? boards
                      : t.kind === "faq"
                        ? faqs
                        : apis;
              if (
                !table.has(
                  key(
                    t.documentId ?? t.faqId ?? t.apiDefinitionId,
                    nav.targetLocale,
                  ),
                )
              )
                issue(
                  p + "/target",
                  "navigation target is absent from this locale snapshot",
                );
            }
          });
        visit(nav.items, base + "/items");
      },
    );
    if (navLocales.size !== targets.size)
      issue("/navigation", "every target locale requires a navigation tree");
    /** @type {Map<string,string[]>} */
    const graph = new Map();
    // P3-T032/T033: in V2 every documentRef owns exactly one frozen excerpt,
    // and every excerpt names one documentRef. The same source block can be
    // published under several target locales, so the identity key is
    // (sourceBlockId, source locale); an excerpt without sourceLocale is the
    // single-locale historical shape.
    /** @type {Map<string,{attrs:any,path:string,locale:string}>} */
    const documentRefs = new Map();
    const documentRefKey = (
      /** @type {string} */ id,
      /** @type {string} */ locale,
    ) => id + "\u0000" + locale;
    for (const collection of ["documents", "snippets"]) {
      manifest[collection].forEach(
        (/** @type {any} */ entry, /** @type {number} */ i) => {
          const base = "/" + collection + "/" + i;
          const sourceLocale = entry.locale?.target ?? entry.locale;
          const result = kdoc.validateIntegrity(entry.body);
          issues.push(
            ...result.issues.map((e) => ({
              ...e,
              path: base + "/body" + e.path,
            })),
          );
          if (result.verdict !== "valid") return;
          const bodyNodes = nodes(entry.body);
          const nodePaths = new Map();
          {
            const walkPaths = (
              /** @type {any} */ node,
              /** @type {string} */ path,
            ) => {
              if (typeof node.id === "string") nodePaths.set(node.id, path);
              (node.content ?? []).forEach(
                (/** @type {any} */ child, /** @type {number} */ index) =>
                  walkPaths(child, path + "/content/" + index),
              );
            };
            walkPaths(entry.body, "");
          }
          const byId = new Map(
            bodyNodes.filter((n) => n.id).map((n) => [n.id, n]),
          );
          const { occurrences } = inspectDocumentLinks(entry.body);
          const boundOccurrences = new Set();
          /** @type {Map<string,any>} */
          const bound = new Map();
          /** @param {any} binding @param {any} attrs @param {string} pointer @param {boolean} [allowNonKdoc] */
          const checkDocumentTarget = (
            binding,
            attrs,
            pointer,
            allowNonKdoc = false,
          ) => {
            const target = docs.get(
              key(binding.documentId, binding.targetLocale),
            );
            const nonKdocTarget = allowNonKdoc
              ? (files.get(key(binding.documentId, binding.targetLocale)) ??
                boards.get(key(binding.documentId, binding.targetLocale)))
              : undefined;
            if (
              (!target && !nonKdocTarget) ||
              binding.targetLocale !== (entry.locale?.target ?? entry.locale) ||
              attrs.documentId !== binding.documentId ||
              (target &&
                attrs.blockId &&
                !nodes(target.body).some((n) => n.id === attrs.blockId))
            )
              issue(
                pointer,
                "document binding or target block is absent from snapshot",
              );
          };
          /** @type {string[]} */
          const edges = [];
          for (const category of [
            "assets",
            "drawings",
            "snippets",
            "documents",
            "apis",
          ]) {
            (entry.bindings[category] ?? []).forEach(
              (/** @type {any} */ b, /** @type {number} */ j) => {
                const p = base + "/bindings/" + category + "/" + j;
                if (category === "documents" && b.occurrenceId !== undefined) {
                  const occurrence = occurrences.get(b.occurrenceId);
                  if (boundOccurrences.has(b.occurrenceId)) {
                    issue(
                      p + "/occurrenceId",
                      "document link has multiple bindings",
                    );
                    return;
                  }
                  boundOccurrences.add(b.occurrenceId);
                  if (!occurrence || occurrence.sourceBlockId !== b.blockId) {
                    issue(
                      p + "/occurrenceId",
                      "binding must target a matching document link",
                    );
                    return;
                  }
                  checkDocumentTarget(b, occurrence, p, version >= 3);
                  return;
                }
                if (bound.has(b.blockId))
                  issue(
                    p + "/blockId",
                    "block has multiple reference bindings",
                  );
                bound.set(b.blockId, b);
                const n = byId.get(b.blockId);
                const allowed =
                  category === "assets"
                    ? ["image", "attachment"]
                    : category === "drawings"
                      ? ["drawingBlock"]
                      : category === "snippets"
                        ? ["snippetRef"]
                        : category === "documents"
                          ? ["documentRef"]
                          : ["apiRef"];
                if (!n || !allowed.includes(n.type)) {
                  issue(
                    p + "/blockId",
                    "binding must target a matching reference block",
                  );
                  return;
                }
                const attrs = n.attrs;
                if (category === "assets") {
                  const a = assets.get(key(b.assetId, b.version));
                  if (!a || attrs.assetId !== b.assetId)
                    issue(
                      p,
                      "asset binding does not resolve the exact snapshot version",
                    );
                  else if (b.altText !== (attrs.altText ?? a.defaultAltText))
                    issue(
                      p + "/altText",
                      "effective AltText must preserve override or snapshot default",
                    );
                } else if (category === "drawings") {
                  const d = drawings.get(key(b.drawingId, b.version));
                  if (
                    !d ||
                    attrs.drawingId !== b.drawingId ||
                    attrs.version !== b.version
                  )
                    issue(
                      p,
                      "drawing binding does not resolve the exact snapshot version",
                    );
                } else if (category === "snippets") {
                  const sk = key(b.snippetId, b.revision, b.locale);
                  const actualLocale = entry.locale?.actual ?? entry.locale;
                  if (
                    !snippets.has(sk) ||
                    b.locale !== actualLocale ||
                    attrs.snippetId !== b.snippetId ||
                    attrs.revision !== b.revision
                  )
                    issue(
                      p,
                      "snippet binding does not resolve the exact KDoc revision",
                    );
                  edges.push(sk);
                } else if (category === "documents") {
                  checkDocumentTarget(b, attrs, p);
                } else {
                  const a = apis.get(key(b.apiDefinitionId, b.targetLocale));
                  if (
                    !a ||
                    attrs.apiDefinitionId !== b.apiDefinitionId ||
                    a.definitionRevision !== b.definitionRevision
                  )
                    issue(
                      p,
                      "API binding does not resolve an exact Definition Revision",
                    );
                }
              },
            );
          }
          for (const n of bodyNodes) {
            if (
              version >= 2 &&
              n.type === "documentRef" &&
              typeof n.id === "string"
            ) {
              if (documentRefs.has(documentRefKey(n.id, sourceLocale)))
                issue(
                  base + "/body",
                  "documentRef source block id must be unique per source locale: " +
                    n.id,
                );
              else
                documentRefs.set(documentRefKey(n.id, sourceLocale), {
                  attrs: n.attrs,
                  path: base + "/body" + nodePaths.get(n.id),
                  locale: sourceLocale,
                });
            }
            if (
              [
                "image",
                "attachment",
                "snippetRef",
                "documentRef",
                "apiRef",
              ].includes(n.type) &&
              !bound.has(n.id) &&
              !(version >= 2 && n.type === "documentRef")
            )
              issue(
                base + "/bindings",
                "reference block has no fixed binding: " + n.id,
              );
          }
          if (version === 1)
            for (const id of occurrences.keys())
              if (!boundOccurrences.has(id))
                issue(
                  base + "/bindings",
                  "document link has no fixed binding: " + id,
                );
          if (collection === "snippets")
            graph.set(
              key(entry.snippetId, entry.revision, entry.locale),
              edges,
            );
        },
      );
    }
    if (version >= 2) {
      index(
        manifest.excerpts,
        (/** @type {any} */ e) =>
          e.sourceBlockId + "\u0000" + (e.sourceLocale ?? ""),
        "/excerpts",
      );
      const covered = new Set();
      manifest.excerpts.forEach(
        (/** @type {any} */ e, /** @type {number} */ i) => {
          const p = "/excerpts/" + i;
          /** @type {string|undefined} */
          let refKey;
          if (e.sourceLocale !== undefined) {
            refKey = documentRefKey(e.sourceBlockId, e.sourceLocale);
          } else {
            const matches = [...documentRefs.keys()].filter((candidate) =>
              candidate.startsWith(e.sourceBlockId + "\u0000"),
            );
            if (matches.length === 0) {
              issue(
                p + "/sourceBlockId",
                "excerpt must name a documentRef block in the manifest",
              );
              return;
            }
            if (matches.length > 1) {
              issue(
                p + "/sourceLocale",
                "excerpt must name its source locale when the same block is frozen for several locales",
              );
              return;
            }
            refKey = matches[0];
          }
          const ref =
            refKey === undefined ? undefined : documentRefs.get(refKey);
          if (!ref || refKey === undefined) {
            issue(
              p + "/sourceBlockId",
              "excerpt must name a documentRef block in the manifest",
            );
            return;
          }
          covered.add(refKey);
          if (!e.available) return;
          if (targets.has(e.sourceLocale) && e.sourceLocale !== ref.locale)
            issue(
              p + "/sourceLocale",
              "excerpt source locale must match its documentRef entry",
            );
          const target = e.target;
          if (
            target.documentId !== ref.attrs.documentId ||
            target.blockId !== ref.attrs.blockId
          )
            issue(
              p + "/target",
              "excerpt target must match the documentRef identity and block",
            );
          if (!targets.has(target.locale.target))
            issue(
              p + "/target/locale/target",
              "excerpt locale is not a configured target",
            );
          if (target.locale.target !== ref.locale)
            issue(
              p + "/target/locale/target",
              "excerpt must freeze the source document's target locale",
            );
          if (target.locale.fallback) {
            if (
              manifest.locales.missingTranslation !== "fallback-to-default" ||
              target.locale.actual !== manifest.locales.default ||
              target.locale.target === target.locale.actual
            )
              issue(
                p + "/target/locale",
                "excerpt fallback must explicitly use a different default locale under fallback policy",
              );
          } else if (target.locale.target !== target.locale.actual)
            issue(
              p + "/target/locale",
              "excerpt translated content must use the target locale",
            );
          const body = {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: target.content,
          };
          const result = kdoc.validateIntegrity(body);
          issues.push(
            ...result.issues.map((e) => ({
              ...e,
              path: p + "/target/content" + e.path,
            })),
          );
        },
      );
      for (const [refKey, ref] of documentRefs)
        if (!covered.has(refKey))
          issue(
            ref.path + "/attrs",
            "documentRef must have exactly one excerpt: " +
              refKey.split("\u0000")[0] +
              "@" +
              ref.locale,
          );
    }
    if (version >= 3 && manifest.theme?.appearance) {
      for (const field of ["logo", "darkLogo", "favicon"]) {
        const ref = manifest.theme.appearance[field];
        if (!ref) continue;
        const asset = assets.get(key(ref.assetId, ref.version));
        if (!asset)
          issue(
            "/theme/appearance/" + field,
            "theme appearance asset does not resolve an exact snapshot version",
          );
        else if (asset.resource.path !== ref.resourcePath)
          issue(
            "/theme/appearance/" + field + "/resourcePath",
            "theme appearance asset resourcePath does not match snapshot asset",
          );
      }
    }
    const complete = new Set(),
      visiting = new Set();
    /** @param {string} id */
    const visit = (id) => {
      if (visiting.has(id)) {
        issue("/snippets", "cyclic snippet dependency");
        return;
      }
      if (complete.has(id)) return;
      visiting.add(id);
      for (const next of graph.get(id) ?? []) visit(next);
      visiting.delete(id);
      complete.add(id);
    };
    for (const id of graph.keys()) visit(id);
    return {
      verdict: issues.length ? "invalid" : "valid",
      issues: sortIssues(issues),
    };
  }
  return { validate };
}

export function checkExamples() {
  const validator = createPublicationValidator();
  for (const [name, expected] of [
    ["valid", "valid"],
    ["fallback", "valid"],
    ["invalid", "invalid"],
    ["invalid-reference", "invalid"],
  ]) {
    const value = JSON.parse(
      readFileSync(
        new URL(
          "../packages/publication-schema/examples/" + name + ".json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const before = structuredClone(value);
    const result = validator.validate(value);
    assert.equal(result.verdict, expected, JSON.stringify(result.issues));
    if (name === "invalid-reference")
      assert.deepEqual(result.issues, [
        {
          path: "/documents/0/bindings/assets/0",
          code: "snapshot",
          message: "asset binding does not resolve the exact snapshot version",
        },
      ]);
    assert.deepEqual(value, before);
    console.log("Publication " + name + ": " + result.verdict);
  }
}
export const documentLinkBindingFixture =
  "packages/publication-schema/examples/document-link-bindings.json";

export function checkDocumentLinkBindings() {
  /** @param {string} file */
  const read = (file) =>
    JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  const historical = read("packages/publication-schema/examples/valid.json");
  const matrix = read(documentLinkBindingFixture);
  const fixture = read(
    "packages/kdoc-schema/fixtures/cases/valid-document-links.json",
  );
  const validator = createPublicationValidator();
  assert.ok(matrix.cases.length >= 8);
  for (const { name, expect, bindings, targetAnchor } of matrix.cases) {
    for (const collection of ["documents", "snippets"]) {
      const candidate = structuredClone(historical);
      const entry = candidate[collection][0];
      const inline = structuredClone(fixture);
      if (targetAnchor) {
        const runs = inline.content[0].content[0].content;
        for (const run of runs) {
          const mark = run.marks.find(
            (/** @type {any} */ mark) => mark.attrs?.occurrenceId === "ref-a",
          );
          if (mark) mark.attrs.blockId = targetAnchor;
        }
      }
      entry.body.content.push(...inline.content);
      entry.bindings.documents.push(...bindings);
      const before = structuredClone(candidate);
      const result = validator.validate(candidate);
      assert.equal(
        result.verdict === "valid",
        expect,
        `${collection}: ${name}: ${JSON.stringify(result.issues)}`,
      );
      assert.deepEqual(candidate, before);
    }
  }
  console.log(
    `Publication document-link bindings: ${matrix.cases.length} shared cases × Document/Snippet`,
  );
}

export const excerptFixtureFiles = [
  "packages/publication-schema/fixtures/excerpts-v2/valid.json",
  "packages/publication-schema/fixtures/excerpts-v2/invalid-missing-excerpt.json",
  "packages/publication-schema/fixtures/excerpts-v2/invalid-orphan-excerpt.json",
  "packages/publication-schema/fixtures/excerpts-v2/invalid-unavailable-target.json",
];

export function checkExcerptFixtures() {
  /** @param {string} file */
  const read = (file) =>
    JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  const validator = createPublicationValidator();
  // Mixed V1/V2 read: the untouched V1 example and the V2 excerpt fixture must
  // both pass the same validator instance.
  const v1 = read("packages/publication-schema/examples/valid.json");
  assert.equal(validator.validate(v1).verdict, "valid");
  const valid = read(excerptFixtureFiles[0]);
  const result = validator.validate(valid);
  assert.equal(result.verdict, "valid", JSON.stringify(result.issues));
  assert.equal(valid.version, 2);
  assert.equal(valid.excerpts.length, 2);
  assert.equal(valid.excerpts[0].available, true);
  assert.equal(valid.excerpts[1].available, false);
  // A dangling documentLink has no binding and still passes as author text.
  const linked = valid.documents[0].bindings.documents;
  assert.equal(
    linked.some((/** @type {any} */ b) => b.occurrenceId === "link-dangling"),
    false,
  );
  assert.equal(
    linked.some((/** @type {any} */ b) => b.occurrenceId === "link-visible"),
    true,
  );
  const missing = read(excerptFixtureFiles[1]);
  const missingResult = validator.validate(missing);
  assert.equal(missingResult.verdict, "invalid");
  assert.deepEqual(missingResult.issues, [
    {
      path: "/documents/0/body/content/7/attrs",
      code: "snapshot",
      message: "documentRef must have exactly one excerpt: related-hidden@en",
    },
  ]);
  const orphan = read(excerptFixtureFiles[2]);
  const orphanResult = validator.validate(orphan);
  assert.equal(orphanResult.verdict, "invalid");
  assert.deepEqual(orphanResult.issues, [
    {
      path: "/excerpts/2/sourceBlockId",
      code: "snapshot",
      message: "excerpt must name a documentRef block in the manifest",
    },
  ]);
  const unavailableTarget = read(excerptFixtureFiles[3]);
  const targetResult = validator.validate(unavailableTarget);
  assert.equal(targetResult.verdict, "invalid");
  assert(
    targetResult.issues.some(
      (/** @type {any} */ i) =>
        i.path === "/excerpts/1/target" &&
        i.message === "boolean schema is false",
    ),
    JSON.stringify(targetResult.issues),
  );
  console.log(
    "Publication excerpts V2: available/unavailable, dangling link, missing/orphan excerpt, unavailable-target rejected; V1 mixed read",
  );
}

export const v3FixtureFiles = [
  "packages/publication-schema/fixtures/v3/valid.json",
  "packages/publication-schema/fixtures/v3/invalid-product-version.json",
  "packages/publication-schema/fixtures/v3/invalid-product-version-object.json",
  "packages/publication-schema/fixtures/v3/valid-appearance.json",
  "packages/publication-schema/fixtures/v3/invalid-appearance-javascript-url.json",
  "packages/publication-schema/fixtures/v3/invalid-appearance-header-links-limit.json",
  "packages/publication-schema/fixtures/v3/invalid-appearance-missing-dark-token.json",
  "packages/publication-schema/fixtures/v3/invalid-appearance-unknown-field.json",
  "packages/publication-schema/fixtures/v3/invalid-appearance-dangling-asset.json",
  "packages/publication-schema/fixtures/v3/valid-drawings.json",
  "packages/publication-schema/fixtures/v3/invalid-drawing-dangling-binding.json",
  "packages/publication-schema/fixtures/v3/invalid-drawing-media-type.json",
];

export function checkV3Fixtures() {
  /** @param {string} file */
  const read = (file) =>
    JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  const validator = createPublicationValidator();
  // Mixed V1/V2/V3 read under one validator instance.
  const v1 = read("packages/publication-schema/examples/valid.json");
  assert.equal(validator.validate(v1).verdict, "valid");
  const v2 = read(excerptFixtureFiles[0]);
  assert.equal(validator.validate(v2).verdict, "valid");
  const valid = read(v3FixtureFiles[0]);
  assert.equal(valid.version, 3);
  assert.equal("productVersion" in valid, false);
  const validBefore = structuredClone(valid);
  const validResult = validator.validate(valid);
  assert.equal(
    validResult.verdict,
    "valid",
    JSON.stringify(validResult.issues),
  );
  assert.deepEqual(valid, validBefore);

  for (const invalidPath of [v3FixtureFiles[1], v3FixtureFiles[2]]) {
    const invalid = read(invalidPath);
    const result = validator.validate(invalid);
    assert.equal(result.verdict, "invalid", invalidPath);
    assert.deepEqual(
      result.issues,
      [
        {
          path: "/productVersion",
          code: "schema",
          message: "must NOT have additional properties",
        },
      ],
      invalidPath + ": " + JSON.stringify(result.issues),
    );
  }

  // Excerpt closure still applies in V3.
  const missingExcerpt = structuredClone(valid);
  missingExcerpt.excerpts.pop();
  const missingResult = validator.validate(missingExcerpt);
  assert.equal(missingResult.verdict, "invalid");
  assert.equal(
    missingResult.issues[0]?.message,
    "documentRef must have exactly one excerpt: related-hidden@en",
  );

  const validAppearance = read(v3FixtureFiles[3]);
  const validAppearanceBefore = structuredClone(validAppearance);
  const validAppearanceResult = validator.validate(validAppearance);
  assert.equal(
    validAppearanceResult.verdict,
    "valid",
    JSON.stringify(validAppearanceResult.issues),
  );
  assert.deepEqual(validAppearance, validAppearanceBefore);

  const appearanceRejections = /** @type {const} */ ([
    [v3FixtureFiles[4], "/theme/appearance/headerLinks/0/url", "schema"],
    [v3FixtureFiles[5], "/theme/appearance/headerLinks", "schema"],
    [v3FixtureFiles[6], "/theme/darkTokens", "schema"],
    [v3FixtureFiles[7], "/theme/appearance/customCss", "schema"],
    [v3FixtureFiles[8], "/theme/appearance/logo", "snapshot"],
  ]);
  for (const [file, expectedPath, expectedCode] of appearanceRejections) {
    const invalid = read(file);
    const result = validator.validate(invalid);
    assert.equal(result.verdict, "invalid", file);
    assert(
      result.issues.some(
        (/** @type {any} */ issue) =>
          issue.path === expectedPath && issue.code === expectedCode,
      ),
      `${file}: ${JSON.stringify(result.issues)}`,
    );
  }

  const validDrawings = read(v3FixtureFiles[9]);
  const validDrawingsBefore = structuredClone(validDrawings);
  const validDrawingsResult = validator.validate(validDrawings);
  assert.equal(
    validDrawingsResult.verdict,
    "valid",
    JSON.stringify(validDrawingsResult.issues),
  );
  assert.deepEqual(validDrawings, validDrawingsBefore);

  const drawingRejections = /** @type {const} */ ([
    [v3FixtureFiles[10], "/documents/0/bindings/drawings/0", "snapshot"],
    [v3FixtureFiles[11], "/drawings/0/resource/mediaType", "schema"],
  ]);
  for (const [file, expectedPath, expectedCode] of drawingRejections) {
    const invalid = read(file);
    const result = validator.validate(invalid);
    assert.equal(result.verdict, "invalid", file);
    assert(
      result.issues.some(
        (/** @type {any} */ issue) =>
          issue.path === expectedPath && issue.code === expectedCode,
      ),
      `${file}: ${JSON.stringify(result.issues)}`,
    );
  }

  console.log(
    "Publication V3: productVersion retired (null/object rejected), V3 excerpts closure enforced, optional theme appearance/darkTokens and drawings[] positive/negative validated, V1/V2/V3 mixed read valid",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    checkExamples();
    checkDocumentLinkBindings();
    checkExcerptFixtures();
    checkV3Fixtures();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
