import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  collectImageSizes,
  evaluateSizeBudgetWarnings,
  formatBytes,
  formatMegabytes,
  formatSize,
  manifestCompressedBytes,
  parseArgs,
  renderSummaryMarkdown,
  selectPlatformManifests,
} from "./release-image-sizes.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const amd64Digest = `sha256:${"1".repeat(64)}`;
const arm64Digest = `sha256:${"2".repeat(64)}`;
const indexDigest = `sha256:${"a".repeat(64)}`;

const index = {
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    {
      platform: { os: "linux", architecture: "amd64" },
      digest: amd64Digest,
      size: 1024,
    },
    {
      platform: { os: "unknown", architecture: "unknown" },
      digest: `sha256:${"9".repeat(64)}`,
      size: 512,
    },
    {
      platform: { os: "linux", architecture: "arm64" },
      digest: arm64Digest,
      size: 1024,
    },
  ],
};

const amd64Manifest = {
  config: { size: 600 },
  layers: [{ size: 1_000_000 }, { size: 2_000_000 }],
};

const arm64Manifest = {
  config: { size: 500 },
  layers: [{ size: 1_200_000 }],
};

test("selectPlatformManifests picks both architectures and ignores attestations", () => {
  const selected = selectPlatformManifests(index);
  assert.deepEqual(selected, {
    "linux/amd64": { digest: amd64Digest },
    "linux/arm64": { digest: arm64Digest },
  });
});

test("selectPlatformManifests rejects missing, duplicate and malformed manifests", () => {
  assert.throws(
    () =>
      selectPlatformManifests({
        manifests: [
          {
            platform: { os: "linux", architecture: "amd64" },
            digest: amd64Digest,
          },
        ],
      }),
    /missing platform linux\/arm64/,
  );
  assert.throws(
    () =>
      selectPlatformManifests({
        manifests: [
          {
            platform: { os: "linux", architecture: "amd64" },
            digest: amd64Digest,
          },
          {
            platform: { os: "linux", architecture: "amd64" },
            digest: arm64Digest,
          },
        ],
      }),
    /more than once/,
  );
  assert.throws(
    () =>
      selectPlatformManifests({
        manifests: [
          { platform: { os: "linux", architecture: "amd64" } },
          {
            platform: { os: "linux", architecture: "arm64" },
            digest: arm64Digest,
          },
        ],
      }),
    /has no digest/,
  );
  assert.throws(
    () => selectPlatformManifests({ schemaVersion: 2 }),
    /no manifests/,
  );
});

test("manifestCompressedBytes sums config and layer sizes and rejects invalid values", () => {
  assert.equal(manifestCompressedBytes(amd64Manifest), 3_000_600);
  assert.equal(manifestCompressedBytes({ config: { size: 0 }, layers: [] }), 0);
  assert.throws(
    () => manifestCompressedBytes({ config: { size: 1 }, layers: "nope" }),
    /no layers/,
  );
  assert.throws(
    () =>
      manifestCompressedBytes({ config: { size: 1 }, layers: [{ size: -1 }] }),
    /non-negative integer/,
  );
  assert.throws(
    () =>
      manifestCompressedBytes({ config: { size: 1 }, layers: [{ size: 1.5 }] }),
    /non-negative integer/,
  );
  assert.throws(
    () => manifestCompressedBytes({ layers: [] }),
    /missing a size/,
  );
});

test("size formatting uses decimal MB and readable byte counts", () => {
  assert.equal(formatMegabytes(256_969_320), "257.0");
  assert.equal(formatBytes(256_969_320), "256,969,320");
  assert.equal(formatSize(3_000_600), "3.0 MB (3,000,600 B)");
  assert.throws(() => formatBytes(-1), /invalid byte count/);
});

test("collectImageSizes resolves manifests, pulls every platform and cleans up", () => {
  const image = "ghcr.io/example/docfabric-site-renderer";
  /** @type {string[][]} */
  const calls = [];
  /** @param {string} command @param {string[]} args */
  const exec = (command, args) => {
    calls.push([command, ...args]);
    const ref = args[args.length - 1];
    if (args[0] === "buildx" && ref === `${image}@${indexDigest}`) {
      return JSON.stringify(index);
    }
    if (args[0] === "buildx" && ref === `${image}@${amd64Digest}`) {
      return JSON.stringify(amd64Manifest);
    }
    if (args[0] === "buildx" && ref === `${image}@${arm64Digest}`) {
      return JSON.stringify(arm64Manifest);
    }
    if (args[0] === "pull") return "";
    if (args[0] === "image" && args[1] === "inspect") {
      return args[2] === `${image}@${amd64Digest}`
        ? "123456789\n"
        : "98765432\n";
    }
    if (args[0] === "image" && args[1] === "rm") {
      throw new Error("best-effort cleanup must not fail the report");
    }
    throw new Error(`unexpected docker call: ${command} ${args.join(" ")}`);
  };
  const report = collectImageSizes({
    image,
    digest: indexDigest,
    exec,
  });
  assert.deepEqual(report, {
    image,
    digest: indexDigest,
    platforms: [
      {
        platform: "linux/amd64",
        digest: amd64Digest,
        compressedBytes: 3_000_600,
        uncompressedBytes: 123_456_789,
      },
      {
        platform: "linux/arm64",
        digest: arm64Digest,
        compressedBytes: 1_200_500,
        uncompressedBytes: 98_765_432,
      },
    ],
  });
  const pulls = calls.filter((call) => call[1] === "pull");
  assert.deepEqual(pulls, [
    ["docker", "pull", "--platform", "linux/amd64", `${image}@${amd64Digest}`],
    ["docker", "pull", "--platform", "linux/arm64", `${image}@${arm64Digest}`],
  ]);
  assert.equal(
    calls.filter((call) => call[1] === "image" && call[2] === "inspect").length,
    2,
  );
  assert.equal(
    calls.filter((call) => call[1] === "image" && call[2] === "rm").length,
    2,
  );
});

test("collectImageSizes rejects an empty or malformed digest before calling docker", () => {
  let called = false;
  const exec = () => {
    called = true;
    return "";
  };
  assert.throws(
    () => collectImageSizes({ image: "ghcr.io/example/app", digest: "", exec }),
    /invalid image index digest/,
  );
  assert.equal(called, false);
});

test("renderSummaryMarkdown renders both platforms and both size metrics", () => {
  const markdown = renderSummaryMarkdown({
    image: "ghcr.io/example/docfabric-site-renderer",
    digest: indexDigest,
    platforms: [
      {
        platform: "linux/amd64",
        digest: amd64Digest,
        compressedBytes: 3_000_600,
        uncompressedBytes: 123_456_789,
      },
      {
        platform: "linux/arm64",
        digest: arm64Digest,
        compressedBytes: 1_200_500,
        uncompressedBytes: 98_765_432,
      },
    ],
  });
  assert.match(markdown, /### Release image sizes/);
  assert.match(markdown, /ghcr\.io\/example\/docfabric-site-renderer/);
  assert.match(
    markdown,
    /\| linux\/amd64 \| 123\.5 MB \(123,456,789 B\) \| 3\.0 MB \(3,000,600 B\) \|/,
  );
  assert.match(
    markdown,
    /\| linux\/arm64 \| 98\.8 MB \(98,765,432 B\) \| 1\.2 MB \(1,200,500 B\) \|/,
  );
  assert.ok(markdown.endsWith("\n"));
});

test("parseArgs validates required flags and accepts help", () => {
  assert.deepEqual(
    parseArgs([
      "--image",
      "ghcr.io/example/app",
      "--digest",
      indexDigest,
      "--summary",
      "summary.md",
    ]),
    {
      image: "ghcr.io/example/app",
      digest: indexDigest,
      summary: "summary.md",
    },
  );
  assert.deepEqual(parseArgs(["--help"]), { help: true });
  assert.throws(() => parseArgs([]), /missing required --image/);
  assert.throws(() => parseArgs(["--image", "x"]), /missing required --digest/);
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseArgs(["--image"]), /missing value/);
});

test("release workflow records sizes for all three images after build and push", () => {
  const workflow = readFileSync(
    join(repoRoot, ".github/workflows/release-images.yml"),
    "utf8",
  );
  for (const image of [
    "docfabric-server",
    "docfabric-worker",
    "docfabric-site-renderer",
  ]) {
    assert.match(workflow, new RegExp(`name: ${image}\\b`));
  }
  assert.match(workflow, /- name: Build and push image\n\s+id: build/);
  assert.match(workflow, /steps\.build\.outputs\.digest/);
  assert.match(workflow, /scripts\/release-image-sizes\.mjs/);
  assert.match(workflow, /GITHUB_STEP_SUMMARY/);
  assert.match(workflow, /RENDERER_IMAGE_MAX_MB/);
  assert.match(workflow, /--max-uncompressed-mb/);
});

test("evaluateSizeBudgetWarnings stays silent when unset or within budget and warns without failing", () => {
  const report = {
    image: "ghcr.io/acme/docfabric-site-renderer",
    digest: indexDigest,
    platforms: [
      {
        platform: "linux/amd64",
        digest: amd64Digest,
        compressedBytes: 1_000,
        uncompressedBytes: 240_000_000,
      },
      {
        platform: "linux/arm64",
        digest: arm64Digest,
        compressedBytes: 1_000,
        uncompressedBytes: 280_000_000,
      },
    ],
  };
  assert.deepEqual(evaluateSizeBudgetWarnings(report, undefined), []);
  assert.deepEqual(evaluateSizeBudgetWarnings(report, 300), []);
  const warnings = evaluateSizeBudgetWarnings(report, 260);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /linux\/arm64.*280\.0 MB.*260 MB/);
  const summary = renderSummaryMarkdown(report, { warnings });
  assert.match(summary, /> \*\*Warning:\*\* .*linux\/arm64/);
  assert.throws(() => evaluateSizeBudgetWarnings(report, 0), RangeError);
  assert.throws(
    () =>
      parseArgs([
        "--image",
        "img",
        "--digest",
        indexDigest,
        "--max-uncompressed-mb",
        "-5",
      ]),
    /invalid --max-uncompressed-mb/,
  );
  assert.equal(
    parseArgs([
      "--image",
      "img",
      "--digest",
      indexDigest,
      "--max-uncompressed-mb",
      "275.5",
    ]).maxUncompressedMb,
    275.5,
  );
});
