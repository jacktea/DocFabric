import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
//
// The embedded production console (P3-T028) is built by `pnpm console:embed`
// with DOCFABRIC_ADMIN_BASE=/admin/ so the generated asset URLs resolve under
// /admin/. The dev server on 5173, `vite preview` and independent static
// hosting at the domain root keep the root base.
export default defineConfig({
  base: process.env.DOCFABRIC_ADMIN_BASE || "/",
  plugins: [tailwindcss(), react()],
  optimizeDeps: {
    exclude: [
      // The vendored designer dist must stay out of pre-bundling or esbuild
      // breaks its `new Worker(new URL('./…', import.meta.url))` URLs in dev
      // (P2-T121).
      "@drawing-board/designer",
    ],
    include: [
      // Excluding the designer stops Vite from following its dependency graph,
      // so its only external import (@antv/x6) is served raw — and @antv/x6's
      // keyboard plugin does `import Mousetrap from 'mousetrap'`, where
      // mousetrap@1.6.5 is UMD/CJS with no ESM default export. Pre-bundle x6
      // (which inlines mousetrap with CJS interop) so designer chunks can load.
      "@drawing-board/designer > @antv/x6",
    ],
  },
  server: {
    port: 5173,
    // Bind all interfaces so the dev console is reachable from LAN addresses.
    host: true,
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
