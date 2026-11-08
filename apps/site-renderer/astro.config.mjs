import node from "@astrojs/node";
import { defineConfig } from "astro/config";
import {
  remoteReaderConfig,
  syncRemoteReader,
  syncVerifiedAssets,
} from "./src/lib/loader.ts";
import { isPrivateMode } from "./src/lib/private.ts";

// Public reader builds stay static (P3-T010): one activation head over the
// anonymous public contract, with resource bytes digest-verified and synced
// before Astro scans public/. P7-T004 private builds switch to on-demand SSR
// with the Node adapter; the middleware then resolves a restricted head per
// request with the reader's own credential and never pre-syncs anything.
const privateMode = isPrivateMode();
if (!privateMode) {
  const remote = remoteReaderConfig();
  if (remote) {
    await syncRemoteReader(
      new URL("./public/", import.meta.url).pathname,
      remote,
    );
    console.log(
      `astro: synced verified publication ${remote.siteId} from ${remote.coreBaseUrl}`,
    );
  } else {
    syncVerifiedAssets();
  }
}

// https://astro.build/config
export default defineConfig({
  output: privateMode ? "server" : "static",
  adapter: privateMode ? node({ mode: "standalone" }) : undefined,
  trailingSlash: "never",
});
