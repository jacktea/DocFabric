import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const root = "/Users/xiaogang/github/jacktea/DocFabric";
const manifest = JSON.parse(
  fs.readFileSync(
    `${root}/packages/publication-schema/fixtures/airplm/normal.json`,
    "utf8",
  ),
);
manifest.site.siteId = "site-1";
manifest.site.access.mode = "restricted";
const envelope = {
  siteId: "site-1",
  publicationId: manifest.publicationId,
  buildId: "build-restricted",
  manifest,
  effectiveTheme: {
    brandPrimary: "#2563eb",
    pageBackground: "#ffffff",
    bodyText: "#0f172a",
    bodyLink: "#2563eb",
    sidebarBackground: "#f8fafc",
    mutedText: "#64748b",
    borderDivider: "#e2e8f0",
    containerBackground: "#ffffff",
    fontFamily: "system-sans",
  },
};
const apiBytes = fs.readFileSync(
  `${root}/apps/site-renderer/public/api/airplm-users-r9-en.json`,
);
const assetBytes = Buffer.from("verified-private-asset");
const assetSha = crypto.createHash("sha256").update(assetBytes).digest("hex");

function credential(req) {
  const auth = req.headers.authorization;
  if (auth === "Bearer good-reader") return "good";
  if (auth === "Bearer outsider-reader") return "outsider";
  if (req.headers.cookie === "docfabric_session=good-session") return "good-session";
  return null;
}

const core = http.createServer((req, res) => {
  const who = credential(req);
  if (!who) {
    res.writeHead(401, { "content-type": "application/problem+json", "cache-control": "no-store" });
    res.end(JSON.stringify({ code: "UNAUTHENTICATED", status: 401 }));
    return;
  }
  if (who === "outsider") {
    res.writeHead(403, { "content-type": "application/problem+json", "cache-control": "no-store" });
    res.end(JSON.stringify({ code: "FORBIDDEN", status: 403 }));
    return;
  }
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/public/sites/site-1/publication") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(envelope));
    return;
  }
  if (url.pathname === "/public/sites/site-1/publication/resources") {
    const path = url.searchParams.get("path");
    const bytes = path === "api/airplm-users-r9-en.json" ? apiBytes : assetBytes;
    const sha256 = path === "api/airplm-users-r9-en.json"
      ? "0e669f7f3850bc109052438fe0f4ceb899e524dc004cca9ed8f90276078890ec"
      : assetSha;
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({
      path,
      sha256,
      mediaType: path.endsWith(".png") ? "image/png" : "application/json",
      byteSize: bytes.length,
      content: bytes.toString("base64"),
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((ok) => core.listen(19080, "127.0.0.1", ok));

const ssr = spawn(
  process.execPath,
  [`${root}/apps/site-renderer/dist/server/entry.mjs`],
  {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "14321",
      DOCFABRIC_SITE_MODE: "private",
      DOCFABRIC_SITE_ID: "site-1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:19080",
      DOCFABRIC_ORGANIZATION_ID: "org-reader",
      DOCFABRIC_PUBLIC_URL: "http://127.0.0.1:14321",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let ssrLog = "";
ssr.stdout.on("data", (b) => (ssrLog += b));
ssr.stderr.on("data", (b) => (ssrLog += b));
await new Promise((ok) => setTimeout(ok, 1500));

const base = "http://127.0.0.1:14321";
async function check(name, path, auth, expectation, cookie) {
  const headers = {};
  if (auth) headers.authorization = `Bearer ${auth}`;
  if (cookie) headers.cookie = cookie;
  const response = await fetch(base + path, { headers, redirect: "manual" });
  const body = await response.text();
  const pass = expectation(response, body);
  console.log(`${pass ? "PASS" : "FAIL"} ${name} status=${response.status} len=${body.length}`);
  if (!pass) {
    console.log("BODY:", body.slice(0, 600));
    console.log("SSR LOG:", ssrLog.slice(-1500));
  }
  return pass;
}

const results = [];
results.push(await check("anonymous home", "/", null, (r, b) =>
  r.status === 401 &&
  b.includes("需要登录") &&
  !b.includes("AirPLM") &&
  r.headers.get("cache-control")?.includes("no-store") &&
  r.headers.get("vary")?.includes("Cookie"),
));
results.push(await check("outsider home", "/", "outsider-reader", (r, b) =>
  r.status === 403 &&
  b.includes("无法访问此站点") &&
  !b.includes("AirPLM") &&
  !b.includes("getting-started") &&
  r.headers.get("cache-control")?.includes("no-store"),
));
results.push(await check("member home", "/", "good-reader", (r, b) =>
  r.status === 200 &&
  b.includes("AirPLM") &&
  r.headers.get("cache-control")?.includes("no-store") &&
  r.headers.get("vary")?.includes("Authorization"),
));
results.push(await check("member document", "/en/v1/getting-started", "good-reader", (r, b) =>
  r.status === 200 && b.includes("AirPLM") && b.length > 1000,
));
results.push(await check("session cookie", "/", null, (r, b) =>
  r.status === 200 && b.includes("AirPLM"),
  "docfabric_session=good-session",
));
results.push(await check("anonymous resource", "/publication/api/airplm-users-r9-en.json", null, (r, b) =>
  r.status === 401 && b.includes("需要登录") && !b.includes("openapi"),
));
results.push(await check("member resource", "/publication/api/airplm-users-r9-en.json", "good-reader", (r, b) =>
  r.status === 200 && b.includes("openapi") && r.headers.get("cache-control")?.includes("no-store"),
));
results.push(await check("member asset", "/publication/assets/asset-1/v1.png", "good-reader", (r, b) =>
  r.status === 200 && b === "verified-private-asset" && r.headers.get("content-type") === "image/png",
));

ssr.kill();
core.close();
process.exit(results.every(Boolean) ? 0 : 1);
