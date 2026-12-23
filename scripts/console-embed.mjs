#!/usr/bin/env node
// Build admin-web with the /admin/ base, inject the artifacts into the
// backend/internal/console embed directory and compile the Go binaries
// (P3-T028 / ADR-054). Pass --skip-go to only refresh the embedded build.
//
// The generated files are never committed: backend/internal/console/dist is
// ignored by git except for its tracked .gitignore marker, which keeps a bare
// `go build ./...` working before the first frontend build exists.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const adminDist = path.join(root, "apps/admin-web/dist");
const consoleDist = path.join(root, "backend/internal/console/dist");
const skipGo = process.argv.includes("--skip-go");

/** @param {string} command @param {string[]} args @param {import("node:child_process").ExecFileSyncOptions} [options] */
function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: root, stdio: "inherit", ...options });
}

run("pnpm", ["--dir", "apps/admin-web", "build"], {
  env: { ...process.env, DOCFABRIC_ADMIN_BASE: "/admin/" },
});

const indexFile = path.join(adminDist, "index.html");
if (!fs.existsSync(indexFile)) {
  console.error(
    `missing ${indexFile}; the admin build did not produce an entry document`,
  );
  process.exit(1);
}
const builtIndex = fs.readFileSync(indexFile, "utf8");
if (!builtIndex.includes("/admin/assets/")) {
  console.error(
    "the admin build was not produced with the /admin/ base; DOCFABRIC_ADMIN_BASE did not reach vite",
  );
  process.exit(1);
}

// Replace previously synced artifacts, keeping the tracked marker.
fs.mkdirSync(consoleDist, { recursive: true });
for (const entry of fs.readdirSync(consoleDist)) {
  if (entry === ".gitignore") continue;
  fs.rmSync(path.join(consoleDist, entry), { recursive: true, force: true });
}
fs.cpSync(adminDist, consoleDist, { recursive: true });
for (const rel of [
  "pdfjs/pdf.worker.min.mjs",
  "pdfjs/cmaps/Adobe-GB1-UCS2.bcmap",
  "pdfjs/standard_fonts/LiberationSans-Regular.ttf",
  "pdfjs/wasm/openjpeg.wasm",
  "pdfjs/wasm/openjpeg_nowasm_fallback.js",
  "pdfjs/wasm/qcms_bg.wasm",
]) {
  const full = path.join(consoleDist, rel);
  if (!fs.existsSync(full) || fs.statSync(full).size <= 0) {
    console.error(`missing embedded pdfjs runtime asset: ${full}`);
    process.exit(1);
  }
}
const files = fs
  .readdirSync(consoleDist)
  .filter((entry) => entry !== ".gitignore");
console.log(
  `synced admin-web build -> backend/internal/console/dist (${files.length} entries, base /admin/)`,
);

if (skipGo) {
  console.log("--skip-go: skipped the backend compile");
  process.exit(0);
}
run("go", ["build", "./..."], { cwd: path.join(root, "backend") });
console.log("backend compiled with the embedded admin console");
