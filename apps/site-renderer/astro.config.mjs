import fs from "node:fs";
import path from "node:path";
import node from "@astrojs/node";
import { defineConfig } from "astro/config";
import { fileURLToPath } from "node:url";

const KDOC_SDK_PACKAGES = ["kdoc-markdown", "kdoc-renderer"];
const DEDUPE_PACKAGES = ["react", "react-dom"];

function resolveLocalKdocConfig(localDir) {
  if (!localDir || !localDir.trim()) {
    return { aliases: [], exclude: [], allow: [] };
  }
  const root = path.resolve(localDir.trim());
  const aliases = [];
  const exclude = [];
  for (const dirName of KDOC_SDK_PACKAGES) {
    const pkgRoot = path.join(root, "packages", dirName);
    const pkgJsonPath = path.join(pkgRoot, "package.json");
    if (!fs.existsSync(pkgJsonPath)) {
      throw new Error(`Invalid KDOC_LOCAL_DIR: missing ${pkgJsonPath}`);
    }
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    const pkgName = pkgJson.name;
    exclude.push(pkgName);
    const entries = Object.entries(pkgJson.exports ?? {}).sort(
      ([a], [b]) => b.length - a.length,
    );
    for (const [subpath, target] of entries) {
      const specifier =
        subpath === "."
          ? pkgName
          : `${pkgName}/${subpath.replace(/^\.\//, "")}`;
      const resolvedRel =
        typeof target === "string"
          ? target
          : (target.import ?? target.default ?? target.types);
      if (typeof resolvedRel !== "string") continue;
      aliases.push({
        find: specifier,
        replacement: path.resolve(pkgRoot, resolvedRel),
      });
    }
  }
  return { aliases, exclude, allow: [root] };
}

const siteRendererRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = path.resolve(siteRendererRoot, "../..");
const localKdoc = resolveLocalKdocConfig(process.env.KDOC_LOCAL_DIR);
import { writeStaticExportArtifacts } from "./src/lib/aiDistribution.ts";
import {
  loadReaderSource,
  readExportMetadata,
  syncExportMetadata,
  syncRemoteReader,
  syncVerifiedAssets,
} from "./src/lib/loader.ts";
import {
  exportReaderConfig,
  isServerRendererMode,
  rendererMode,
} from "./src/lib/runtime.ts";

// P3-T021 mode convergence (ADR-053 §2, spec §4.1):
//   - multi-site (default): `output: "server"` + @astrojs/node standalone;
//     nothing is fetched at build time, each request resolves its Site and
//     materializes the exact active head on demand;
//   - fixture: offline AirPLM demo / template tests (static output);
//   - export: explicit single-Site static SSG (digest-verified bytes synced
//     before Astro scans public/);
//   - private: legacy P7-T004 single-Site private SSR (server output, no sync).
const mode = rendererMode();
const serverMode = isServerRendererMode();
let exportMeta = null;

if (mode === "fixture") {
  syncVerifiedAssets();
}
if (mode === "export") {
  const remote = exportReaderConfig();
  await syncRemoteReader(
    new URL("./public/", import.meta.url).pathname,
    remote,
  );
  exportMeta = await syncExportMetadata(remote);
  console.log(
    `astro: synced verified publication ${remote.siteId} from ${remote.coreBaseUrl}`,
  );
}

// https://astro.build/config
export default defineConfig({
  output: serverMode ? "server" : "static",
  adapter: serverMode ? node({ mode: "standalone" }) : undefined,
  trailingSlash: "never",
  // Astro 7 defaults `compressHTML` to `"jsx"`, which can drop meaningful
  // whitespace between inline elements. Keep Astro 6's HTML-aware behavior so
  // reader output and existing HTML assertions stay stable.
  compressHTML: true,
  // Non-browser API/MCP clients (Cursor, Claude Code, curl) call /_mcp and
  // /_internal/invalidate with DELETE/PUT/POST without an Origin header or with
  // non-JSON Content-Type (which must return 405/415, not Astro's 403). Browser
  // form endpoints under /_auth/* enforce sameOriginAuthRequest() directly.
  security: { checkOrigin: false },
  integrations:
    mode === "export"
      ? [
          {
            name: "docfabric-static-distribution",
            hooks: {
              "astro:build:done": ({ dir }) => {
                const source = loadReaderSource();
                const meta =
                  exportMeta ?? readExportMetadata(exportReaderConfig());
                const summary = writeStaticExportArtifacts({
                  outDir: fileURLToPath(dir),
                  source,
                  redirects: meta.redirects,
                });
                console.log(
                  `astro: generated ${summary.files.length} static SEO/AI distribution files`,
                );
              },
            },
          },
        ]
      : [],
  // The floating pill with the Astro mark, cursor, list and gear icons is the
  // Astro Dev Toolbar. Astro injects it only while `astro dev` serves pages
  // (its own pipeline checks `runtimeMode === "development"`), so `astro build`
  // output — fixture, export and the multi-site server entry shipped in the
  // container image — never contains it. Keeping the flag explicit documents
  // that, and lets anyone who does not want it locally switch it off.
  devToolbar: { enabled: process.env.DOCFABRIC_DEV_TOOLBAR === "1" },
  vite: {
    ssr: {
      noExternal: ["@jacktea/kdoc-renderer", "@jacktea/kdoc-markdown"],
    },
    resolve: {
      alias: localKdoc.aliases,
      dedupe: DEDUPE_PACKAGES,
    },
    ...(localKdoc.exclude.length > 0
      ? { optimizeDeps: { exclude: localKdoc.exclude } }
      : {}),
    ...(localKdoc.allow.length > 0
      ? {
          server: {
            fs: { allow: [siteRendererRoot, repoRoot, ...localKdoc.allow] },
          },
        }
      : {}),
  },
});
