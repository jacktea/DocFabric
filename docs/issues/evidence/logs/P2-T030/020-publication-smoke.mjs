// P2-T030 发布快照冒烟：Publication V1 schema 不改，带显示 attrs 的 image
// KDoc 随正文整体进入快照后仍 valid（对照：原始 manifest 亦 valid）。
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPublicationValidator } from "../../../../../scripts/publication-contract.mjs";

const repo = resolve(import.meta.dirname, "../../../../..");
const fixturePath = join(
  repo,
  "packages/publication-schema/fixtures/airplm/normal.json",
);
const original = JSON.parse(readFileSync(fixturePath, "utf8"));
const validator = createPublicationValidator();

const base = validator.validate(original);
console.log("original manifest:", base.verdict);
if (base.verdict !== "valid") throw new Error("baseline manifest must be valid");

/** 深找第一个带 content 的 KDoc body 及其所属文档（快照内的正文挂载点）。 */
function findBodyDoc(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBodyDoc(item);
      if (found) return found;
    }
    return undefined;
  }
  if (node && typeof node === "object") {
    if (
      node.body &&
      typeof node.body === "object" &&
      Array.isArray(node.body.content)
    )
      return { body: node.body, doc: node };
    for (const value of Object.values(node)) {
      const found = findBodyDoc(value);
      if (found) return found;
    }
  }
  return undefined;
}

// 选一个已有 asset binding 的文档注入：binding 必须解析到快照内的精确
// (assetId, version)，复用该文档既有 pin 保证可解析。
const candidates = Array.isArray(original.documents) ? original.documents : [];
const doc = candidates.find(
  (candidate) =>
    candidate?.body?.content && candidate?.bindings?.assets?.length > 0,
);
if (!doc) throw new Error("no document with an asset binding in fixture");
const { body } = { body: doc.body };
const pinned = doc.bindings.assets[0];
const assetId = pinned.assetId;
const version = pinned.version;

// 正文头部注入一张带全套显示 attrs 的 image（合法组合）与一张旧形态 image；
// Publication schema 对 body 只做 KDoc 引用，attrs 自然随 KDoc 通过。
// 引用块必须带固定 binding（快照口径），与显示 attrs 无关。
body.content.unshift(
  {
    type: "image",
    id: "smoke-image-display",
    attrs: {
      assetId,
      altText: "显示属性冒烟",
      width: 480,
      height: 320,
      align: "center",
    },
  },
  {
    type: "image",
    id: "smoke-image-legacy",
    attrs: { assetId },
  },
);
doc.bindings.assets.push(
  {
    blockId: "smoke-image-display",
    assetId,
    version,
    altText: "显示属性冒烟",
  },
  { blockId: "smoke-image-legacy", assetId, version, altText: pinned.altText },
);

const dir = mkdtempSync(join(tmpdir(), "docfabric-p2t030-smoke-"));
const outPath = join(dir, "normal-with-display-attrs.json");
writeFileSync(outPath, JSON.stringify(original, null, 2));
const injected = JSON.parse(readFileSync(outPath, "utf8"));
const result = validator.validate(injected);
console.log("manifest with display-attr images:", result.verdict);
if (result.verdict !== "valid") {
  console.error(JSON.stringify(result.issues, null, 2));
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });
console.log(
  "P2-T030 publication smoke: PASS — Publication V1 unchanged; display attrs ride the KDoc body",
);
