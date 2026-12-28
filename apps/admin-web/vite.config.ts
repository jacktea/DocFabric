import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Alias } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const KDOC_SDK_PACKAGES = [
  "kdoc-markdown",
  "kdoc-tiptap",
  "kdoc-renderer",
  "kdoc-diff",
  "kdoc-editor",
] as const;

const DEDUPE_PACKAGES = [
  "react",
  "react-dom",
  "@tiptap/core",
  "@tiptap/pm",
  "@tiptap/react",
  "prosemirror-state",
  "prosemirror-view",
  "prosemirror-model",
  "prosemirror-transform",
  "prosemirror-commands",
  "prosemirror-history",
  "prosemirror-keymap",
  "prosemirror-tables",
];

interface PackageExportTarget {
  import?: string;
  default?: string;
  types?: string;
}

interface PackageManifest {
  name?: string;
  exports?: Record<string, string | PackageExportTarget>;
}

function resolveLocalKdocConfig(localDir: string | undefined): {
  aliases: Alias[];
  exclude: string[];
  allow: string[];
} {
  if (!localDir || !localDir.trim()) {
    return { aliases: [], exclude: [], allow: [] };
  }
  const root = path.resolve(localDir.trim());
  const aliases: Alias[] = [];
  const exclude: string[] = [];

  for (const dirName of KDOC_SDK_PACKAGES) {
    const pkgRoot = path.join(root, "packages", dirName);
    const pkgJsonPath = path.join(pkgRoot, "package.json");
    if (!fs.existsSync(pkgJsonPath)) {
      throw new Error(`Invalid KDOC_LOCAL_DIR: missing ${pkgJsonPath}`);
    }
    const pkgJson = JSON.parse(
      fs.readFileSync(pkgJsonPath, "utf8"),
    ) as PackageManifest;
    if (typeof pkgJson.name !== "string" || !pkgJson.name) {
      throw new Error(`Invalid KDOC_LOCAL_DIR: missing name in ${pkgJsonPath}`);
    }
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

const adminRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = path.resolve(adminRoot, "../..");
const localKdoc = resolveLocalKdocConfig(process.env.KDOC_LOCAL_DIR);

// https://vite.dev/config/
//
// The embedded production console (P3-T028) is built by `pnpm console:embed`
// with DOCFABRIC_ADMIN_BASE=/admin/ so the generated asset URLs resolve under
// /admin/. The dev server on 5173, `vite preview` and independent static
// hosting at the domain root keep the root base.
export default defineConfig({
  base: process.env.DOCFABRIC_ADMIN_BASE || "/",
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: localKdoc.aliases,
    dedupe: DEDUPE_PACKAGES,
  },
  optimizeDeps: {
    exclude: [
      // The vendored designer dist must stay out of pre-bundling or esbuild
      // breaks its `new Worker(new URL('./…', import.meta.url))` URLs in dev
      // (P2-T121).
      "@drawing-board/designer",
      // Vendored pdf-viewer packages also resolve workers/wasm via import.meta.url
      // and must stay excluded from Vite dependency pre-bundling (P2-T171).
      "@jacktea/pdf-viewer-core",
      "@jacktea/pdf-viewer-component",
      ...localKdoc.exclude,
    ],
    include: [
      // Excluding the designer stops Vite from following its dependency graph,
      // so its only external import (@antv/x6) is served raw — and @antv/x6's
      // keyboard plugin does `import Mousetrap from 'mousetrap'`, where
      // mousetrap@1.6.5 is UMD/CJS with no ESM default export. Pre-bundle x6
      // (which inlines mousetrap with CJS interop) so designer chunks can load.
      "@drawing-board/designer > @antv/x6",
      // Excluding @jacktea/pdf-viewer-core also stops Vite from pre-bundling
      // its external dependency socket.io-client, whose engine.io-client debug
      // build imports CJS `debug` with no ESM default export. Pre-bundle it so
      // PdfPreviewHost can load cleanly in dev.
      "@jacktea/pdf-viewer-core > socket.io-client",
    ],
  },
  build: {
    // P8-T021: chunk strategy. React/UI stay in the first-screen vendor
    // chunks; Tiptap/Mermaid/KaTeX/drawing live in named editor chunks that are
    // only requested when a lazy editor route opens. Editor groups are never
    // preloaded by index.html (the login entry never imports them).
    rolldownOptions: {
      output: {
        advancedChunks: {
          groups: [
            {
              // Vite's dynamic-import preload helper is shared by every lazy
              // route. Pinning it into a tiny dedicated chunk stops rolldown
              // from placing it inside (and thereby statically preloading) a
              // heavy editor vendor chunk.
              name: "vite-preload",
              test: /(vite[\\/]preload|preload-helper)/,
              priority: 1000,
            },
            {
              name: "vendor-tslib",
              test: /node_modules[\\/]tslib[\\/]/,
              priority: 900,
            },
            {
              name: "vendor-react",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 100,
            },
            {
              name: "editor-mermaid",
              test: /node_modules[\\/](mermaid|cytoscape|elkjs|dagre|khroma|roughjs|ts-dedent)[\\/]/,
              priority: 40,
            },
            {
              name: "editor-katex",
              test: /node_modules[\\/]katex[\\/]/,
              priority: 40,
            },
            {
              name: "editor-drawing",
              test: /node_modules[\\/](@drawing-board|@antv|diagram-js|mousetrap|@bpmn-io)[\\/]/,
              priority: 40,
            },
            {
              name: "viewer-pdf",
              test: /node_modules[\\/](@jacktea[\\/]pdf-viewer-(core|component)|pdfjs-dist|socket\.io-client|engine\.io-client)[\\/]/,
              priority: 40,
            },
            {
              name: "editor-core",
              test: /(node_modules[\\/]@jacktea[\\/]kdoc-(editor|tiptap|renderer|diff|markdown)[\\/]|packages[\\/]kdoc-(editor|tiptap|renderer|diff|markdown)[\\/]|node_modules[\\/](@tiptap|prosemirror-)[\\/])/,
              priority: 40,
            },
            {
              name: "vendor-ui",
              test: /(packages[\\/]ui[\\/]|node_modules[\\/](radix-ui|@radix-ui|lucide-react|sonner|class-variance-authority|clsx|tailwind-merge)[\\/])/,
              priority: 60,
              entriesAware: true,
            },
            {
              name: "vendor-shared",
              test: /node_modules[\\/]/,
              priority: 1,
              entriesAware: true,
            },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    // Bind all interfaces so the dev console is reachable from LAN addresses.
    host: true,
    ...(localKdoc.allow.length > 0
      ? { fs: { allow: [adminRoot, repoRoot, ...localKdoc.allow] } }
      : {}),
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        // Keep the browser's Host header (no changeOrigin). Core's CSRF check
        // (ADR-043) accepts same-host Origins, so writes work from every
        // address this dev server is reached by — localhost, 127.0.0.1 or a
        // LAN IP — without adding plain-HTTP non-loopback entries to
        // DOCFABRIC_CONSOLE_ORIGINS (rejected at startup by design).
        changeOrigin: false,
      },
    },
  },
});
