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
    exclude: ["@drawing-board/designer"],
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
