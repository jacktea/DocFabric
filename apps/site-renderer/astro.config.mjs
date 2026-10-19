import { defineConfig } from "astro/config";
import { syncVerifiedAssets } from "./src/lib/loader.ts";

// Ensure verified fixture assets are synchronized before Astro scans public/
syncVerifiedAssets();

// https://astro.build/config
export default defineConfig({
  output: "static",
  trailingSlash: "never",
});
