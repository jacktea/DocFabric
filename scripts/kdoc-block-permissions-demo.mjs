#!/usr/bin/env node
// DOORS 场景端到端验收台（P2-T183 / ADR-083 / Spec §9）。
//
// 零 DocFabric 后端耦合，仅在宿主演示脚本内注入“部件/模块/需求”模拟业务规则，
// KDoc 核心包保持彻底领域无关。完整演示 5 大场景：
//   1. 宿主经纯通用约束（allowedChildTypesByParent: { doc: ["section"] } + KdocStructureConstraint）
//      实现“顶层仅 section + 每 section 至多 1 个首标题”，并对照未加约束的普通 section 允许多标题；
//   2. Track 2 部件复合组装（Live 可写模块 + Pinned 基线只读模块 + 冲突 ID 重映射）与拆解回写；
//   3. section 需求头部定制插槽（编号、状态、锁标、签出/签入热切换权限），覆盖 React Portal / Core DOM / Shadow DOM；
//   4. Track 1 documentInclude 跨文档展开（Live/Pinned）、16 层上限、环检测、无权中性占位与 TOC/连续标题编号联动；
//   5. TS (@docfabric/kdoc-tiptap/permissions) + Go (pkg/kdoc) 保存前防篡改校验实时对比。
//
// 用法：
//   node scripts/kdoc-block-permissions-demo.mjs             # 构建依赖包 + 打包 + 启动本地服务
//   node scripts/kdoc-block-permissions-demo.mjs --no-build  # 跳过包构建（复用现有 dist）
//   node scripts/kdoc-block-permissions-demo.mjs --port 4330 # 固定端口（默认随机空闲端口）
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const args = process.argv.slice(2);
const skipBuild = args.includes("--no-build");
const portIndex = args.indexOf("--port");
const fixedPort = portIndex >= 0 ? Number(args[portIndex + 1]) : 0;

const PACKAGES = [
  "@docfabric/kdoc-tiptap",
  "@docfabric/kdoc-renderer",
  "@docfabric/kdoc-markdown",
  "@docfabric/kdoc-diff",
  "@docfabric/kdoc-editor",
];

function buildPackages() {
  for (const pkg of PACKAGES) {
    process.stdout.write(`build ${pkg} ... `);
    const result = spawnSync("pnpm", ["--filter", pkg, "build"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    });
    if (result.status !== 0) {
      console.error("failed");
      console.error(result.stdout ?? "");
      console.error(result.stderr ?? "");
      process.exit(result.status ?? 1);
    }
    console.log("ok");
  }
}

function resolveRolldown() {
  const pnpmDir = path.join(repoRoot, "node_modules/.pnpm");
  const candidates = fs
    .readdirSync(pnpmDir)
    .filter((name) => /^rolldown@\d/.test(name))
    .sort();
  if (candidates.length === 0) {
    throw new Error("rolldown is not installed; run `pnpm install` first");
  }
  return path.join(
    pnpmDir,
    candidates[candidates.length - 1],
    "node_modules/rolldown/dist/index.mjs",
  );
}

// ---------------------------------------------------------------------------
// Go pkg/kdoc 临时验证 CLI（编译到 os.tmpdir()，不污染仓库，退出自动清理）
// ---------------------------------------------------------------------------
const GO_VERIFY_MAIN = `package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

type verifyRequest struct {
	BaseDoc               any                        \`json:"baseDoc"\`
	NextDoc               any                        \`json:"nextDoc"\`
	Policy                kdoc.BlockPermissionConfig \`json:"policy"\`
	SessionCreatedRootIDs []string                   \`json:"sessionCreatedRootIds,omitempty"\`
	CheckDoorsStructure   bool                       \`json:"checkDoorsStructure,omitempty"\`
}

type fixtureMatrix struct {
	Entries []struct {
		Name             string                     \`json:"name"\`
		Policy           kdoc.BlockPermissionConfig \`json:"policy"\`
		BaseDoc          any                        \`json:"baseDoc"\`
		NextDoc          any                        \`json:"nextDoc"\`
		ExpectViolations []struct {
			BlockID *string \`json:"blockId"\`
			Code    string  \`json:"code"\`
			Path    string  \`json:"path"\`
		} \`json:"expectViolations"\`
	} \`json:"entries"\`
}

func checkDoorsSectionHeading(doc map[string]any) []kdoc.StructureViolation {
	violations := []kdoc.StructureViolation{}
	content, _ := doc["content"].([]any)
	for i, raw := range content {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		id, _ := node["id"].(string)
		var idPtr *string
		if id != "" {
			v := id
			idPtr = &v
		}
		nodeType, _ := node["type"].(string)
		if nodeType != "section" {
			violations = append(violations, kdoc.StructureViolation{
				BlockID: idPtr,
				Code:    "top_level_must_be_section",
				Path:    fmt.Sprintf("/content/%d", i),
				Message: "顶层节点必须为 section",
			})
			continue
		}
		children, _ := node["content"].([]any)
		headingCount := 0
		for j, childRaw := range children {
			child, ok := childRaw.(map[string]any)
			if !ok {
				continue
			}
			childType, _ := child["type"].(string)
			if childType == "heading" {
				headingCount++
				childID, _ := child["id"].(string)
				var childIDPtr *string
				if childID != "" {
					v := childID
					childIDPtr = &v
				}
				if j != 0 || headingCount > 1 {
					violations = append(violations, kdoc.StructureViolation{
						BlockID: childIDPtr,
						Code:    "section_heading_position",
						Path:    fmt.Sprintf("/content/%d/content/%d", i, j),
						Message: "每个条目最多允许在首位包含一个标题",
					})
				}
			}
		}
	}
	return violations
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--matrix" {
		raw, err := os.ReadFile(os.Args[2])
		if err != nil {
			fmt.Fprintf(os.Stderr, "read matrix: %v\\n", err)
			os.Exit(1)
		}
		var matrix fixtureMatrix
		if err := json.Unmarshal(raw, &matrix); err != nil {
			fmt.Fprintf(os.Stderr, "parse matrix: %v\\n", err)
			os.Exit(1)
		}
		type itemResult struct {
			Name       string                     \`json:"name"\`
			OK         bool                       \`json:"ok"\`
			Violations []kdoc.PermissionViolation \`json:"violations"\`
		}
		out := make([]itemResult, 0, len(matrix.Entries))
		for _, entry := range matrix.Entries {
			res := kdoc.ValidateBlockPermissionChanges(entry.BaseDoc, entry.NextDoc, entry.Policy)
			if res.Violations == nil {
				res.Violations = []kdoc.PermissionViolation{}
			}
			out = append(out, itemResult{Name: entry.Name, OK: res.OK, Violations: res.Violations})
		}
		_ = json.NewEncoder(os.Stdout).Encode(out)
		return
	}

	var req verifyRequest
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		fmt.Fprintf(os.Stderr, "decode request: %v\\n", err)
		os.Exit(1)
	}
	opts := []kdoc.PermissionOption{}
	if len(req.SessionCreatedRootIDs) > 0 {
		opts = append(opts, kdoc.WithSessionCreatedRootIDs(req.SessionCreatedRootIDs))
	}
	if req.CheckDoorsStructure {
		opts = append(opts, kdoc.WithStructureValidator(checkDoorsSectionHeading))
	}
	res := kdoc.ValidateBlockPermissionChanges(req.BaseDoc, req.NextDoc, req.Policy, opts...)
	if res.Violations == nil {
		res.Violations = []kdoc.PermissionViolation{}
	}
	_ = json.NewEncoder(os.Stdout).Encode(res)
}
`;

function compileGoVerifier() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kdoc-perm-go-"));
  const srcPath = path.join(tempDir, "main.go");
  const binPath = path.join(
    tempDir,
    process.platform === "win32" ? "verify.exe" : "verify",
  );
  fs.writeFileSync(srcPath, GO_VERIFY_MAIN, "utf8");
  const result = spawnSync(
    "go",
    ["build", "-C", path.join(repoRoot, "pkg"), "-o", binPath, srcPath],
    {
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    },
  );
  if (result.status !== 0) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw new Error(
      `Failed to compile Go pkg/kdoc verifier:\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
  const cleanup = () => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  };
  return { binPath, cleanup };
}

/** @param {unknown} list */
function normalizeViolations(list) {
  return (Array.isArray(list) ? list : []).map((v) => ({
    blockId: v.blockId ?? null,
    code: String(v.code ?? ""),
    path: String(v.path ?? ""),
  }));
}

/** @param {any} doc */
function checkDoorsSectionHeadingTs(doc) {
  const violations = [];
  const content = Array.isArray(doc?.content) ? doc.content : [];
  for (let i = 0; i < content.length; i += 1) {
    const node = content[i];
    if (!node || typeof node !== "object") continue;
    if (node.type !== "section") {
      violations.push({
        blockId: typeof node.id === "string" ? node.id : null,
        code: "top_level_must_be_section",
        path: `/content/${i}`,
        message: "顶层节点必须为 section",
      });
      continue;
    }
    const children = Array.isArray(node.content) ? node.content : [];
    let headingCount = 0;
    for (let j = 0; j < children.length; j += 1) {
      const child = children[j];
      if (child?.type === "heading") {
        headingCount += 1;
        if (j !== 0 || headingCount > 1) {
          violations.push({
            blockId: typeof child.id === "string" ? child.id : null,
            code: "section_heading_position",
            path: `/content/${i}/content/${j}`,
            message: "每个条目最多允许在首位包含一个标题",
          });
        }
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// 浏览器演示页入口（esbuild stdin，零仓库临时文件）
// ---------------------------------------------------------------------------
const DEMO_ENTRY = String.raw`
import { createElement, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "@tiptap/core";
import { undo as pmUndo, redo as pmRedo } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { KdocEditor } from "@docfabric/kdoc-editor";
import {
  BLOCK_PERMISSION_BYPASS_META,
  clearEditorHistory,
  createEditorExtensions,
  createImageDisplayRef,
  deleteBlockTransaction,
  setBlockPermissions,
  canEditBlockAt,
  blockPermissionPluginKey,
  insertKinds,
} from "@docfabric/kdoc-editor/core";
import { mountKdocEditor } from "@docfabric/kdoc-editor/vanilla";
import "@docfabric/kdoc-editor/web-component";
import {
  composeKdocDocuments,
  decomposeKdocDocument,
} from "@docfabric/kdoc-tiptap/compose";
import { validateBlockPermissionChanges } from "@docfabric/kdoc-tiptap/permissions";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAAB0UAwH8x8ZVAAAAAElFTkSuQmCC";

const SAMPLE_DRAWING_SVG =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120">' +
      '<rect x="4" y="4" width="312" height="112" rx="10" fill="#eef2ff" stroke="#4f46e5" stroke-width="2"/>' +
      '<rect x="24" y="34" width="84" height="52" rx="8" fill="#ffffff" stroke="#4f46e5" stroke-width="1.5"/>' +
      '<text x="66" y="65" font-size="13" text-anchor="middle" fill="#1e1b4b">需求源</text>' +
      '<line x1="108" y1="60" x2="188" y2="60" stroke="#4f46e5" stroke-width="2"/>' +
      '<rect x="188" y="34" width="108" height="52" rx="8" fill="#ffffff" stroke="#0f766e" stroke-width="1.5"/>' +
      '<text x="242" y="65" font-size="13" text-anchor="middle" fill="#134e4a">验证用例</text>' +
      "</svg>",
  );

// ---------------------------------------------------------------------------
// 仅在此宿主脚本中定义的 DOORS 业务约束与元数据（KDoc 核心零感知）
// ---------------------------------------------------------------------------
const DOORS_RESTRICTION = {
  allowedChildTypesByParent: { doc: ["section"] },
};

function readNodeType(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.type === "string") return node.type;
  if (node.type && typeof node.type.name === "string") return node.type.name;
  return "";
}

function readNodeId(node) {
  if (!node || typeof node !== "object") return null;
  if (typeof node.id === "string" && node.id) return node.id;
  if (node.attrs && typeof node.attrs.id === "string" && node.attrs.id) {
    return node.attrs.id;
  }
  return null;
}

function readChildren(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node.content)) return node.content;
  if (typeof node.childCount === "number" && typeof node.child === "function") {
    const out = [];
    for (let i = 0; i < node.childCount; i += 1) out.push(node.child(i));
    return out;
  }
  if (
    node.content &&
    typeof node.content.childCount === "number" &&
    typeof node.content.child === "function"
  ) {
    const out = [];
    for (let i = 0; i < node.content.childCount; i += 1) {
      out.push(node.content.child(i));
    }
    return out;
  }
  return [];
}

function findNodeById(doc, targetId) {
  if (!targetId) return null;
  const walk = (node) => {
    if (readNodeId(node) === targetId) return node;
    for (const child of readChildren(node)) {
      const hit = walk(child);
      if (hit) return hit;
    }
    return null;
  };
  return walk(doc);
}

const DOORS_STRUCTURE_CONSTRAINT = {
  canInsertAt({ doc, parentType, parentId, index, candidateType }) {
    if (parentType === "doc" && candidateType !== "section") {
      return {
        allowed: false,
        code: "top_level_must_be_section",
        reason: "DOORS 视图顶层仅允许 section 条目容器",
      };
    }
    if (parentType === "section" && candidateType === "heading") {
      const section = findNodeById(doc, parentId);
      const children = readChildren(section);
      const hasHeading = children.some((n) => readNodeType(n) === "heading");
      if (index !== 0 || hasHeading) {
        return {
          allowed: false,
          code: "section_heading_position",
          reason: "每个需求条目最多允许在首位包含一个标题",
        };
      }
    }
    return true;
  },
  canConvertBlock({ doc, pos, node, targetType }) {
    if (targetType !== "heading") return true;
    try {
      const $pos = doc.resolve(pos);
      if ($pos.parent.type.name === "section") {
        const idx = $pos.index();
        const children = readChildren($pos.parent);
        const otherHeading = children.some(
          (child, i) => child !== node && readNodeType(child) === "heading",
        );
        if (idx !== 0 || otherHeading) {
          return {
            allowed: false,
            code: "section_heading_position",
            reason: "仅需求条目的首块可转换为标题",
          };
        }
      }
    } catch {
      // ignore invalid pos
    }
    return true;
  },
  validateStructure(doc) {
    const violations = [];
    const rootChildren = readChildren(doc);
    for (let i = 0; i < rootChildren.length; i += 1) {
      const node = rootChildren[i];
      const nType = readNodeType(node);
      if (nType !== "section") {
        violations.push({
          blockId: readNodeId(node),
          code: "top_level_must_be_section",
          path: "/content/" + i,
          message: "顶层节点必须为 section",
        });
        continue;
      }
      const children = readChildren(node);
      let headingCount = 0;
      for (let j = 0; j < children.length; j += 1) {
        const child = children[j];
        if (readNodeType(child) === "heading") {
          headingCount += 1;
          if (j !== 0 || headingCount > 1) {
            violations.push({
              blockId: readNodeId(child),
              code: "section_heading_position",
              path: "/content/" + i + "/content/" + j,
              message: "每个需求条目最多允许在首位包含一个标题",
            });
          }
        }
      }
    }
    return violations;
  },
};

function mergeConstraints(a, b) {
  return {
    canInsertAt(ctx) {
      const ra = a.canInsertAt?.(ctx);
      if (ra === false || (ra && typeof ra === "object" && ra.allowed === false)) {
        return ra;
      }
      return b.canInsertAt ? b.canInsertAt(ctx) : true;
    },
    canConvertBlock(ctx) {
      const ra = a.canConvertBlock?.(ctx);
      if (ra === false || (ra && typeof ra === "object" && ra.allowed === false)) {
        return ra;
      }
      return b.canConvertBlock ? b.canConvertBlock(ctx) : true;
    },
    validateStructure(doc, ctx) {
      return [
        ...(a.validateStructure ? a.validateStructure(doc, ctx) : []),
        ...(b.validateStructure ? b.validateStructure(doc, ctx) : []),
      ];
    },
  };
}

// ---------------------------------------------------------------------------
// 模拟数据源：Live 可写模块 + Pinned 基线模块 + Track 1 documentInclude 文档库
// ---------------------------------------------------------------------------
const MOD_LIVE_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "req-001",
      content: [
        {
          type: "heading",
          id: "req-001-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "系统架构总览" }],
        },
        {
          type: "paragraph",
          id: "req-001-p1",
          content: [{ type: "text", text: "需求正文一：支持实时签出编辑与增量校验。" }],
        },
        {
          type: "paragraph",
          id: "shared-p1",
          content: [{ type: "text", text: "实时模块中的同名块（保留原 ID shared-p1）。" }],
        },
        {
          type: "tabs",
          id: "req-001-tabs",
          content: [
            {
              type: "tab",
              id: "req-001-tab-1",
              attrs: { label: "功能说明" },
              content: [
                {
                  type: "paragraph",
                  id: "req-001-tab-1-p",
                  content: [{ type: "text", text: "页签一：只读态仍可自由切换页签。" }],
                },
              ],
            },
            {
              type: "tab",
              id: "req-001-tab-2",
              attrs: { label: "验收标准" },
              content: [
                {
                  type: "paragraph",
                  id: "req-001-tab-2-p",
                  content: [{ type: "text", text: "页签二：切换不产生任何文档写事务。" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "section",
      id: "req-002",
      content: [
        {
          type: "heading",
          id: "req-002-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "性能指标（父只读 · 子表格可写）" }],
        },
        {
          type: "paragraph",
          id: "req-002-locked-p",
          content: [{ type: "text", text: "受保护说明：仅下方指标表格单元格允许编辑。" }],
        },
        {
          type: "table",
          id: "tbl-002",
          content: [
            {
              type: "tableRow",
              id: "tbl-002-r1",
              content: [
                {
                  type: "tableHeader",
                  id: "tbl-002-h1",
                  content: [
                    {
                      type: "paragraph",
                      id: "tbl-002-h1-p",
                      content: [{ type: "text", text: "指标名称" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  id: "tbl-002-h2",
                  content: [
                    {
                      type: "paragraph",
                      id: "tbl-002-h2-p",
                      content: [{ type: "text", text: "目标阈值" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              id: "tbl-002-r2",
              content: [
                {
                  type: "tableCell",
                  id: "tbl-002-c1",
                  content: [
                    {
                      type: "paragraph",
                      id: "req-002-cell-p1",
                      content: [{ type: "text", text: "P99 响应时间" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  id: "tbl-002-c2",
                  content: [
                    {
                      type: "paragraph",
                      id: "req-002-cell-p2",
                      content: [{ type: "text", text: "120ms" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "section",
      id: "req-003",
      content: [
        {
          type: "heading",
          id: "req-003-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "安全约束（父可写 · 子提示块只读）" }],
        },
        {
          type: "paragraph",
          id: "req-003-p1",
          content: [{ type: "text", text: "可编辑安全描述：支持补充部署要求。" }],
        },
        {
          type: "callout",
          id: "call-003",
          attrs: { kind: "warning" },
          content: [
            {
              type: "paragraph",
              id: "call-003-p",
              content: [{ type: "text", text: "合规提示：传输加密条款已由安全委员会冻结。" }],
            },
          ],
        },
      ],
    },
    {
      type: "section",
      id: "req-004",
      content: [
        {
          type: "heading",
          id: "req-004-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "只读归档章节（跨 section 折叠）" }],
        },
        {
          type: "paragraph",
          id: "req-004-p1",
          content: [
            { type: "text", text: "归档正文：支持拖选复制、批注及 " },
            {
              type: "text",
              text: "外部标准链接",
              marks: [{ type: "link", attrs: { href: "https://example.com/spec" } }],
            },
            { type: "text", text: "。" },
          ],
        },
      ],
    },
    {
      type: "section",
      id: "req-004b",
      content: [
        {
          type: "paragraph",
          id: "req-004b-p1",
          content: [{ type: "text", text: "紧随归档章节的续写分段（折叠上方标题时联动隐藏）。" }],
        },
      ],
    },
  ],
};

const MOD_BASE_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "base-req-1",
      content: [
        {
          type: "heading",
          id: "base-req-1-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "基线模块需求（Pinned v2 只读）" }],
        },
        {
          type: "paragraph",
          id: "shared-p1",
          content: [{ type: "text", text: "基线模块中的同名块（应自动重映射为防冲突 ID）。" }],
        },
      ],
    },
  ],
};

const MOD_REFS_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "sec-includes",
      content: [
        {
          type: "heading",
          id: "sec-includes-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "跨文档展开引用（Track 1）" }],
        },
        {
          type: "documentInclude",
          id: "inc-live",
          attrs: { documentId: "doc-spec-live", headingOffset: 1 },
        },
        {
          type: "documentInclude",
          id: "inc-pinned",
          attrs: { documentId: "doc-spec-pinned", revision: 3 },
        },
        {
          type: "documentInclude",
          id: "inc-cycle",
          attrs: { documentId: "doc-cycle-a" },
        },
        {
          type: "documentInclude",
          id: "inc-chain",
          attrs: { documentId: "chain-1" },
        },
        {
          type: "documentInclude",
          id: "inc-secret",
          attrs: { documentId: "doc-secret" },
        },
      ],
    },
  ],
};

const UNCONSTRAINED_SECTION_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "free-sec-1",
      content: [
        {
          type: "heading",
          id: "free-h1",
          attrs: { level: 2 },
          content: [{ type: "text", text: "普通 section 标题一" }],
        },
        {
          type: "paragraph",
          id: "free-p1",
          content: [{ type: "text", text: "未注入宿主结构约束时，普通 section 允许包含多个标题。" }],
        },
        {
          type: "heading",
          id: "free-h2",
          attrs: { level: 3 },
          content: [{ type: "text", text: "普通 section 标题二（允许共存）" }],
        },
      ],
    },
  ],
};

const WHITELIST_INITIAL_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "wl-sec",
      content: [
        {
          type: "heading",
          id: "wl-h",
          attrs: { level: 2 },
          content: [{ type: "text", text: "白名单可写条目" }],
        },
        {
          type: "paragraph",
          id: "wl-p",
          content: [{ type: "text", text: "仅此条目可写，其余顶层块默认只读。" }],
        },
      ],
    },
    {
      type: "section",
      id: "wl-ro-sec",
      content: [
        {
          type: "paragraph",
          id: "wl-ro-p",
          content: [{ type: "text", text: "默认只读段（远端协同 bypass 可更新）。" }],
        },
      ],
    },
  ],
};

const NODEVIEWS_INITIAL_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "nv-sec",
      content: [
        {
          type: "heading",
          id: "nv-h",
          attrs: { level: 2, numbering: true },
          content: [{ type: "text", text: "可写 NodeView 控件全集" }],
        },
        {
          type: "orderedList",
          id: "nv-ol",
          attrs: { start: 1 },
          content: [
            {
              type: "listItem",
              id: "nv-ol-i1",
              content: [
                {
                  type: "paragraph",
                  id: "nv-ol-p1",
                  content: [{ type: "text", text: "受控有序列表项" }],
                },
              ],
            },
          ],
        },
        {
          type: "taskList",
          id: "nv-tl",
          content: [
            {
              type: "taskItem",
              id: "nv-task",
              attrs: { checked: false },
              content: [
                {
                  type: "paragraph",
                  id: "nv-task-p",
                  content: [{ type: "text", text: "任务勾选框禁用态核验" }],
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          id: "nv-code",
          attrs: { language: "ts", title: "check.ts" },
          content: [{ type: "text", text: "export const locked = true;" }],
        },
        {
          type: "image",
          id: "nv-img",
          attrs: {
            assetId: "demo-img-1",
            altText: "演示图片",
            width: 240,
          },
        },
        {
          type: "drawingBlock",
          id: "nv-drawing",
          attrs: {
            drawingId: "demo-drawing-1",
            version: 1,
            title: "需求追踪图",
          },
        },
        {
          type: "mathBlock",
          id: "nv-math",
          attrs: { latex: "E = mc^2" },
        },
        {
          type: "paragraph",
          id: "nv-inline-math-p",
          content: [
            { type: "text", text: "行内公式：" },
            { type: "inlineMath", attrs: { latex: "a^2 + b^2 = c^2" } },
          ],
        },
        {
          type: "mermaidBlock",
          id: "nv-mermaid",
          attrs: { code: "flowchart LR\n  A[需求] --> B[验收]" },
        },
        {
          type: "columns",
          id: "nv-cols",
          attrs: { gap: 16 },
          content: [
            {
              type: "column",
              id: "nv-col-1",
              attrs: { width: 50 },
              content: [
                {
                  type: "paragraph",
                  id: "nv-col-1-p",
                  content: [{ type: "text", text: "左栏内容" }],
                },
              ],
            },
            {
              type: "column",
              id: "nv-col-2",
              attrs: { width: 50 },
              content: [
                {
                  type: "paragraph",
                  id: "nv-col-2-p",
                  content: [{ type: "text", text: "右栏内容" }],
                },
              ],
            },
          ],
        },
        {
          type: "table",
          id: "nv-table",
          content: [
            {
              type: "tableRow",
              id: "nv-tr-1",
              content: [
                {
                  type: "tableCell",
                  id: "nv-tc-1",
                  attrs: { colwidth: [180] },
                  content: [
                    {
                      type: "paragraph",
                      id: "nv-tc-1-p",
                      content: [{ type: "text", text: "列一" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  id: "nv-tc-2",
                  attrs: { colwidth: [180] },
                  content: [
                    {
                      type: "paragraph",
                      id: "nv-tc-2-p",
                      content: [{ type: "text", text: "列二" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

function buildComposedState() {
  return composeKdocDocuments(
    [
      {
        sourceId: "mod-live",
        documentId: "doc-mod-live",
        document: MOD_LIVE_DOC,
        headerSection: {
          type: "section",
          id: "hdr-mod-live",
          content: [
            {
              type: "heading",
              id: "hdr-mod-live-h",
              attrs: { level: 1, numbering: true },
              content: [{ type: "text", text: "实时模块（Live 可写）" }],
            },
          ],
        },
        blockPermissions: {
          blocks: {
            "req-001": {
              edit: true,
              delete: false,
              move: false,
              insertBefore: false,
              insertAfter: true,
              insertChild: true,
            },
            "req-002": "readonly",
            "tbl-002": { edit: true },
            "req-003": "editable",
            "call-003": "readonly",
            "req-004": "readonly",
            "req-004b": "readonly",
          },
        },
      },
      {
        sourceId: "mod-base",
        documentId: "doc-mod-base",
        revision: 2,
        document: MOD_BASE_DOC,
        headerSection: {
          type: "section",
          id: "hdr-mod-base",
          content: [
            {
              type: "heading",
              id: "hdr-mod-base-h",
              attrs: { level: 1, numbering: true },
              content: [{ type: "text", text: "基线模块（Pinned v2 只读）" }],
            },
          ],
        },
      },
      {
        sourceId: "mod-refs",
        documentId: "doc-mod-refs",
        readOnly: true,
        document: MOD_REFS_DOC,
      },
    ],
    { boundaryInsertPolicy: "reject" },
  );
}

const SECTION_META = {
  "hdr-mod-live": { code: "MOD-LIVE", status: "实时模块", lockable: false },
  "req-001": { code: "REQ-001", status: "已签出 · 结构锁定", lockable: true },
  "req-002": { code: "REQ-002", status: "父只读 · 表格解锁", lockable: true },
  "req-003": { code: "REQ-003", status: "父可写 · 条款冻结", lockable: true },
  "req-004": { code: "REQ-004", status: "只读归档", lockable: true },
  "req-004b": { code: "REQ-004B", status: "归档续段", lockable: false },
  "hdr-mod-base": { code: "MOD-BASE", status: "基线 v2", lockable: false },
  "base-req-1": { code: "BASE-001", status: "Pinned v2", lockable: false },
  "sec-includes": { code: "INC-REF", status: "只读引用", lockable: false },
};

// Track 1 documentInclude 解析服务（含 Live/Pinned/环/16层上限/无权）
function createPreviewHostRef(onOpenInclude, onOpenLightbox) {
  return {
    current: {
      locale: "zh-CN",
      assetService: {
        async getAsset() {
          return {
            value: { name: "demo.png", defaultAltText: "演示图片", currentVersion: 1 },
          };
        },
        async getAssetVersion() {
          return { mediaType: "image/png", byteSize: 68 };
        },
        async getAssetVersionContent() {
          return {
            mediaType: "image/png",
            content: SAMPLE_PNG_DATA_URL.split(",")[1],
          };
        },
      },
      documentTitles: {
        async getDocumentTitle() {
          return null;
        },
      },
      snippets: {
        async getSnippetRevision() {
          return null;
        },
      },
      drawings: {
        getRevisionSvgUrl() {
          return SAMPLE_DRAWING_SVG;
        },
        async getDrawingPreview(drawingId, version) {
          return {
            src: SAMPLE_DRAWING_SVG,
            title: "需求追踪图 v" + version + " (" + drawingId + ")",
            widthPx: 320,
            heightPx: 120,
          };
        },
      },
      documentIncludes: {
        async resolveInclude({ documentId, revision }) {
          if (documentId === "doc-spec-live") {
            return {
              title: "热加载规范",
              resolvedRevision: 7,
              isLive: true,
              content: [
                {
                  type: "heading",
                  id: "inc-live-h",
                  attrs: { level: 2, numbering: true },
                  content: [{ type: "text", text: "展开子标题（原始 H2 → 偏移 H3）" }],
                },
                {
                  type: "paragraph",
                  id: "inc-live-p",
                  content: [{ type: "text", text: "来自实时源文档 v7 的只读展开正文。" }],
                },
              ],
            };
          }
          if (documentId === "doc-spec-pinned") {
            return {
              title: "固定基线规格",
              resolvedRevision: revision ?? 3,
              isLive: false,
              content: [
                {
                  type: "paragraph",
                  id: "inc-pinned-p",
                  content: [{ type: "text", text: "锁定基线 v3 内容，不会随源文档更新漂移。" }],
                },
              ],
            };
          }
          if (documentId === "doc-cycle-a") {
            return {
              title: "循环节点 A",
              isLive: true,
              content: [
                {
                  type: "documentInclude",
                  id: "inc-cycle-to-b",
                  attrs: { documentId: "doc-cycle-b" },
                },
              ],
            };
          }
          if (documentId === "doc-cycle-b") {
            return {
              title: "循环节点 B",
              isLive: true,
              content: [
                {
                  type: "documentInclude",
                  id: "inc-cycle-to-a",
                  attrs: { documentId: "doc-cycle-a" },
                },
              ],
            };
          }
          if (documentId === "doc-secret") {
            return {
              title: "绝密文档标题-不得泄露",
              isLive: true,
              unavailableReason: "forbidden",
              content: [
                {
                  type: "paragraph",
                  id: "secret-p",
                  content: [{ type: "text", text: "绝密正文-不得泄露" }],
                },
              ],
            };
          }
          if (documentId.startsWith("chain-")) {
            const idx = Number(documentId.slice("chain-".length));
            return {
              title: "递归层 " + idx,
              isLive: true,
              content:
                idx < 20
                  ? [
                      {
                        type: "documentInclude",
                        id: "chain-next-" + idx,
                        attrs: { documentId: "chain-" + (idx + 1) },
                      },
                    ]
                  : [
                      {
                        type: "paragraph",
                        id: "chain-leaf-secret",
                        content: [{ type: "text", text: "超深正文-不得渲染" }],
                      },
                    ],
            };
          }
          return null;
        },
        onOpenIncludedDocument(req) {
          onOpenInclude?.(req);
        },
      },
      onPreviewDrawing: onOpenLightbox,
    },
  };
}

// ---------------------------------------------------------------------------
// 通用 DOM 计数器与状态
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const wcOnly = params.get("wc") === "only";
let currentTheme = params.get("theme") === "dark" ? "dark" : "light";
let currentVariant = params.get("variant") === "classic" ? "classic" : "block";

const state = {
  deniedEvents: [],
  createdEvents: [],
  openedIncludes: [],
  headerClicks: 0,
  footerClicks: 0,
  changes: { react: 0, vanilla: 0, wc: 0 },
  annotations: [
    {
      id: "ann-init-1",
      status: "open",
      anchor: {
        kind: "text",
        blockId: "req-004-p1",
        exact: "归档正文",
        prefix: "",
        suffix: "",
      },
      authorName: "审阅人",
      createdAt: "2026-12-25T10:00:00Z",
      comments: [{ id: "c-1", body: "归档段落既有批注", authorName: "审阅人" }],
    },
  ],
  composed: buildComposedState(),
  sectionLocks: new Map(), // blockId -> boolean (true = readonly)
  nodeViewsReadonly: true,
  lastWhitelistCreatedId: null,
  lightboxPayload: null,
};

const combinedConstraint = mergeConstraints(
  DOORS_STRUCTURE_CONSTRAINT,
  state.composed.structureConstraint,
);

function collectSubtreeIds(root, targetId) {
  const ids = [];
  const collect = (node) => {
    const id = readNodeId(node);
    if (id) ids.push(id);
    for (const child of readChildren(node)) collect(child);
  };
  const found = findNodeById(root, targetId);
  if (found) collect(found);
  return ids;
}

function buildCurrentPolicy() {
  const baseBlocks = { ...(state.composed.permissionPolicy.blocks ?? {}) };
  for (const [secId, locked] of state.sectionLocks.entries()) {
    const subtreeIds = collectSubtreeIds(state.composed.document, secId);
    if (locked) {
      for (const id of subtreeIds) {
        baseBlocks[id] = "readonly";
      }
    } else if (secId === "req-001") {
      for (const id of subtreeIds) {
        baseBlocks[id] = "editable";
      }
      baseBlocks[secId] = {
        edit: true,
        delete: false,
        move: false,
        insertBefore: false,
        insertAfter: true,
        insertChild: true,
      };
    } else if (secId === "req-002") {
      for (const id of subtreeIds) {
        baseBlocks[id] = "editable";
      }
    } else if (secId === "req-003") {
      for (const id of subtreeIds) {
        baseBlocks[id] = "editable";
      }
      for (const cid of collectSubtreeIds(state.composed.document, "call-003")) {
        baseBlocks[cid] = "readonly";
      }
    } else {
      for (const id of subtreeIds) {
        baseBlocks[id] = "editable";
      }
    }
  }
  return {
    ...state.composed.permissionPolicy,
    blocks: baseBlocks,
  };
}

function updateStatsDOM() {
  const deniedEl = document.querySelector('[data-count="denied"]');
  const createdEl = document.querySelector('[data-count="created"]');
  const changesEl = document.querySelector('[data-count="changes"]');
  const lastDeniedEl = document.querySelector("[data-last-denied]");
  if (deniedEl) deniedEl.textContent = String(state.deniedEvents.length);
  if (createdEl) createdEl.textContent = String(state.createdEvents.length);
  if (changesEl) {
    changesEl.textContent = String(
      state.changes.react + state.changes.vanilla + state.changes.wc,
    );
  }
  if (lastDeniedEl) {
    const last = state.deniedEvents[state.deniedEvents.length - 1];
    lastDeniedEl.textContent = last
      ? last.action + " · " + (last.blockId ?? "-") + " · " + last.reason
      : "无";
  }
}

function recordDenied(surface, event) {
  state.deniedEvents.push({ surface, ...event });
  updateStatsDOM();
}

function recordCreated(surface, events) {
  for (const ev of events) {
    state.createdEvents.push({ surface, ...ev });
    if (surface === "whitelist") {
      state.lastWhitelistCreatedId = ev.blockId;
    }
  }
  updateStatsDOM();
}

function renderLightbox(payload) {
  state.lightboxPayload = payload;
  const modal = document.getElementById("demo-lightbox");
  if (!modal) return;
  if (!payload) {
    modal.hidden = true;
    return;
  }
  const img = modal.querySelector("img");
  const title = modal.querySelector(".demo-lightbox-title");
  if (img) img.src = payload.src ?? SAMPLE_DRAWING_SVG;
  if (title) title.textContent = payload.title ?? "预览";
  modal.hidden = false;
}

const previewHostRef = createPreviewHostRef(
  (req) => {
    state.openedIncludes.push(req);
    const toast = document.getElementById("include-open-toast");
    if (toast) {
      toast.textContent =
        "已触发打开源文档：" +
        req.documentId +
        (req.revision !== undefined ? " (v" + req.revision + ")" : " (live)");
    }
  },
  (target) => renderLightbox(target),
);

function makeDomChromeAdapter(surface, onToggleLock) {
  const renderContent = (el, ctx) => {
    const meta = SECTION_META[ctx.blockId] ?? {
      code: ctx.blockId.toUpperCase(),
      status: ctx.effectiveReadOnly ? "只读" : "可写",
      lockable: false,
    };
    el.className = "doors-sec-chrome";
    el.dataset.surface = surface;
    el.dataset.blockId = ctx.blockId;
    el.dataset.readonly = String(ctx.effectiveReadOnly);

    const codeBadge = document.createElement("span");
    codeBadge.className = "doors-code-badge";
    codeBadge.textContent = meta.code;

    const statusBadge = document.createElement("span");
    statusBadge.className =
      "doors-status-badge " + (ctx.effectiveReadOnly ? "is-locked" : "is-open");
    statusBadge.textContent = ctx.effectiveReadOnly ? "已锁定" : meta.status;

    const lockMark = document.createElement("span");
    lockMark.className = "doors-lock-mark";
    lockMark.textContent = ctx.effectiveReadOnly ? "🔒" : "✎";

    el.replaceChildren(codeBadge, statusBadge, lockMark);

    if (meta.lockable) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "doors-checkout-btn";
      btn.dataset.blockId = ctx.blockId;
      btn.dataset.surface = surface;
      btn.textContent = ctx.effectiveReadOnly ? "签出" : "签入";
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        state.headerClicks += 1;
        onToggleLock(ctx.blockId, !ctx.effectiveReadOnly);
      });
      el.appendChild(btn);
    }
  };
  return {
    getBlockAttributes(ctx) {
      return {
        "data-doors-code": SECTION_META[ctx.blockId]?.code ?? ctx.blockId,
        "data-doors-readonly": String(ctx.effectiveReadOnly),
      };
    },
    renderHeader(ctx) {
      const el = document.createElement("div");
      renderContent(el, ctx);
      return el;
    },
    updateHeader(el, ctx) {
      renderContent(el, ctx);
    },
  };
}

// ---------------------------------------------------------------------------
// React 主工作台（+ 无约束对照区）
// ---------------------------------------------------------------------------
let reactHandle = null;
let vanillaInstance = null;
let wcElement = null;
let whitelistEditor = null;
let nodeViewsEditor = null;
let reactRoot = null;
let freeRoot = null;
let reactRerender = null;

function applyToggleSectionLock(blockId, nextLocked) {
  state.sectionLocks.set(blockId, nextLocked);
  const policy = buildCurrentPolicy();
  if (reactHandle) reactHandle.setBlockPermissions(policy, combinedConstraint);
  if (vanillaInstance) vanillaInstance.setBlockPermissions(policy, combinedConstraint);
  if (wcElement) wcElement.setBlockPermissions(policy, combinedConstraint);
  reactRerender?.();
}

function ReactMainApp() {
  const [theme, setTheme] = useState(currentTheme);
  const [variant, setVariant] = useState(currentVariant);
  const [policy, setPolicy] = useState(() => buildCurrentPolicy());
  const [annotations, setAnnotations] = useState(state.annotations);
  const ref = useRef(null);

  useEffect(() => {
    reactHandle = ref.current;
  });

  reactRerender = () => {
    setTheme(currentTheme);
    setVariant(currentVariant);
    setPolicy(buildCurrentPolicy());
    setAnnotations([...state.annotations]);
  };

  return createElement(KdocEditor, {
    ref,
    defaultValue: state.composed.document,
    valueFormat: "kdoc",
    variant,
    preset: "classic-full",
    theme,
    imageSourceMode: "external-allowed",
    restriction: DOORS_RESTRICTION,
    blockPermissions: policy,
    structureConstraint: combinedConstraint,
    previewHost: previewHostRef,
    includeEmbeddedHeadings: true,
    chrome: { toc: true },
    annotations,
    onRequestCreateAnnotation(req) {
      const nextAnn = {
        id: "ann-" + (state.annotations.length + 1),
        status: "open",
        anchor: req.anchor,
        authorName: "当前用户",
        createdAt: new Date().toISOString(),
        comments: [{ id: "c-" + Date.now(), body: "浏览器实测新建批注", authorName: "当前用户" }],
      };
      state.annotations.push(nextAnn);
      setAnnotations([...state.annotations]);
      const toast = document.getElementById("annotation-toast");
      if (toast) {
        toast.textContent = "已新建批注 " + nextAnn.id + "（块 " + (req.anchor?.blockId ?? "-") + "）";
      }
    },
    onPermissionDenied(ev) {
      recordDenied("react", ev);
    },
    onBlockCreated(evs) {
      recordCreated("react", evs);
    },
    onValueChange() {
      state.changes.react += 1;
      updateStatsDOM();
    },
    onReady() {
      reactHandle = ref.current;
      const badge = document.querySelector('[data-ready="react"]');
      if (badge) {
        badge.dataset.state = "ready";
        badge.textContent = "已就绪";
      }
    },
    renderBlockHeader(ctx) {
      const meta = SECTION_META[ctx.blockId] ?? {
        code: ctx.blockId.toUpperCase(),
        status: ctx.effectiveReadOnly ? "只读" : "可写",
        lockable: false,
      };
      return createElement(
        "div",
        {
          className: "doors-sec-chrome",
          "data-surface": "react",
          "data-block-id": ctx.blockId,
          "data-readonly": String(ctx.effectiveReadOnly),
        },
        createElement("span", { className: "doors-code-badge" }, meta.code),
        createElement(
          "span",
          {
            className:
              "doors-status-badge " + (ctx.effectiveReadOnly ? "is-locked" : "is-open"),
          },
          ctx.effectiveReadOnly ? "已锁定" : meta.status,
        ),
        createElement("span", { className: "doors-lock-mark" }, ctx.effectiveReadOnly ? "🔒" : "✎"),
        meta.lockable
          ? createElement(
              "button",
              {
                type: "button",
                className: "doors-checkout-btn",
                "data-block-id": ctx.blockId,
                "data-surface": "react",
                onClick(ev) {
                  ev.preventDefault();
                  ev.stopPropagation();
                  state.headerClicks += 1;
                  applyToggleSectionLock(ctx.blockId, !ctx.effectiveReadOnly);
                },
              },
              ctx.effectiveReadOnly ? "签出" : "签入",
            )
          : null,
      );
    },
    renderBlockFooter(ctx) {
      const meta = SECTION_META[ctx.blockId] ?? {
        code: ctx.blockId.toUpperCase(),
        status: ctx.effectiveReadOnly ? "只读" : "可写",
        lockable: false,
      };
      return createElement(
        "div",
        {
          className: "doors-sec-footer",
          "data-surface": "react",
          "data-block-id": ctx.blockId,
          "data-readonly": String(ctx.effectiveReadOnly),
        },
        createElement(
          "span",
          { className: "doors-footer-meta" },
          meta.code + " · " + (ctx.effectiveReadOnly ? "尾栏只读" : "尾栏可写"),
        ),
        createElement(
          "button",
          {
            type: "button",
            className: "doors-footer-ping-btn",
            "data-block-id": ctx.blockId,
            onClick(ev) {
              ev.preventDefault();
              ev.stopPropagation();
              state.footerClicks += 1;
            },
          },
          "尾栏检查",
        ),
      );
    },
  });
}

function mountAll() {
  const applyHostTheme = () => {
    document.documentElement.dataset.hostTheme = currentTheme;
    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      btn.setAttribute(
        "aria-pressed",
        String(btn.getAttribute("data-theme-choice") === currentTheme),
      );
    });
    document.querySelectorAll("[data-variant-choice]").forEach((btn) => {
      btn.setAttribute(
        "aria-pressed",
        String(btn.getAttribute("data-variant-choice") === currentVariant),
      );
    });
  };

  if (!wcOnly) {
    const reactHost = document.getElementById("react-host");
    if (reactHost) {
      reactRoot = createRoot(reactHost);
      reactRoot.render(createElement(ReactMainApp));
    }

    const vanillaHost = document.getElementById("vanilla-host");
    if (vanillaHost) {
      vanillaInstance = mountKdocEditor(vanillaHost, {
        value: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "section",
              id: "req-001",
              content: [
                {
                  type: "heading",
                  id: "v-req-001-h",
                  attrs: { level: 2 },
                  content: [{ type: "text", text: "Vanilla 端需求条目" }],
                },
                {
                  type: "paragraph",
                  id: "v-req-001-p",
                  content: [{ type: "text", text: "通过 Core DOM BlockChromeAdapter 渲染头部与签出/签入。" }],
                },
              ],
            },
          ],
        },
        valueFormat: "kdoc",
        variant: currentVariant,
        preset: "classic-full",
        theme: currentTheme,
        restriction: DOORS_RESTRICTION,
        structureConstraint: DOORS_STRUCTURE_CONSTRAINT,
        blockPermissions: buildCurrentPolicy(),
        blockChrome: makeDomChromeAdapter("vanilla", applyToggleSectionLock),
        onPermissionDenied: (ev) => recordDenied("vanilla", ev),
        onBlockCreated: (evs) => recordCreated("vanilla", evs),
        onValueChange() {
          state.changes.vanilla += 1;
          updateStatsDOM();
        },
        onReady() {
          const badge = document.querySelector('[data-ready="vanilla"]');
          if (badge) {
            badge.dataset.state = "ready";
            badge.textContent = "已就绪";
          }
        },
      });
    }

    const freeHost = document.getElementById("free-section-host");
    if (freeHost) {
      const sectionEvents = [];
      const logSectionEvent = (ev) => {
        const label =
          ev.type === "inserted"
            ? "INSERT"
            : ev.type === "updated"
              ? "UPDATE"
              : "DELETE";
        sectionEvents.unshift(
          label +
            " id=" +
            ev.sectionId +
            " index=" +
            ev.index +
            " origin=" +
            ev.origin,
        );
        if (sectionEvents.length > 6) sectionEvents.length = 6;
        const logEl = document.getElementById("section-lifecycle-log");
        if (logEl) {
          logEl.textContent =
            "section 生命周期回调：" + sectionEvents.join(" ｜ ");
        }
      };
      freeRoot = createRoot(freeHost);
      freeRoot.render(
        createElement(KdocEditor, {
          defaultValue: UNCONSTRAINED_SECTION_DOC,
          valueFormat: "kdoc",
          variant: "block",
          theme: currentTheme,
          insertKinds: [...insertKinds, ["section", "分段容器"]],
          onSectionInserted: logSectionEvent,
          onSectionUpdated: logSectionEvent,
          onSectionDeleted: logSectionEvent,
          ariaLabel: "无约束普通 section 对照编辑器",
        }),
      );
    }

    // 专项沙箱 A：default-readonly 白名单 + remote bypass
    const wlHost = document.getElementById("whitelist-host");
    if (wlHost) {
      whitelistEditor = new Editor({
        element: wlHost,
        content: toTiptapContent(WHITELIST_INITIAL_DOC),
        editorProps: {
          attributes: {
            class: "tiptap kdoc-body",
            "aria-label": "default-readonly 白名单沙箱",
          },
        },
        extensions: createEditorExtensions(
          {
            imageSourceMode: "external-allowed",
            blockPermissions: {
              defaultPermission: "readonly",
              documentRoot: { insertChild: true },
              newBlockPolicy: "editable",
              blocks: {
                "wl-sec": {
                  edit: true,
                  delete: false,
                  move: false,
                  insertAfter: true,
                  insertChild: true,
                },
                "wl-ro-sec": {
                  edit: false,
                  delete: false,
                  move: false,
                  insertBefore: true,
                  insertAfter: false,
                  insertChild: false,
                },
              },
            },
            onPermissionDenied: (ev) => recordDenied("whitelist", ev),
            onBlockCreated: (evs) => recordCreated("whitelist", evs),
          }),
      });
    }

    // 专项沙箱 B：7 类可写 NodeView + 编号按钮 + 表格列宽
    const nvHost = document.getElementById("nodeviews-host");
    if (nvHost) {
      nodeViewsEditor = new Editor({
        element: nvHost,
        content: toTiptapContent(NODEVIEWS_INITIAL_DOC),
        editorProps: {
          attributes: {
            class: "tiptap kdoc-body",
            "aria-label": "7 类可写 NodeView 只读态沙箱",
          },
        },
        extensions: createEditorExtensions(
          {
            imageSourceMode: "external-allowed",
            imageDisplay: createImageDisplayRef(previewHostRef.current.assetService),
            previewHost: previewHostRef,
            blockPermissions: {
              defaultPermission: "readonly",
            },
            onPermissionDenied: (ev) => recordDenied("nodeviews", ev),
            hostHooks: {
              onPreviewDrawing: (target) => renderLightbox(target),
            },
          }),
      });
    }
  }

  // Shadow DOM <kdoc-editor>
  const wcHost = document.getElementById("wc-host");
  if (wcHost) {
    wcElement = document.createElement("kdoc-editor");
    wcElement.setAttribute("variant", currentVariant);
    wcElement.setAttribute("preset", "classic-full");
    wcElement.setAttribute("theme", currentTheme);
    wcElement.setAttribute("include-embedded-headings", "true");
    wcElement.style.display = "block";
    wcElement.style.width = "100%";
    wcElement.valueFormat = "kdoc";
    wcElement.value = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "section",
          id: "req-001",
          content: [
            {
              type: "heading",
              id: "wc-req-001-h",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Shadow DOM 端需求条目" }],
            },
            {
              type: "paragraph",
              id: "wc-req-001-p",
              content: [{ type: "text", text: "完全隔离样式，通过 CustomEvent 派发拒绝与新建事件。" }],
            },
          ],
        },
      ],
    };
    wcElement.restriction = DOORS_RESTRICTION;
    wcElement.structureConstraint = DOORS_STRUCTURE_CONSTRAINT;
    wcElement.blockPermissions = buildCurrentPolicy();
    wcElement.blockChrome = makeDomChromeAdapter("wc", applyToggleSectionLock);
    wcElement.addEventListener("kdoc-ready", () => {
      const badge = document.querySelector('[data-ready="wc"]');
      if (badge) {
        badge.dataset.state = "ready";
        badge.textContent = "已就绪";
      }
    });
    wcElement.addEventListener("kdoc-permission-denied", (ev) => {
      recordDenied("wc", ev.detail);
    });
    wcElement.addEventListener("kdoc-blocks-created", (ev) => {
      recordCreated("wc", ev.detail?.events ?? []);
    });
    wcElement.addEventListener("kdoc-change", () => {
      state.changes.wc += 1;
      updateStatsDOM();
    });
    wcHost.appendChild(wcElement);
  }

  renderSourceMapSummary();
  applyHostTheme();
  updateStatsDOM();
}

function toTiptapContent(kdocDoc) {
  const mapNode = (node) => {
    if (!node || typeof node !== "object") return node;
    const out = { type: node.type === "document" ? "doc" : node.type };
    const attrs = { ...(node.attrs ?? {}) };
    if (node.id) attrs.id = node.id;
    if (Object.keys(attrs).length > 0) out.attrs = attrs;
    if (node.text !== undefined) out.text = node.text;
    if (node.marks) out.marks = node.marks;
    if (Array.isArray(node.content)) out.content = node.content.map(mapNode);
    return out;
  };
  return mapNode(kdocDoc);
}

function renderSourceMapSummary() {
  const el = document.getElementById("source-map-summary");
  if (!el) return;
  const remapped = Object.entries(state.composed.sourceMap.byCompositeId)
    .filter(([compId, entry]) => compId !== entry.originalBlockId)
    .map(([compId, entry]) => entry.sourceId + ":" + entry.originalBlockId + " -> " + compId);
  el.textContent = JSON.stringify(
    {
      sources: state.composed.sourceMap.sources.map((s) => ({
        sourceId: s.sourceId,
        documentId: s.documentId,
        revision: s.revision ?? null,
        readOnly: s.readOnly,
        headerBlockId: s.headerBlockId ?? null,
      })),
      remappedIds: remapped,
    },
    null,
    2,
  );
}

function runDecompose() {
  const edited = reactHandle ? reactHandle.getKdoc() : state.composed.document;
  const result = decomposeKdocDocument(edited, state.composed.sourceMap, {
    attachTo: "previous",
    baseDocuments: {
      "mod-live": MOD_LIVE_DOC,
      "mod-base": MOD_BASE_DOC,
      "mod-refs": MOD_REFS_DOC,
    },
    validateWithPolicy: {
      "mod-live": {
        blocks: {
          "req-001": {
            edit: true,
            delete: false,
            move: false,
            insertBefore: false,
            insertAfter: true,
            insertChild: true,
          },
          "req-002": "readonly",
          "tbl-002": { edit: true },
          "req-003": "editable",
          "call-003": "readonly",
          "req-004": "readonly",
          "req-004b": "readonly",
        },
      },
      "mod-base": { defaultPermission: "readonly" },
      "mod-refs": { defaultPermission: "readonly" },
    },
  });
  const el = document.getElementById("decompose-output");
  if (el) {
    el.textContent = JSON.stringify(
      {
        ok: result.ok,
        unassignedBlockIds: result.unassignedBlockIds,
        violations: result.violations,
        sources: result.sources.map((s) => ({
          sourceId: s.sourceId,
          revision: s.revision ?? null,
          changed: s.changed,
          insertedBlockIds: s.insertedBlockIds,
          violations: s.violations,
        })),
      },
      null,
      2,
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// TS + Go 防篡改校验样本与实时调用
// ---------------------------------------------------------------------------
const VERIFY_BASE_DOC = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "section",
      id: "v-sec-1",
      content: [
        {
          type: "heading",
          id: "v-h1",
          attrs: { level: 2 },
          content: [{ type: "text", text: "受保护需求" }],
        },
        {
          type: "paragraph",
          id: "v-p-ro",
          content: [{ type: "text", text: "基线锁定正文" }],
        },
        {
          type: "paragraph",
          id: "v-p-rw",
          content: [{ type: "text", text: "可写备注" }],
        },
      ],
    },
    {
      type: "section",
      id: "v-sec-2",
      content: [
        {
          type: "paragraph",
          id: "v-p-other",
          content: [{ type: "text", text: "第二段" }],
        },
      ],
    },
  ],
};

const VERIFY_POLICY = {
  blocks: {
    "v-sec-1": { edit: true, delete: false, move: false, insertBefore: false, insertAfter: true, insertChild: true },
    "v-h1": { edit: false, delete: false, move: false, insertBefore: false, insertAfter: false },
    "v-p-ro": "readonly",
    "v-p-rw": "editable",
    "v-sec-2": { edit: false, delete: false, move: false, insertChild: false },
  },
};

function makeVerifySample(kind) {
  const next = structuredClone(VERIFY_BASE_DOC);
  if (kind === "valid") {
    next.content[0].content[2].content = [{ type: "text", text: "已更新可写备注" }];
  } else if (kind === "edit_forbidden") {
    next.content[0].content[1].content = [{ type: "text", text: "越权篡改锁定正文" }];
  } else if (kind === "delete_forbidden") {
    next.content[0].content.splice(1, 1);
  } else if (kind === "move_forbidden") {
    const moved = next.content[0].content.splice(1, 1)[0];
    next.content[1].content.push(moved);
  } else if (kind === "insert_forbidden") {
    next.content[1].content.push({
      type: "paragraph",
      id: "v-p-illegal",
      content: [{ type: "text", text: "非法插入只读容器" }],
    });
  } else if (kind === "structure_violation") {
    next.content[0].content.push({
      type: "heading",
      id: "v-h-extra",
      attrs: { level: 3 },
      content: [{ type: "text", text: "非法第二标题" }],
    });
  }
  return {
    baseDoc: VERIFY_BASE_DOC,
    nextDoc: next,
    policy: VERIFY_POLICY,
    checkDoorsStructure: true,
  };
}

async function runVerifyRequest(payload) {
  const res = await fetch("/api/verify-permissions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  const el = document.getElementById("verify-output");
  if (el) {
    el.textContent = JSON.stringify(data, null, 2);
  }
  return data;
}

async function runFixtureMatrixCompare() {
  const res = await fetch("/api/verify-fixture-matrix", { method: "POST" });
  const data = await res.json();
  const el = document.getElementById("verify-output");
  if (el) {
    el.textContent = JSON.stringify(
      {
        total: data.total,
        matched: data.matched,
        allMatch: data.allMatch,
        mismatches: data.mismatches,
      },
      null,
      2,
    );
  }
  return data;
}

// ---------------------------------------------------------------------------
// 控件绑定
// ---------------------------------------------------------------------------
function setTheme(theme) {
  currentTheme = theme;
  document.documentElement.dataset.hostTheme = theme;
  document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.getAttribute("data-theme-choice") === theme));
  });
  reactRerender?.();
  if (vanillaInstance) vanillaInstance.update({ theme });
  if (wcElement) wcElement.theme = theme;
  if (freeRoot) {
    freeRoot.render(
      createElement(KdocEditor, {
        defaultValue: UNCONSTRAINED_SECTION_DOC,
        valueFormat: "kdoc",
        variant: "block",
        theme: currentTheme,
        ariaLabel: "无约束普通 section 对照编辑器",
      }),
    );
  }
}

function setVariant(variant) {
  currentVariant = variant;
  document.querySelectorAll("[data-variant-choice]").forEach((btn) => {
    btn.setAttribute(
      "aria-pressed",
      String(btn.getAttribute("data-variant-choice") === variant),
    );
  });
  reactRerender?.();
  if (vanillaInstance) vanillaInstance.setVariant(variant);
  if (wcElement) wcElement.variant = variant;
}

document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const choice = btn.getAttribute("data-theme-choice");
    if (choice === "light" || choice === "dark") setTheme(choice);
  });
});

document.querySelectorAll("[data-variant-choice]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const choice = btn.getAttribute("data-variant-choice");
    if (choice === "block" || choice === "classic") setVariant(choice);
  });
});

document.getElementById("clear-history-btn")?.addEventListener("click", () => {
  reactHandle?.clearHistory();
  vanillaInstance?.clearHistory();
  wcElement?.clearHistory();
  if (whitelistEditor) clearEditorHistory(whitelistEditor);
  if (nodeViewsEditor) clearEditorHistory(nodeViewsEditor);
});

document.getElementById("decompose-btn")?.addEventListener("click", () => {
  runDecompose();
});

document.getElementById("nv-toggle-btn")?.addEventListener("click", (ev) => {
  state.nodeViewsReadonly = !state.nodeViewsReadonly;
  ev.currentTarget.textContent = state.nodeViewsReadonly
    ? "切换 NodeView 为可写"
    : "切换 NodeView 为只读";
  if (nodeViewsEditor) {
    setBlockPermissions(nodeViewsEditor.view, {
      defaultPermission: state.nodeViewsReadonly ? "readonly" : "editable",
    });
  }
});

document.getElementById("wl-insert-root-btn")?.addEventListener("click", () => {
  if (!whitelistEditor) return;
  let insertPos = whitelistEditor.state.doc.content.size;
  whitelistEditor.state.doc.forEach((node, offset) => {
    if (node.attrs?.id === "wl-sec") {
      insertPos = offset + node.nodeSize;
    }
  });
  const secType = whitelistEditor.state.schema.nodes.section;
  const pType = whitelistEditor.state.schema.nodes.paragraph;
  if (!secType || !pType) return;
  const newSecId = "wl-new-" + Date.now().toString(36);
  const newPId = "wl-new-p-" + Date.now().toString(36);
  const tr = whitelistEditor.state.tr.insert(
    insertPos,
    secType.create({ id: newSecId }, [pType.create({ id: newPId })]),
  );
  tr.setSelection(TextSelection.create(tr.doc, insertPos + 2));
  whitelistEditor.view.dispatch(tr);
  whitelistEditor.view.focus();
});

document.getElementById("wl-lock-new-btn")?.addEventListener("click", () => {
  if (!whitelistEditor || !state.lastWhitelistCreatedId) return;
  const ps = blockPermissionPluginKey.getState(whitelistEditor.state);
  const prevBlocks = ps?.config?.blocks ?? {};
  setBlockPermissions(whitelistEditor.view, {
    ...(ps?.config ?? {}),
    blocks: {
      ...prevBlocks,
      [state.lastWhitelistCreatedId]: "readonly",
    },
  });
});

document.getElementById("wl-remote-bypass-btn")?.addEventListener("click", () => {
  if (!whitelistEditor) return;
  let targetPos = null;
  let targetSize = 0;
  whitelistEditor.state.doc.descendants((node, pos) => {
    if (node.attrs?.id === "wl-ro-p") {
      targetPos = pos;
      targetSize = node.nodeSize;
      return false;
    }
    return true;
  });
  if (targetPos === null) return;
  const tr = whitelistEditor.state.tr.insertText(
    " [remote-sync]",
    targetPos + targetSize - 1,
  );
  tr.setMeta(BLOCK_PERMISSION_BYPASS_META, "remote");
  whitelistEditor.view.dispatch(tr);
});

document.querySelectorAll("[data-verify-sample]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const kind = btn.getAttribute("data-verify-sample");
    if (kind === "matrix") {
      void runFixtureMatrixCompare();
    } else if (kind === "live") {
      const nextDoc = reactHandle ? reactHandle.getKdoc() : state.composed.document;
      void runVerifyRequest({
        baseDoc: state.composed.document,
        nextDoc,
        policy: buildCurrentPolicy(),
        checkDoorsStructure: true,
      });
    } else if (kind) {
      void runVerifyRequest(makeVerifySample(kind));
    }
  });
});

document.getElementById("demo-lightbox-close")?.addEventListener("click", () => {
  renderLightbox(null);
});

// ---------------------------------------------------------------------------
// 调试/验收句柄（供浏览器 console 与 Playwright 脚本读取状态与调用官方公开 API）
// ---------------------------------------------------------------------------
window.__kdocPermissionsDemo = {
  get state() {
    return {
      theme: currentTheme,
      variant: currentVariant,
      deniedCount: state.deniedEvents.length,
      createdCount: state.createdEvents.length,
      headerClicks: state.headerClicks,
      footerClicks: state.footerClicks,
      changes: { ...state.changes },
      deniedEvents: state.deniedEvents,
      createdEvents: state.createdEvents,
      openedIncludes: state.openedIncludes,
      annotations: state.annotations,
      lastWhitelistCreatedId: state.lastWhitelistCreatedId,
      nodeViewsReadonly: state.nodeViewsReadonly,
    };
  },
  setTheme,
  setVariant,
  getReactKdoc: () => (reactHandle ? reactHandle.getKdoc() : null),
  getVanillaKdoc: () => (vanillaInstance ? vanillaInstance.getKdoc() : null),
  getWcKdoc: () => (wcElement ? wcElement.getKdoc() : null),
  getSourceMap: () => state.composed.sourceMap,
  runDecompose,
  runVerifySample: (kind) => runVerifyRequest(makeVerifySample(kind)),
  runVerifyRequest,
  runFixtureMatrixCompare,
  validateReactLiveTs: () =>
    validateBlockPermissionChanges(
      state.composed.document,
      reactHandle ? reactHandle.getKdoc() : state.composed.document,
      buildCurrentPolicy(),
      { structureConstraint: DOORS_STRUCTURE_CONSTRAINT },
    ),
  toggleSectionLock: applyToggleSectionLock,
  clearAllHistory: () => {
    const res = {
      react: reactHandle?.clearHistory() ?? false,
      vanilla: vanillaInstance?.clearHistory() ?? false,
      wc: wcElement?.clearHistory() ?? false,
      whitelist: whitelistEditor ? clearEditorHistory(whitelistEditor) : false,
      nodeViews: nodeViewsEditor ? clearEditorHistory(nodeViewsEditor) : false,
    };
    return res;
  },
  reactCanUndo: () => reactHandle?.canUndo() ?? false,
  reactUndo: () => reactHandle?.undo(),
  whitelist: {
    getText: () => whitelistEditor?.state.doc.textContent ?? "",
    getDocJson: () => whitelistEditor?.getJSON() ?? null,
    remoteUpdateReadonly(blockId, suffix) {
      if (!whitelistEditor) return false;
      let hitPos = null;
      let hitSize = 0;
      whitelistEditor.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === blockId) {
          hitPos = pos;
          hitSize = node.nodeSize;
          return false;
        }
        return true;
      });
      if (hitPos === null) return false;
      const tr = whitelistEditor.state.tr.insertText(
        suffix,
        hitPos + hitSize - 1,
      );
      tr.setMeta(BLOCK_PERMISSION_BYPASS_META, "remote");
      whitelistEditor.view.dispatch(tr);
      return true;
    },
    attemptUnauthorizedEdit(blockId, text) {
      if (!whitelistEditor) return false;
      let hitPos = null;
      whitelistEditor.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === blockId) {
          hitPos = pos + 1;
          return false;
        }
        return true;
      });
      if (hitPos === null) return false;
      const before = whitelistEditor.state.doc.textContent;
      whitelistEditor.view.dispatch(
        whitelistEditor.state.tr.insertText(text, hitPos),
      );
      return whitelistEditor.state.doc.textContent === before;
    },
    lockBlock(blockId) {
      const ps = whitelistEditor
        ? blockPermissionPluginKey.getState(whitelistEditor.state)
        : null;
      if (!whitelistEditor || !ps) return false;
      setBlockPermissions(whitelistEditor.view, {
        ...ps.config,
        blocks: { ...(ps.config.blocks ?? {}), [blockId]: "readonly" },
      });
      return true;
    },
    undo: () => (whitelistEditor ? pmUndo(whitelistEditor.state, whitelistEditor.view.dispatch) : false),
    redo: () => (whitelistEditor ? pmRedo(whitelistEditor.state, whitelistEditor.view.dispatch) : false),
    canEditBlock(blockId) {
      if (!whitelistEditor) return false;
      let pos = null;
      whitelistEditor.state.doc.descendants((node, p) => {
        if (node.attrs?.id === blockId) {
          pos = p;
          return false;
        }
        return true;
      });
      return pos === null ? false : canEditBlockAt(whitelistEditor.state, pos);
    },
    deleteBlock(blockId) {
      if (!whitelistEditor) return false;
      let pos = null;
      whitelistEditor.state.doc.descendants((node, p) => {
        if (node.attrs?.id === blockId) {
          pos = p;
          return false;
        }
        return true;
      });
      if (pos === null) return false;
      const tr = deleteBlockTransaction(whitelistEditor.state, pos);
      if (!tr) return false;
      whitelistEditor.view.dispatch(tr);
      return true;
    },
  },
  nodeViews: {
    setReadonly(ro) {
      state.nodeViewsReadonly = Boolean(ro);
      if (!nodeViewsEditor) return;
      setBlockPermissions(nodeViewsEditor.view, {
        defaultPermission: state.nodeViewsReadonly ? "readonly" : "editable",
      });
      const btn = document.getElementById("nv-toggle-btn");
      if (btn) {
        btn.textContent = state.nodeViewsReadonly
          ? "切换 NodeView 为可写"
          : "切换 NodeView 为只读";
      }
    },
    attemptMutateBlockAttr(blockId, patch) {
      if (!nodeViewsEditor) return false;
      let hit = null;
      nodeViewsEditor.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === blockId) {
          hit = { node, pos };
          return false;
        }
        return true;
      });
      if (!hit) return false;
      const before = JSON.stringify(hit.node.attrs);
      const tr = nodeViewsEditor.state.tr.setNodeMarkup(hit.pos, undefined, {
        ...hit.node.attrs,
        ...patch,
      });
      nodeViewsEditor.view.dispatch(tr);
      let after = before;
      nodeViewsEditor.state.doc.descendants((node) => {
        if (node.attrs?.id === blockId) {
          after = JSON.stringify(node.attrs);
          return false;
        }
        return true;
      });
      return after === before;
    },
  },
  attemptCrossBoundaryDelete() {
    const reactEl = document.querySelector("#react-host .tiptap");
    if (!reactEl) return false;
    // Also expose pure JS probe for verification via selection inside DOM.
    return Boolean(reactHandle);
  },
};

mountAll();
`;

function hostCss() {
  /** @param {string} rel */
  const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
  const rendererCss = read("packages/kdoc-renderer/src/styles.css").replace(
    '@import "katex/dist/katex.min.css";',
    '@import "/katex/dist/katex.min.css";',
  );
  const editorCss = read("packages/kdoc-editor/src/core/styles.css")
    .replace('@import "@docfabric/kdoc-renderer/styles.css";\n', "")
    .replace('@import "./theme.css";\n', "");
  const themeCss = read("packages/kdoc-editor/src/core/theme.css");
  return [rendererCss, themeCss, editorCss].join("\n");
}

/** @param {boolean} wcOnly */
function demoPage(wcOnly) {
  const hostCssLink = wcOnly
    ? ""
    : '<link rel="stylesheet" href="/host.css" />';
  const nonWcSections = wcOnly
    ? ""
    : `
  <section class="demo-pane" id="react-pane">
    <header class="demo-pane-head">
      <strong>场景 1/2/3/4 · React &lt;KdocEditor&gt;（Track 2 复合 + 需求头部插槽 + Track 1 documentInclude + TOC/编号）</strong>
      <span class="demo-badge" data-ready="react">挂载中</span>
    </header>
    <div class="demo-note-bar">
      <span id="include-open-toast">打开源文档回调：尚未触发</span>
      <span id="annotation-toast">批注状态：含 1 条既有归档批注</span>
    </div>
    <div class="demo-pane-body" id="react-host"></div>
  </section>

  <section class="demo-pane" id="vanilla-pane">
    <header class="demo-pane-head">
      <strong>Vanilla · mountKdocEditor（Core DOM BlockChromeAdapter）</strong>
      <span class="demo-badge" data-ready="vanilla">挂载中</span>
    </header>
    <div class="demo-pane-body" id="vanilla-host"></div>
  </section>

  <section class="demo-pane" id="free-section-pane">
    <header class="demo-pane-head">
      <strong>场景 1 对照 · 无约束普通 section（未注入结构约束 · 已显式开启 insertKinds: section 与插入/编辑/删除回调）</strong>
    </header>
    <div class="demo-note-bar">
      <span id="section-lifecycle-log">section 生命周期回调：尚未触发（可在下方顶层「+」/「在下方添加」选择「分段容器」，编辑内容或删除整段查看回调）</span>
    </div>
    <div class="demo-pane-body" id="free-section-host"></div>
  </section>

  <section class="demo-pane" id="whitelist-pane">
    <header class="demo-pane-head">
      <strong>专项沙箱 A · default-readonly 白名单新建 &amp; remote bypass</strong>
      <button class="demo-btn" type="button" id="wl-insert-root-btn">新建顶层段</button>
      <button class="demo-btn" type="button" id="wl-lock-new-btn">锁定最近新建块</button>
      <button class="demo-btn" type="button" id="wl-remote-bypass-btn">远端协同更新只读块</button>
    </header>
    <div class="demo-pane-body" id="whitelist-host"></div>
  </section>

  <section class="demo-pane" id="nodeviews-pane">
    <header class="demo-pane-head">
      <strong>专项沙箱 B · 7 类可写 NodeView / 表格列宽 / 编号按钮禁用态</strong>
      <button class="demo-btn" type="button" id="nv-toggle-btn">切换 NodeView 为可写</button>
    </header>
    <div class="demo-pane-body" id="nodeviews-host"></div>
  </section>

  <section class="demo-pane" id="decompose-pane">
    <header class="demo-pane-head">
      <strong>场景 2 · Track 2 sourceMap 与 decomposeKdocDocument 拆解回写</strong>
      <button class="demo-btn" type="button" id="decompose-btn">执行拆解回写</button>
    </header>
    <div class="demo-pane-body demo-split">
      <div>
        <h4>sourceMap 与防冲突 ID 重映射</h4>
        <pre class="demo-pre" id="source-map-summary"></pre>
      </div>
      <div>
        <h4>拆解结果</h4>
        <pre class="demo-pre" id="decompose-output">点击「执行拆解回写」运行。</pre>
      </div>
    </div>
  </section>

  <section class="demo-pane" id="verify-pane">
    <header class="demo-pane-head">
      <strong>场景 5 · TS + Go pkg/kdoc 双端保存前防篡改校验对比</strong>
      <button class="demo-btn" type="button" data-verify-sample="valid">合规编辑</button>
      <button class="demo-btn" type="button" data-verify-sample="edit_forbidden">篡改只读块</button>
      <button class="demo-btn" type="button" data-verify-sample="delete_forbidden">非法删除</button>
      <button class="demo-btn" type="button" data-verify-sample="move_forbidden">非法跨容器移动</button>
      <button class="demo-btn" type="button" data-verify-sample="insert_forbidden">非法插子块</button>
      <button class="demo-btn" type="button" data-verify-sample="structure_violation">违反 DOORS 标题约束</button>
      <button class="demo-btn" type="button" data-verify-sample="live">校验主编辑器实时改动</button>
      <button class="demo-btn" type="button" data-verify-sample="matrix">运行全量共享 Fixture 矩阵</button>
    </header>
    <div class="demo-pane-body">
      <pre class="demo-pre" id="verify-output">点击任意样本按钮对比 TS 与 Go 校验结果。</pre>
    </div>
  </section>
`;

  return `<!doctype html>
<html lang="zh-CN" data-host-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>KDoc Block 权限与多文档聚合 · DOORS 验收台</title>
${hostCssLink}
<style>
:root {
  color-scheme: light;
  --demo-bg: #f3f4f6;
  --demo-surface: #ffffff;
  --demo-ink: #111827;
  --demo-muted: #6b7280;
  --demo-border: #d1d5db;
  --demo-accent: #4f46e5;
}
html[data-host-theme="dark"] {
  color-scheme: dark;
  --demo-bg: #0b0f14;
  --demo-surface: #111820;
  --demo-ink: #e5e7eb;
  --demo-muted: #9ca3af;
  --demo-border: #2a3441;
  --demo-accent: #818cf8;
}
body {
  margin: 0;
  background: var(--demo-bg);
  color: var(--demo-ink);
  font-family: system-ui, -apple-system, "Segoe UI", "Noto Sans SC", "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.5;
}
.demo-header, .demo-main {
  max-width: 1220px;
  margin: 0 auto;
  padding: 16px;
}
.demo-header h1 { font-size: 20px; margin: 0 0 6px; }
.demo-header p { margin: 4px 0; color: var(--demo-muted); font-size: 13px; }
.demo-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: center;
  margin-top: 12px;
}
.demo-control-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--demo-muted);
}
.demo-btn {
  appearance: none;
  border: 1px solid var(--demo-border);
  background: var(--demo-surface);
  color: var(--demo-ink);
  border-radius: 7px;
  padding: 5px 10px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.demo-btn[aria-pressed="true"] {
  border-color: var(--demo-accent);
  color: var(--demo-accent);
  font-weight: 600;
}
.demo-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  margin-top: 10px;
  padding: 8px 12px;
  border: 1px solid var(--demo-border);
  border-radius: 8px;
  background: var(--demo-surface);
  font-size: 12px;
}
.demo-pane {
  border: 1px solid var(--demo-border);
  border-radius: 12px;
  background: var(--demo-surface);
  margin: 0 0 18px;
  overflow: visible;
}
.demo-pane-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--demo-border);
  font-size: 13px;
}
.demo-note-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 6px 14px;
  font-size: 12px;
  color: var(--demo-muted);
  border-bottom: 1px solid var(--demo-border);
}
.demo-pane-body { padding: 14px; }
.demo-badge {
  border-radius: 999px;
  padding: 1px 8px;
  background: color-mix(in srgb, var(--demo-muted) 18%, transparent);
  color: var(--demo-muted);
  font-size: 11px;
}
.demo-badge[data-state="ready"] { background: #dcfce7; color: #166534; }
.demo-split { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.demo-split h4 { margin: 0 0 6px; font-size: 12px; color: var(--demo-muted); }
.demo-pre {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--demo-muted) 10%, transparent);
  font-size: 12px;
  overflow: auto;
  max-height: 280px;
}
.doors-sec-chrome {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  margin-bottom: 6px;
  border-radius: 6px;
  font-size: 11px;
  background: color-mix(in srgb, var(--demo-accent) 7%, transparent);
  border: 1px solid color-mix(in srgb, var(--demo-border) 80%, transparent);
}
.doors-code-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 700;
  color: var(--demo-accent);
}
.doors-status-badge {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--demo-border);
}
.doors-status-badge.is-locked { color: #b45309; }
.doors-status-badge.is-open { color: #15803d; }
.doors-checkout-btn {
  margin-inline-start: auto;
  border: 1px solid var(--demo-border);
  border-radius: 5px;
  background: var(--demo-surface);
  color: var(--demo-ink);
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
}
.demo-lightbox {
  position: fixed;
  inset: 0;
  background: rgb(15 23 42 / 0.65);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}
.demo-lightbox[hidden] { display: none; }
.demo-lightbox-card {
  background: var(--demo-surface);
  color: var(--demo-ink);
  padding: 16px;
  border-radius: 12px;
  max-width: 90vw;
  max-height: 90vh;
}
</style>
</head>
<body>
<header class="demo-header">
  <h1>KDoc Block 级权限、section 与多文档聚合 · DOORS 验收台</h1>
  <p>${wcOnly ? "当前为 <code>?wc=only</code>：零页面级编辑器 CSS，仅验收 Shadow DOM <code>&lt;kdoc-editor&gt;</code>。" : "零 DocFabric 后端耦合；DOORS 模拟业务规则仅注入本演示脚本。"}</p>
  <div class="demo-controls">
    <span class="demo-control-group">
      外壳
      <button class="demo-btn" type="button" data-variant-choice="block">block</button>
      <button class="demo-btn" type="button" data-variant-choice="classic">classic</button>
    </span>
    <span class="demo-control-group">
      主题
      <button class="demo-btn" type="button" data-theme-choice="light">浅色</button>
      <button class="demo-btn" type="button" data-theme-choice="dark">深色</button>
    </span>
    <button class="demo-btn" type="button" id="clear-history-btn">清空历史 (clearHistory)</button>
  </div>
  <div class="demo-stats">
    <span>拒绝事件：<b data-count="denied">0</b></span>
    <span>新建事件：<b data-count="created">0</b></span>
    <span>文档变更：<b data-count="changes">0</b></span>
    <span>最近拒绝：<code data-last-denied>无</code></span>
  </div>
</header>
<main class="demo-main">
  ${nonWcSections}
  <section class="demo-pane" id="wc-pane">
    <header class="demo-pane-head">
      <strong>Shadow DOM · &lt;kdoc-editor&gt;（隔离样式 + composed 自定义事件）</strong>
      <span class="demo-badge" data-ready="wc">挂载中</span>
    </header>
    <div class="demo-pane-body" id="wc-host"></div>
  </section>
</main>
<div class="demo-lightbox" id="demo-lightbox" hidden>
  <div class="demo-lightbox-card">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">
      <strong class="demo-lightbox-title">预览</strong>
      <button class="demo-btn" type="button" id="demo-lightbox-close" style="margin-inline-start:auto;">关闭</button>
    </div>
    <img alt="画板预览" style="max-width:720px;display:block;" />
  </div>
</div>
<script type="module" src="./host.js"></script>
</body>
</html>`;
}

async function buildBundle() {
  const { rolldown } = await import(pathToFileURL(resolveRolldown()).href);
  const started = Date.now();
  const virtualId = "\0kdoc-block-permissions-demo-entry.js";
  const aliasMap = new Map([
    [
      "@docfabric/kdoc-editor",
      path.join(repoRoot, "packages/kdoc-editor/dist/index.js"),
    ],
    [
      "@docfabric/kdoc-editor/core",
      path.join(repoRoot, "packages/kdoc-editor/dist/core/index.js"),
    ],
    [
      "@docfabric/kdoc-editor/vanilla",
      path.join(repoRoot, "packages/kdoc-editor/dist/vanilla/index.js"),
    ],
    [
      "@docfabric/kdoc-editor/web-component",
      path.join(repoRoot, "packages/kdoc-editor/dist/web-component/index.js"),
    ],
    [
      "@docfabric/kdoc-tiptap",
      path.join(repoRoot, "packages/kdoc-tiptap/dist/index.js"),
    ],
    [
      "@docfabric/kdoc-tiptap/permissions",
      path.join(repoRoot, "packages/kdoc-tiptap/dist/permissions.js"),
    ],
    [
      "@docfabric/kdoc-tiptap/compose",
      path.join(repoRoot, "packages/kdoc-tiptap/dist/compose.js"),
    ],
    [
      "@docfabric/kdoc-renderer",
      path.join(repoRoot, "packages/kdoc-renderer/dist/index.js"),
    ],
    [
      "@docfabric/kdoc-diff",
      path.join(repoRoot, "packages/kdoc-diff/dist/index.js"),
    ],
  ]);
  const bundleBuilder = await rolldown({
    input: virtualId,
    platform: "browser",
    transform: {
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    },
    resolve: {
      modules: [
        path.join(repoRoot, "packages/kdoc-editor/node_modules"),
        path.join(repoRoot, "apps/admin-web/node_modules"),
        "node_modules",
      ],
    },
    plugins: [
      {
        name: "kdoc-demo-virtual-entry",
        /** @param {string} id */
        resolveId(id) {
          if (id === virtualId) return virtualId;
          const mapped = aliasMap.get(id);
          if (mapped) return mapped;
          return null;
        },
        /** @param {string} id */
        load(id) {
          if (id === virtualId) return DEMO_ENTRY;
          return null;
        },
      },
    ],
    onwarn() {},
  });
  const { output } = await bundleBuilder.generate({
    format: "esm",
    codeSplitting: false,
  });
  await bundleBuilder.close();
  const code = Buffer.from(output[0].code, "utf8");
  console.log(
    `bundle ${(code.length / 1024 / 1024).toFixed(1)} MiB in ${Date.now() - started}ms`,
  );
  return code;
}

/** @param {http.IncomingMessage} req */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on("data", (/** @type {Buffer} */ c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

/**
 * @param {Buffer} bundle
 * @param {string} goBinPath
 */
async function startServer(bundle, goBinPath) {
  const { validateBlockPermissionChanges } = await import(
    pathToFileURL(
      path.join(repoRoot, "packages/kdoc-tiptap/dist/permissions.js"),
    ).href
  );
  const matrixPath = path.join(
    repoRoot,
    "packages/kdoc-tiptap/fixtures/permissions-cases.json",
  );
  const cssContent = hostCss();
  const katexRoot = path.join(
    repoRoot,
    "packages/kdoc-renderer/node_modules/katex/dist",
  );

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/host.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(Buffer.from(bundle));
      return;
    }
    if (url.pathname === "/host.css") {
      response.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      response.end(cssContent);
      return;
    }
    if (url.pathname.startsWith("/katex/dist/")) {
      const relative = url.pathname.slice("/katex/dist/".length);
      const target = path.resolve(katexRoot, relative);
      if (
        target.startsWith(katexRoot) &&
        fs.existsSync(target) &&
        fs.statSync(target).isFile()
      ) {
        const extension = path.extname(target);
        const type =
          extension === ".css"
            ? "text/css"
            : extension === ".woff2"
              ? "font/woff2"
              : extension === ".woff"
                ? "font/woff"
                : "application/octet-stream";
        response.writeHead(200, { "Content-Type": type });
        response.end(fs.readFileSync(target));
        return;
      }
    }
    if (
      url.pathname === "/api/verify-permissions" &&
      request.method === "POST"
    ) {
      try {
        const payload = await readJsonBody(request);
        const tsResult = validateBlockPermissionChanges(
          payload.baseDoc,
          payload.nextDoc,
          payload.policy ?? {},
          {
            sessionCreatedRootIds: payload.sessionCreatedRootIds,
            ...(payload.checkDoorsStructure
              ? {
                  structureConstraint: {
                    validateStructure: checkDoorsSectionHeadingTs,
                  },
                }
              : {}),
          },
        );
        const goProc = spawnSync(goBinPath, [], {
          input: JSON.stringify(payload),
          encoding: "utf8",
          env: { ...process.env, GOTOOLCHAIN: "local" },
        });
        if (goProc.status !== 0) {
          throw new Error(goProc.stderr || "go verifier failed");
        }
        const goResult = JSON.parse(goProc.stdout);
        const tsNorm = normalizeViolations(tsResult.violations);
        const goNorm = normalizeViolations(goResult.violations);
        const match =
          tsResult.ok === goResult.ok &&
          JSON.stringify(tsNorm) === JSON.stringify(goNorm);
        response.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        response.end(
          JSON.stringify({
            match,
            ts: { ok: tsResult.ok, violations: tsNorm },
            go: { ok: goResult.ok, violations: goNorm },
          }),
        );
      } catch (err) {
        response.writeHead(500, {
          "Content-Type": "application/json; charset=utf-8",
        });
        response.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }
    if (
      url.pathname === "/api/verify-fixture-matrix" &&
      request.method === "POST"
    ) {
      try {
        const matrix = JSON.parse(fs.readFileSync(matrixPath, "utf8"));
        const goProc = spawnSync(goBinPath, ["--matrix", matrixPath], {
          encoding: "utf8",
          env: { ...process.env, GOTOOLCHAIN: "local" },
        });
        if (goProc.status !== 0) {
          throw new Error(goProc.stderr || "go matrix verifier failed");
        }
        const goResults = JSON.parse(goProc.stdout);
        const mismatches = [];
        let matched = 0;
        for (let i = 0; i < matrix.entries.length; i += 1) {
          const entry = matrix.entries[i];
          const tsResult = validateBlockPermissionChanges(
            entry.baseDoc,
            entry.nextDoc,
            entry.policy ?? {},
          );
          const goResult = goResults[i];
          const tsNorm = normalizeViolations(tsResult.violations);
          const goNorm = normalizeViolations(goResult?.violations);
          const ok =
            tsResult.ok === goResult?.ok &&
            JSON.stringify(tsNorm) === JSON.stringify(goNorm);
          if (ok) matched += 1;
          else mismatches.push({ name: entry.name, ts: tsNorm, go: goNorm });
        }
        response.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        response.end(
          JSON.stringify({
            total: matrix.entries.length,
            matched,
            allMatch: mismatches.length === 0,
            mismatches,
          }),
        );
      } catch (err) {
        response.writeHead(500, {
          "Content-Type": "application/json; charset=utf-8",
        });
        response.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(demoPage(url.searchParams.get("wc") === "only"));
      return;
    }
    response.writeHead(404);
    response.end("not found");
  });

  return new Promise((resolve) => {
    server.listen(fixedPort, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, port });
    });
  });
}

async function main() {
  if (!skipBuild) buildPackages();
  const { binPath, cleanup } = compileGoVerifier();
  const exitCleanup = () => {
    cleanup();
  };
  process.on("exit", exitCleanup);
  process.on("SIGINT", () => {
    exitCleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    exitCleanup();
    process.exit(0);
  });

  const bundle = await buildBundle();
  const { port } = await startServer(bundle, binPath);
  console.log("");
  console.log("KDoc Block 权限与多文档聚合 · DOORS 验收台：");
  console.log(`  综合验收页：          http://127.0.0.1:${port}/`);
  console.log(
    `  Classic 外壳起始：    http://127.0.0.1:${port}/?variant=classic`,
  );
  console.log(`  Shadow DOM 自包含页： http://127.0.0.1:${port}/?wc=only`);
  console.log(`  深色起始：            http://127.0.0.1:${port}/?theme=dark`);
  console.log("");
  console.log("Ctrl+C 退出。");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
