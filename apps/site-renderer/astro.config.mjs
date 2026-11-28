import node from "@astrojs/node";
import { defineConfig } from "astro/config";
import { syncRemoteReader, syncVerifiedAssets } from "./src/lib/loader.ts";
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

if (mode === "fixture") {
  syncVerifiedAssets();
}
if (mode === "export") {
  const remote = exportReaderConfig();
  await syncRemoteReader(
    new URL("./public/", import.meta.url).pathname,
    remote,
  );
  console.log(
    `astro: synced verified publication ${remote.siteId} from ${remote.coreBaseUrl}`,
  );
}

// https://astro.build/config
export default defineConfig({
  output: serverMode ? "server" : "static",
  adapter: serverMode ? node({ mode: "standalone" }) : undefined,
  trailingSlash: "never",
  // The floating pill with the Astro mark, cursor, list and gear icons is the
  // Astro Dev Toolbar. Astro injects it only while `astro dev` serves pages
  // (its own pipeline checks `runtimeMode === "development"`), so `astro build`
  // output — fixture, export and the multi-site server entry shipped in the
  // container image — never contains it. Keeping the flag explicit documents
  // that, and lets anyone who does not want it locally switch it off.
  devToolbar: { enabled: process.env.DOCFABRIC_DEV_TOOLBAR === "1" },
});
