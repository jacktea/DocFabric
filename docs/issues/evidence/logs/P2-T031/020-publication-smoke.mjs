// P2-T031 发布快照冒烟：Publication V1 schema 不改，带合并/列宽/底色显示
// attrs 的表格 KDoc 随正文整体进入快照后仍 valid（对照：原始 manifest 亦
// valid；旧形态表格同样 valid）。表格不引用素材，无需 binding（与 T030
// 的 image binding 口径无关——显示 attrs 不参与解析）。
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

/** 深找第一个带 content 的 KDoc body（快照内的正文挂载点）。 */
function findBody(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBody(item);
      if (found) return found;
    }
    return undefined;
  }
  if (node && typeof node === "object") {
    if (node.body && typeof node.body === "object" && Array.isArray(node.body.content))
      return node.body;
    for (const value of Object.values(node)) {
      const found = findBody(value);
      if (found) return found;
    }
  }
  return undefined;
}

const body = findBody(original);
if (!body) throw new Error("no document body in fixture");

// 正文头部注入两张表：合并态 + 底色 + 解析列宽（合法组合），与完全不带
// attrs 的旧形态表。
body.content.unshift(
  {
    type: "table",
    id: "smoke-table-display",
    content: [
      {
        type: "tableRow",
        id: "smoke-table-display-r1",
        content: [
          {
            type: "tableHeader",
            id: "smoke-table-display-h1",
            attrs: { colspan: 2, backgroundColor: "#dbeafe" },
            content: [{ type: "paragraph", id: "smoke-table-display-h1-p", content: [] }],
          },
        ],
      },
      {
        type: "tableRow",
        id: "smoke-table-display-r2",
        content: [
          {
            type: "tableCell",
            id: "smoke-table-display-c1",
            attrs: { rowspan: 2, colwidth: [480] },
            content: [{ type: "paragraph", id: "smoke-table-display-c1-p", content: [] }],
          },
          {
            type: "tableCell",
            id: "smoke-table-display-c2",
            content: [{ type: "paragraph", id: "smoke-table-display-c2-p", content: [] }],
          },
        ],
      },
    ],
  },
  {
    type: "table",
    id: "smoke-table-legacy",
    content: [
      {
        type: "tableRow",
        id: "smoke-table-legacy-r1",
        content: [
          {
            type: "tableCell",
            id: "smoke-table-legacy-c1",
            content: [{ type: "paragraph", id: "smoke-table-legacy-c1-p", content: [] }],
          },
        ],
      },
    ],
  },
);

const dir = mkdtempSync(join(tmpdir(), "docfabric-p2t031-smoke-"));
const outPath = join(dir, "normal-with-table-display.json");
writeFileSync(outPath, JSON.stringify(original, null, 2));
const injected = JSON.parse(readFileSync(outPath, "utf8"));
const result = validator.validate(injected);
console.log("manifest with display-attr tables:", result.verdict);
if (result.verdict !== "valid") {
  console.error(JSON.stringify(result.issues, null, 2));
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });
console.log(
  "P2-T031 publication smoke: PASS — Publication V1 unchanged; table display attrs ride the KDoc body",
);
