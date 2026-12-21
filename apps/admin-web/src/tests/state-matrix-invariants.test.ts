import test from "node:test";
import assert from "node:assert/strict";
import { PROJECT_NAV_ITEMS, FIXTURE_PROJECTS } from "../fixtures/mockData.ts";

test("Design Freeze & State Acceptance Matrix Invariants", () => {
  // 1. Sidebar strictly navigation only: No persistent creation CTA in sidebar
  const ctaKeywords = ["新建", "创建", "create", "new", "add", "+"];
  for (const item of PROJECT_NAV_ITEMS) {
    for (const kw of ctaKeywords) {
      assert.ok(
        !item.label.includes(kw),
        `Sidebar nav item '${item.label}' should not be a creation CTA`,
      );
    }
  }

  // 2. No AI or realtime collaboration placeholder actions before Phase 9
  const aiKeywords = [
    "ai",
    "智能助手",
    "copilot",
    "协同",
    "实时协作",
    "协作头像",
  ];
  for (const item of PROJECT_NAV_ITEMS) {
    for (const kw of aiKeywords) {
      assert.ok(
        !item.label.toLowerCase().includes(kw),
        `Sidebar nav item '${item.label}' must not contain AI/collaboration placeholder '${kw}'`,
      );
    }
  }

  // 3. Exactly 14 Project Nav items across 5 canonical sections (product versions retired in ADR-057; P3-T068 adds 通知; 模板库 replaces retired 全部文档; P8-T038 adds 审计日志)
  assert.equal(
    PROJECT_NAV_ITEMS.length,
    14,
    "Must have exactly 14 Project Nav items",
  );
  const sections = new Set(PROJECT_NAV_ITEMS.map((item) => item.section));
  assert.deepEqual(
    Array.from(sections).sort(),
    ["content", "knowledge", "management", "operations", "overview"].sort(),
  );

  // 4. AirPLM canonical fixture invariants (from prototype 56ee1707da574ef894916e0c41cb9e51)
  const airplm = FIXTURE_PROJECTS.find((p) => p.name === "AirPLM");
  assert.ok(airplm, "AirPLM project must exist");
  assert.equal(airplm?.contentCount, 324);
  assert.equal(airplm?.sitesCount, 3);
  assert.equal(airplm?.membersCount, 18);
});
