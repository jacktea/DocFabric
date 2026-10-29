// One-off P3-T010 fixture splice: append entries textually so every historical
// byte stays identical (JSON re-serialization would re-indent compact history).
import { readFileSync, writeFileSync } from "node:fs";
const theme = {
  brandPrimary: "#4338CA",
  pageBackground: "#FFFFFF",
  bodyText: "#1E293B",
  bodyLink: "#4338CA",
  sidebarBackground: "#F8FAFC",
  mutedText: "#64748B",
  borderDivider: "#E2E8F0",
  containerBackground: "#F1F5F9",
};
const manifest = {
  schema: "publication",
  version: 1,
  publicationId: "pub-1",
  site: {
    siteId: "site-1",
    projectId: "project-1",
    name: "Help Center",
    access: { mode: "public" },
  },
  theme: {
    name: "default",
    tokens: {
      primaryColor: "#4338CA",
      backgroundColor: "#FFFFFF",
      textColor: "#1E293B",
      fontFamily: "system-sans",
    },
  },
  locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
  productVersion: null,
  navigation: [{ targetLocale: "en", items: [] }],
  documents: [],
  snippets: [],
  faqs: [],
  apis: [],
  assets: [],
  resolution: { hidden: [], archivedSpaces: [] },
};
const cases = [
  {
    id: "getPublicSitePublication-request",
    operationId: "getPublicSitePublication",
    direction: "request",
    input: { path: { siteId: "site-1" } },
    expect: "valid",
  },
  {
    id: "getPublicSitePublication-response",
    operationId: "getPublicSitePublication",
    direction: "response",
    status: 200,
    input: {
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
      body: {
        siteId: "site-1",
        publicationId: "pub-1",
        buildId: "bld-1",
        manifest,
        effectiveTheme: theme,
      },
    },
    expect: "valid",
  },
  {
    id: "getPublicSitePublicationResource-request",
    operationId: "getPublicSitePublicationResource",
    direction: "request",
    input: {
      path: { siteId: "site-1" },
      query: { path: "assets/asset-1/v1.png" },
    },
    expect: "valid",
  },
  {
    id: "getPublicSitePublicationResource-response",
    operationId: "getPublicSitePublicationResource",
    direction: "response",
    status: 200,
    input: {
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
      body: {
        siteId: "site-1",
        publicationId: "pub-1",
        buildId: "bld-1",
        path: "assets/asset-1/v1.png",
        mediaType: "image/png",
        byteSize: 4,
        sha256:
          "dc1bfe65b13195e3fd4a630252800efe47c31067a1d638d746cde92e497da6b1",
        content: "YmF0cw==",
      },
    },
    expect: "valid",
  },
];
/** @param {string} slug @param {string} title @param {number} status @param {string} code */
const problem = (slug, title, status, code) => ({
  type: `urn:docfabric:problem:${slug}`,
  title,
  status,
  code,
  traceId: "trace-1",
});
const problemHeaders = {
  "content-type": "application/problem+json",
  "cache-control": "no-store",
};
const protocol = [
  {
    id: "getPublicSitePublication-404",
    operationId: "getPublicSitePublication",
    request: { path: { siteId: "site-1" } },
    response: {
      status: 404,
      input: {
        headers: problemHeaders,
        body: problem("not-found", "Resource unavailable", 404, "NOT_FOUND"),
      },
    },
    expect: "valid",
  },
  {
    id: "getPublicSitePublication-503",
    operationId: "getPublicSitePublication",
    request: { path: { siteId: "site-1" } },
    response: {
      status: 503,
      input: {
        headers: problemHeaders,
        body: problem(
          "storage-unavailable",
          "Object storage unavailable",
          503,
          "STORAGE_UNAVAILABLE",
        ),
      },
    },
    expect: "valid",
  },
  {
    // Binding rejects a MISSING required query before any business code, so
    // the contract-reachable 400 carries a present but malformed path.
    id: "getPublicSitePublicationResource-400",
    operationId: "getPublicSitePublicationResource",
    request: { path: { siteId: "site-1" }, query: { path: "invalid path!" } },
    response: {
      status: 400,
      input: {
        headers: problemHeaders,
        body: problem(
          "malformed-request",
          "Malformed request",
          400,
          "MALFORMED_REQUEST",
        ),
      },
    },
    expect: "valid",
  },
  {
    id: "getPublicSitePublicationResource-404",
    operationId: "getPublicSitePublicationResource",
    request: {
      path: { siteId: "site-1" },
      query: { path: "assets/asset-1/v1.png" },
    },
    response: {
      status: 404,
      input: {
        headers: problemHeaders,
        body: problem("not-found", "Resource unavailable", 404, "NOT_FOUND"),
      },
    },
    expect: "valid",
  },
  {
    id: "getPublicSitePublicationResource-503",
    operationId: "getPublicSitePublicationResource",
    request: {
      path: { siteId: "site-1" },
      query: { path: "assets/asset-1/v1.png" },
    },
    response: {
      status: 503,
      input: {
        headers: problemHeaders,
        body: problem(
          "storage-unavailable",
          "Object storage unavailable",
          503,
          "STORAGE_UNAVAILABLE",
        ),
      },
    },
    expect: "valid",
  },
];
/** @param {string} file @param {unknown[]} entries @param {string} markerText */
const splice = (file, entries, markerText) => {
  const text = readFileSync(file, "utf8");
  const marker = text.indexOf(markerText);
  if (marker < 0 || !text.trimEnd().endsWith("}")) throw new Error(file);
  const head = text.slice(0, marker);
  const tail = text.slice(marker);
  const addition = entries
    .map((/** @type {any} */ entry) => JSON.stringify(entry, null, 2))
    .join(",\n")
    .replace(/^/, "    ")
    .replaceAll("\n", "\n    ");
  writeFileSync(file, `${head},\n${addition}\n${tail}`);
};
splice("api/fixtures/cases.json", cases, "\n  ]");
splice("api/fixtures/protocol.json", protocol, '],\n  "sequences"');
console.log(
  "spliced",
  cases.length,
  "case entries and",
  protocol.length,
  "protocol entries",
);
