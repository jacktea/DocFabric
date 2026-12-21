// Shared process/JSON helpers for the standalone editor SDK packer.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SDK_PACKAGES = [
  "kdoc-markdown",
  "kdoc-tiptap",
  "kdoc-renderer",
  "kdoc-diff",
  "kdoc-editor",
];

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 */
export function runCommand(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join("\n");
    throw new Error(
      `Command failed (${cmd} ${args.join(" ")}) in ${cwd}:\n${detail}`,
    );
  }
  return res.stdout.trim();
}

/** @param {string} filePath */
export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/** @param {string} filePath */
export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

/**
 * @param {string} src
 * @param {string} dest
 */
export function copyEntry(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.cpSync(src, dest, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

/**
 * @param {Record<string, any>} pkgJson
 * @param {string} pkgLabel
 */
export function assertNoWorkspaceSpecifiers(pkgJson, pkgLabel) {
  for (const field of [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const deps = pkgJson[field];
    if (!deps) continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec === "string" && spec.includes("workspace:")) {
        throw new Error(
          `${pkgLabel} still contains workspace specifier in ${field}.${name}: ${spec}`,
        );
      }
    }
  }
}
