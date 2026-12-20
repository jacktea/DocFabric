// Release image size recording for .github/workflows/release-images.yml.
//
// After the release workflow pushes a multi-arch image, this script resolves
// the per-platform manifests from the pushed index digest, reports both the
// uncompressed size (`docker image inspect .Size`, the same metric as the
// P3-T082 renderer baseline) and the compressed registry size (OCI manifest
// config + layer blob sizes), and appends a Markdown table to the Job Summary.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PLATFORMS = ["linux/amd64", "linux/arm64"];

const USAGE =
  "usage: release-image-sizes.mjs --image <registry/repository> --digest <sha256:...> [--summary <file>] [--max-uncompressed-mb <positive-number>]";

/**
 * @typedef {(command: string, args: string[]) => string} CommandRunner
 * @typedef {{ platform: string, digest: string, compressedBytes: number, uncompressedBytes: number }} PlatformSize
 * @typedef {{ image: string, digest: string, platforms: PlatformSize[] }} ImageSizeReport
 */

/**
 * @param {string} command
 * @param {string[]} args
 * @returns {string}
 */
function defaultExec(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error
        ? String(error.stderr ?? "").trim()
        : "";
    throw new Error(
      `command failed: ${command} ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`,
    );
  }
}

/**
 * @param {string} text
 * @param {string} context
 * @returns {unknown}
 */
export function parseJson(text, context) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid JSON in ${context}: ${reason}`);
  }
}

/**
 * Resolve the platform manifest descriptors for the requested platforms from
 * a multi-arch OCI index / Docker manifest list. Attestation entries with an
 * unknown platform are ignored because they are not runnable images.
 * @param {unknown} index
 * @param {readonly string[]} [platforms]
 * @returns {Record<string, { digest: string }>}
 */
export function selectPlatformManifests(index, platforms = DEFAULT_PLATFORMS) {
  if (!index || typeof index !== "object") {
    throw new Error("image index is not an object");
  }
  const manifests = /** @type {{ manifests?: unknown }} */ (index).manifests;
  if (!Array.isArray(manifests)) {
    throw new Error("image index has no manifests[] list");
  }
  /** @type {Record<string, { digest: string }>} */
  const selected = {};
  for (const entry of manifests) {
    if (!entry || typeof entry !== "object") continue;
    const record = /** @type {{ platform?: unknown, digest?: unknown }} */ (
      entry
    );
    if (!record.platform || typeof record.platform !== "object") continue;
    const platform = /** @type {{ os?: unknown, architecture?: unknown }} */ (
      record.platform
    );
    if (
      typeof platform.os !== "string" ||
      typeof platform.architecture !== "string"
    ) {
      continue;
    }
    const key = `${platform.os}/${platform.architecture}`;
    if (!platforms.includes(key)) continue;
    if (typeof record.digest !== "string" || !record.digest) {
      throw new Error(`manifest for ${key} has no digest`);
    }
    if (selected[key]) {
      throw new Error(`image index lists platform ${key} more than once`);
    }
    selected[key] = { digest: record.digest };
  }
  for (const platform of platforms) {
    if (!selected[platform]) {
      throw new Error(`image index is missing platform ${platform}`);
    }
  }
  return selected;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function descriptorSize(value) {
  if (!value || typeof value !== "object") {
    throw new Error("manifest descriptor is missing a size");
  }
  const size = /** @type {{ size?: unknown }} */ (value).size;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 0) {
    throw new Error("manifest descriptor size is not a non-negative integer");
  }
  return size;
}

/**
 * Compressed registry size of a single-platform image manifest:
 * config blob size plus every layer blob size.
 * @param {unknown} manifest
 * @returns {number}
 */
export function manifestCompressedBytes(manifest) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error("platform manifest is not an object");
  }
  const record = /** @type {{ config?: unknown, layers?: unknown }} */ (
    manifest
  );
  if (!Array.isArray(record.layers)) {
    throw new Error("platform manifest has no layers[] list");
  }
  let total = descriptorSize(record.config);
  for (const layer of record.layers) {
    total += descriptorSize(layer);
  }
  return total;
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isInteger(bytes) || bytes < 0) {
    throw new RangeError(`invalid byte count: ${String(bytes)}`);
  }
  return String(bytes).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatMegabytes(bytes) {
  if (!Number.isInteger(bytes) || bytes < 0) {
    throw new RangeError(`invalid byte count: ${String(bytes)}`);
  }
  return (bytes / 1_000_000).toFixed(1);
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatSize(bytes) {
  return `${formatMegabytes(bytes)} MB (${formatBytes(bytes)} B)`;
}

/**
 * Collect sizes for every requested platform of one pushed multi-arch image.
 * @param {{
 *   image: string,
 *   digest: string,
 *   platforms?: readonly string[],
 *   exec?: CommandRunner,
 *   cleanup?: boolean,
 * }} options
 * @returns {ImageSizeReport}
 */
export function collectImageSizes({
  image,
  digest,
  platforms = DEFAULT_PLATFORMS,
  exec = defaultExec,
  cleanup = true,
}) {
  if (!image) throw new Error("image reference is required");
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`invalid image index digest: ${JSON.stringify(digest)}`);
  }
  const imageRef = `${image}@${digest}`;
  const index = parseJson(
    exec("docker", ["buildx", "imagetools", "inspect", "--raw", imageRef]),
    `index manifest of ${imageRef}`,
  );
  const descriptors = selectPlatformManifests(index, platforms);
  /** @type {PlatformSize[]} */
  const rows = [];
  for (const platform of platforms) {
    const platformDigest = descriptors[platform].digest;
    const platformRef = `${image}@${platformDigest}`;
    const manifest = parseJson(
      exec("docker", ["buildx", "imagetools", "inspect", "--raw", platformRef]),
      `platform manifest of ${platformRef}`,
    );
    const compressedBytes = manifestCompressedBytes(manifest);
    exec("docker", ["pull", "--platform", platform, platformRef]);
    const rawSize = exec("docker", [
      "image",
      "inspect",
      platformRef,
      "--format",
      "{{.Size}}",
    ]).trim();
    if (!/^\d+$/.test(rawSize)) {
      throw new Error(
        `unexpected uncompressed size for ${platformRef}: ${JSON.stringify(rawSize)}`,
      );
    }
    rows.push({
      platform,
      digest: platformDigest,
      compressedBytes,
      uncompressedBytes: Number(rawSize),
    });
    if (cleanup) {
      try {
        exec("docker", ["image", "rm", platformRef]);
      } catch {
        // Cleanup is best-effort: the size report is already complete.
      }
    }
  }
  return { image, digest, platforms: rows };
}

/**
 * Evaluate optional uncompressed-size budgets per platform. Returns human
 * warning lines without failing the caller; an unset/empty budget yields [].
 * @param {ImageSizeReport} report
 * @param {number | undefined} maxUncompressedMb
 * @returns {string[]}
 */
export function evaluateSizeBudgetWarnings(report, maxUncompressedMb) {
  if (maxUncompressedMb === undefined) return [];
  if (!Number.isFinite(maxUncompressedMb) || maxUncompressedMb <= 0) {
    throw new RangeError(
      `invalid --max-uncompressed-mb budget: ${String(maxUncompressedMb)}`,
    );
  }
  const budgetBytes = maxUncompressedMb * 1_000_000;
  /** @type {string[]} */
  const warnings = [];
  for (const row of report.platforms) {
    if (row.uncompressedBytes > budgetBytes) {
      warnings.push(
        `${report.image} (${row.platform}) uncompressed size ${formatMegabytes(row.uncompressedBytes)} MB exceeds optional budget ${maxUncompressedMb} MB`,
      );
    }
  }
  return warnings;
}

/**
 * @param {ImageSizeReport} report
 * @param {{ warnings?: readonly string[] }} [options]
 * @returns {string}
 */
export function renderSummaryMarkdown(report, options = {}) {
  const warnings = options.warnings ?? [];
  const lines = [
    `### Release image sizes — \`${report.image}\``,
    "",
    `Digest: \`${report.digest}\``,
    "",
    "| Platform | Uncompressed (`docker image inspect .Size`) | Compressed (OCI manifest) |",
    "| --- | ---: | ---: |",
    ...report.platforms.map(
      (row) =>
        `| ${row.platform} | ${formatSize(row.uncompressedBytes)} | ${formatSize(row.compressedBytes)} |`,
    ),
    "",
    "Sizes use decimal MB (bytes / 1,000,000). Uncompressed matches the P3-T082 renderer baseline metric; compressed is `config.size + Σ layers[].size` from the platform OCI manifest.",
    "",
  ];
  if (warnings.length > 0) {
    lines.push(...warnings.map((warning) => `> **Warning:** ${warning}`), "");
  }
  return lines.join("\n");
}

/**
 * @param {string[]} argv
 * @returns {{ help?: boolean, image?: string, digest?: string, summary?: string, maxUncompressedMb?: number }}
 */
export function parseArgs(argv) {
  /** @type {{ help?: boolean, image?: string, digest?: string, summary?: string, maxUncompressedMb?: number }} */
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (!next) throw new Error(`missing value for ${arg}`);
      index += 1;
      return next;
    };
    if (arg === "--image") options.image = value();
    else if (arg === "--digest") options.digest = value();
    else if (arg === "--summary") options.summary = value();
    else if (arg === "--max-uncompressed-mb") {
      const raw = value();
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(
          `invalid --max-uncompressed-mb value: ${JSON.stringify(raw)} (expected a positive number)`,
        );
      }
      options.maxUncompressedMb = parsed;
    } else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (options.help) return options;
  if (!options.image) throw new Error(`missing required --image\n${USAGE}`);
  if (!options.digest) throw new Error(`missing required --digest\n${USAGE}`);
  return options;
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(USAGE);
    } else {
      const report = collectImageSizes({
        image: options.image ?? "",
        digest: options.digest ?? "",
      });
      const warnings = evaluateSizeBudgetWarnings(
        report,
        options.maxUncompressedMb,
      );
      const markdown = renderSummaryMarkdown(report, { warnings });
      const summaryPath = options.summary ?? process.env.GITHUB_STEP_SUMMARY;
      if (summaryPath) appendFileSync(summaryPath, markdown, "utf8");
      for (const warning of warnings) {
        console.log(`::warning::${warning}`);
      }
      process.stdout.write(markdown);
    }
  } catch (error) {
    console.error(
      `release-image-sizes: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
