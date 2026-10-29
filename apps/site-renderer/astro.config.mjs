import { defineConfig } from "astro/config";
import {
  remoteReaderConfig,
  syncRemoteReader,
  syncVerifiedAssets,
} from "./src/lib/loader.ts";

// Real reader mode (P3-T010) consumes exactly one activation head over the
// anonymous public contract; resource bytes are digest-verified and synced
// before Astro scans public/. Offline fixture mode keeps its own sync.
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

// https://astro.build/config
export default defineConfig({
  output: "static",
  trailingSlash: "never",
});
