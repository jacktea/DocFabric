import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright";
import {
  evaluateReaderGeometryBaseline,
  runDemoFixtureBaseline,
} from "../../../admin-web/scripts/ui-geometry-guard.mjs";
import { ensureSiteRendererBuild } from "./_build-cache.ts";

test("P2-T143: reader relative geometry guard enforces <= 760px stream, <= 4px cross-page alignment, and zero overflow", async () => {
  const baselineCheck = evaluateReaderGeometryBaseline([
    {
      route: "/en/v1/guide/",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 758,
      h1Count: 1,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
    {
      route: "/en/faq/",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 726,
      h1Count: 1,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
    {
      route: "/search/",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 758,
      h1Count: 1,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
  ]);
  assert.equal(baselineCheck.ok, true);

  const v3DistDir = ensureSiteRendererBuild({
    mode: "fixture",
    fixture: "reader-v3",
  });
  const executablePath = chromium.executablePath();
  if (
    process.env.DOCFABRIC_SKIP_BROWSER_GUARDS !== "1" &&
    fs.existsSync(executablePath)
  ) {
    const report = await runDemoFixtureBaseline({
      strict: true,
      readerOnly: true,
      readerDistDir: v3DistDir,
    });
    assert.equal(report.ok, true, JSON.stringify(report));
  }
});
