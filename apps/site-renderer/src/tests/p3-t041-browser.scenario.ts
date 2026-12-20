// P3-T041 reader-interaction acceptance in a real browser (ADR-058 §D6,
// spec §4.3 and §6). Not part of `pnpm test`: run it on demand.
//
//   node apps/site-renderer/src/tests/p3-t041-browser.scenario.ts
//
// It builds the renderer, runs it against the same mock Core as the unit tests
// (public help-center Site, restricted twin and one Site per remaining
// template), plus a static fixture build for the local-index mode, and drives
// Chromium through keyboard, focus, both colour modes and 1440/390 viewports.
// Every surface ends in an axe scan with zero serious/critical violations.
//
// Screenshots and the JSON report stay local (both directories are ignored):
// docs/issues/evidence/screenshots/P3-T041/ and docs/issues/evidence/logs/.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { getRepositoryRoot } from "../lib/loader.ts";
import { navCollapseStorageKey, navScrollStorageKey } from "../lib/navTree.ts";
import {
  PUBLIC_SITE,
  RESTRICTED_SITE,
  TEMPLATE_SITES,
  startStack,
  type Stack,
} from "./p3-t041-harness.ts";

const repoRoot = getRepositoryRoot();
const screenshotDir = path.join(
  repoRoot,
  "docs/issues/evidence/screenshots/P3-T041",
);
const reportPath = path.join(
  repoRoot,
  "docs/issues/evidence/logs/P3-T041-browser.json",
);

interface Result {
  id: string;
  description: string;
  status: "PASS" | "FAIL";
  detail?: string;
}
const results: Result[] = [];

async function check(
  id: string,
  description: string,
  run: () => Promise<unknown>,
): Promise<void> {
  try {
    const detail = await run();
    results.push({
      id,
      description,
      status: "PASS",
      detail: detail ? String(detail) : undefined,
    });
    console.log(
      `PASS ${id} ${description}${detail ? ` — ${String(detail)}` : ""}`,
    );
  } catch (error) {
    // Keep the compared values of a failed assertion: they are the evidence.
    const compared = error as { actual?: unknown; expected?: unknown };
    const clip = (value: string): string =>
      value.length > 900 ? `${value.slice(0, 900)}…` : value;
    const parts =
      error instanceof Error
        ? error.message.split("\n").slice(0, 14)
        : [String(error)];
    if (compared.actual !== undefined && compared.expected !== undefined) {
      parts.push(`actual: ${clip(JSON.stringify(compared.actual))}`);
      parts.push(`expected: ${clip(JSON.stringify(compared.expected))}`);
    }
    const detail = parts.join(" | ");
    results.push({ id, description, status: "FAIL", detail });
    console.log(`FAIL ${id} ${description} — ${detail}`);
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// A tiny static server for the fixture build (local-index mode)
// ---------------------------------------------------------------------------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

async function serveStatic(root: string): Promise<{
  port: number;
  close(): Promise<void>;
}> {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(
      new URL(request.url ?? "/", "http://static").pathname,
    );
    let file = path.join(root, pathname);
    if (!file.startsWith(root)) {
      response.writeHead(403);
      response.end();
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, "index.html");
    } else if (!fs.existsSync(file)) {
      file = path.join(root, pathname, "index.html");
    }
    if (!fs.existsSync(file)) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

interface Site {
  host: string;
  mountPrefix: string;
}

interface Run {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

const watch = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    // "Failed to load resource" is the console echo of a response recorded below.
    if (
      message.type() === "error" &&
      !/Failed to load resource/.test(message.text())
    ) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("response", (response) => {
    // Chromium asks for /favicon.ico on every page of a Site that configured
    // no icon; that request is the browser's, not the page's.
    if (response.status() >= 400 && !/\/favicon\.ico$/.test(response.url())) {
      errors.push(`http ${response.status()} ${response.url()}`);
    }
  });
  return errors;
};

/** axe with the acceptance bar of spec §6 plus the tree's own id rules. */
async function axe(page: Page): Promise<string> {
  const scan = await new AxeBuilder({ page }).analyze();
  const blocking = scan.violations.filter(
    (violation) =>
      violation.impact === "serious" || violation.impact === "critical",
  );
  const duplicate = scan.violations.filter((violation) =>
    violation.id.startsWith("duplicate-id"),
  );
  const ids = await page.evaluate(() => {
    const all = [...document.querySelectorAll("[id]")].map(
      (element) => element.id,
    );
    const names = ["aria-controls", "aria-labelledby", "aria-describedby"];
    const references = [
      ...document.querySelectorAll(names.map((name) => `[${name}]`).join(",")),
    ].flatMap((element) =>
      names.flatMap((name) =>
        (element.getAttribute(name) ?? "").split(/\s+/).filter(Boolean),
      ),
    );
    return {
      duplicates: all.filter((id, index) => all.indexOf(id) !== index),
      unresolved: references.filter(
        (reference) =>
          document.querySelectorAll(`[id="${CSS.escape(reference)}"]`)
            .length !== 1,
      ),
    };
  });
  assert.deepEqual(ids.duplicates, [], "no duplicate id in the DOM");
  assert.deepEqual(
    ids.unresolved,
    [],
    "every ARIA id reference resolves to exactly one element",
  );
  assert.deepEqual(
    duplicate.map((violation) => violation.id),
    [],
    "no duplicate-id* axe rule",
  );
  assert.deepEqual(
    blocking.flatMap((violation) =>
      violation.nodes.map(
        (node) =>
          `${violation.id} ${node.target.join(" ")} :: ${node.html.replace(/\s+/g, " ").slice(0, 160)}`,
      ),
    ),
    [],
    "zero serious/critical axe violations",
  );
  return `${scan.passes.length} rules passed, ${scan.violations.length} lower-impact violations`;
}

const overflow = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

const focused = (page: Page, selector: string): Promise<boolean> =>
  page.evaluate(
    (target) => document.activeElement === document.querySelector(target),
    selector,
  );

/** The reader scrolls inside the shell below the fixed header; fall back to
 * the window for surfaces without the shell. */
const scrollReader = (page: Page, to: "top" | "end"): Promise<void> =>
  page.evaluate((mode) => {
    const shell = document.querySelector<HTMLElement>("[data-reader-scroll]");
    if (shell) shell.scrollTo(0, mode === "top" ? 0 : shell.scrollHeight);
    else
      window.scrollTo(
        0,
        mode === "top" ? 0 : document.documentElement.scrollHeight,
      );
  }, to);

const boxOf = (
  page: Page,
  selector: string,
): Promise<{ left: number; right: number; width: number }> =>
  page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      width: Math.round(rect.width),
    };
  });

async function main(): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });

  // Reuse the cached static fixture build in its own isolated outDir.
  const staticRoot = ensureSiteRendererBuild({
    mode: "fixture",
    fixture: "normal",
  });
  const staticSite = await serveStatic(staticRoot);

  let stack: Stack | null = null;
  const browser: Browser = await chromium.launch({
    args: [
      "--proxy-server=direct://",
      "--proxy-bypass-list=*",
      `--host-resolver-rules=${[PUBLIC_SITE, RESTRICTED_SITE, ...TEMPLATE_SITES]
        .map((site) => `MAP ${site.host} 127.0.0.1`)
        .join(", ")}`,
    ],
  });
  try {
    stack = await startStack();
    const port = stack.rendererPort;
    const url = (site: Site, inner: string): string =>
      `http://${site.host}:${port}${site.mountPrefix}${inner}`;
    const KEY = navCollapseStorageKey(PUBLIC_SITE.mountPrefix);
    const SCROLL_KEY = navScrollStorageKey(PUBLIC_SITE.mountPrefix);
    const GUIDE = url(PUBLIC_SITE, "/en/guide");

    const newContext = async (
      viewport: { width: number; height: number },
      options: {
        mode?: "light" | "dark";
        scope?: string;
        session?: boolean;
        blockBundle?: boolean;
      } = {},
    ): Promise<Run> => {
      const context = await browser.newContext({ viewport });
      // http:// origins have no navigator.clipboard: record the writes inside
      // the page instead, so the copy path is exercised end to end.
      await context.addInitScript(() => {
        const writes: string[] = [];
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              writes.push(text);
            },
            readText: async () => writes[writes.length - 1] ?? "",
          },
        });
        (window as unknown as { __clipboard: string[] }).__clipboard = writes;
      });
      if (options.session) {
        await context.addCookies([
          {
            name: "docfabric_session",
            value: "valid",
            domain: RESTRICTED_SITE.host,
            path: "/",
          },
        ]);
      }
      await context.addInitScript(
        ({ mode, storageScope }) => {
          if (mode === "dark") {
            window.localStorage.setItem(
              `docfabric:reader:color-mode:${storageScope}`,
              "dark",
            );
          }
        },
        {
          mode: options.mode ?? "light",
          storageScope: options.scope ?? PUBLIC_SITE.mountPrefix,
        },
      );
      if (options.blockBundle) {
        // Only scripts: the page keeps its stylesheet, nothing else changes.
        await context.route("**/_astro/**", (route) =>
          route.request().resourceType() === "script"
            ? route.abort()
            : route.continue(),
        );
      }
      const page = await context.newPage();
      return { context, page, errors: watch(page) };
    };

    const shot = async (page: Page, name: string): Promise<void> => {
      await page.screenshot({
        path: path.join(screenshotDir, `${name}.png`),
      });
    };

    const openPalette = async (page: Page): Promise<void> => {
      await page.keyboard.press("Control+k");
      await page.locator("#quick-search[open]").waitFor();
    };
    const closePalette = async (page: Page): Promise<void> => {
      await page.keyboard.press("Escape");
      // The OPEN dialog must actually disappear: a `:not([open])` locator
      // matches nothing while it is open, and that wait would resolve at once.
      await page.locator("#quick-search[open]").waitFor({ state: "hidden" });
    };
    const paletteRows = (page: Page): Promise<string[]> =>
      page
        .locator(
          '#quick-search-results [role="option"] .quick-search-option-title',
        )
        .allTextContents();
    /** One specific result row: suggestions also render as options, so a bare
     * "first option" wait races the search debounce. */
    const resultRow = (page: Page, text: string): Locator =>
      page
        .locator('#quick-search-results [role="option"]')
        .filter({ hasText: text })
        .first();
    const openLightbox = async (page: Page): Promise<void> => {
      await page.locator("#g-diagram").scrollIntoViewIfNeeded();
      await page.locator("#g-diagram [data-lightbox-open]").click();
      await page.locator("#reader-lightbox[open]").waitFor();
    };
    const closeLightbox = async (page: Page): Promise<void> => {
      await page.keyboard.press("Escape");
      await page.locator("#reader-lightbox[open]").waitFor({ state: "hidden" });
    };
    /** The three surfaces of a page, each scanned by axe, plus overflow checks. */
    const scanSurfaces = async (page: Page): Promise<string> => {
      const scans: Record<string, string> = { page: await axe(page) };
      assert.equal(await overflow(page), 0, "page overflows");
      await openPalette(page);
      await page.keyboard.type("guide");
      await page
        .locator('#quick-search-results [role="option"]')
        .first()
        .waitFor();
      assert.equal(await overflow(page), 0, "palette overflows");
      scans.palette = await axe(page);
      await closePalette(page);
      await openLightbox(page);
      assert.equal(await overflow(page), 0, "lightbox overflows");
      scans.lightbox = await axe(page);
      await closeLightbox(page);
      return Object.entries(scans)
        .map(([surface, result]) => `${surface} ${result}`)
        .join("; ");
    };

    const startButton =
      '#reader-nav [data-nav-node="start"] > [data-nav-toggle]';
    const guideToggle =
      '#reader-nav [data-nav-node="guide"] > .nav-parent-row > [data-nav-toggle]';

    // =======================================================================
    // Desktop 1440×900, light — the public help-center Site
    // =======================================================================
    const desk = await newContext({ width: 1440, height: 900 });
    const page = desk.page;
    await page.goto(url(PUBLIC_SITE, "/en/guide/advanced/deep-dive"), {
      waitUntil: "load",
    });

    await check(
      "D01",
      "the page loads without a script error or horizontal overflow (1440)",
      async () => {
        await sleep(300);
        assert.deepEqual(desk.errors, []);
        assert.equal(await overflow(page), 0);
        const os = await page.locator("html").getAttribute("data-os");
        assert.ok(os === "mac" || os === "other");
        // Only the platform's own hint is rendered; textContent ignores CSS.
        const shown = await page.locator(".search-kbd").evaluate((element) =>
          [...element.children]
            .filter((child) => (child as HTMLElement).offsetParent !== null)
            .map((child) => child.textContent?.trim())
            .join(" "),
        );
        assert.equal(
          shown,
          os === "mac" ? "⌘K" : "Ctrl K",
          "the hint names this platform's shortcut",
        );
        return `data-os=${os}, hint ${shown}`;
      },
    );

    await check(
      "D02",
      "tree DOM: Folder = one button row, parent = link + fold button, leaf = link",
      async () => {
        const shape = await page.evaluate(() => {
          const tree = document.querySelector("#reader-nav")!;
          const folders = [...tree.querySelectorAll(".nav-folder")];
          const sections = [
            ...tree.querySelectorAll(".nav-section[data-nav-node]"),
          ];
          const parents = [...tree.querySelectorAll(".nav-parent")];
          const leaves = [
            ...tree.querySelectorAll(".nav-page-item:not(.nav-parent)"),
          ];
          return {
            folderButtonsOnly: folders.every(
              (item) =>
                item.querySelector(
                  ":scope > button.nav-group-toggle[data-nav-toggle]",
                ) &&
                !item.querySelector(":scope > a") &&
                !item.querySelector(":scope > button a"),
            ),
            sectionsAreButtons: sections.every(
              (section) =>
                section.querySelector(
                  ":scope > button.nav-group-toggle[aria-expanded][aria-controls]",
                ) && !section.querySelector(":scope > a"),
            ),
            parents: parents.map((item) => ({
              link:
                item
                  .querySelector(":scope > .nav-parent-row > a.nav-link")
                  ?.getAttribute("href") ?? null,
              toggle:
                item
                  .querySelector(
                    ":scope > .nav-parent-row > button.nav-branch-toggle[data-nav-toggle]",
                  )
                  ?.getAttribute("aria-label") ?? null,
            })),
            leaves: leaves.map((item) => ({
              text: (item.textContent ?? "").trim(),
              link: Boolean(item.querySelector(":scope > a.nav-link")),
              unavailable: Boolean(
                item.querySelector(":scope > .nav-page-unavailable"),
              ),
              toggle: Boolean(item.querySelector("[data-nav-toggle]")),
            })),
            toggles: tree.querySelectorAll("[data-nav-toggle]").length,
            active: tree.querySelectorAll('a.nav-link[aria-current="page"]')
              .length,
          };
        });
        assert.equal(shape.folderButtonsOnly, true);
        assert.equal(shape.sectionsAreButtons, true);
        assert.equal(
          shape.leaves
            .filter((leaf) => leaf.link)
            .every((leaf) => !leaf.toggle),
          true,
          "routed leaves are plain links without fold controls",
        );
        assert.equal(
          shape.leaves.some(
            (leaf) => leaf.unavailable && !leaf.link && !leaf.toggle,
          ),
          true,
          "an unpublished target stays an explicit non-link state",
        );
        assert.equal(shape.active, 1);
        assert.deepEqual(shape.parents, [
          {
            link: "/s/tree/en/guide",
            toggle: "Expand or fold the subpages of Guide",
          },
          {
            link: "/s/tree/en/guide/advanced/deep-dive",
            toggle: "Expand or fold the subpages of Deep dive",
          },
          {
            link: null,
            toggle: "Expand or fold the subpages of Retired page",
          },
        ]);
        const navLabelStyle = await page
          .locator(".nav-tree .nav-label")
          .first()
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.whiteSpace, style.overflow, style.textOverflow];
          });
        assert.deepEqual(
          navLabelStyle,
          ["nowrap", "hidden", "ellipsis"],
          "tree labels stay on one line and truncate",
        );
        const toggleSize = await page
          .locator(
            '#reader-nav [data-nav-node="guide"] > .nav-parent-row > .nav-branch-toggle',
          )
          .evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return [Math.round(rect.width), Math.round(rect.height)];
          });
        assert.deepEqual(
          toggleSize,
          [30, 30],
          "fold controls are at least 28×28",
        );
        return `${shape.toggles} fold controls; ${shape.leaves.length} leaves`;
      },
    );

    await check(
      "D03",
      "clicking a Folder folds only its subtree and keeps the URL and the focus",
      async () => {
        const before = page.url();
        const transform = (): Promise<string> =>
          page
            .locator(`${startButton} .nav-chevron`)
            .evaluate((element) => getComputedStyle(element).transform);
        const chevronBefore = await transform();
        await page.locator(startButton).click();
        assert.equal(
          await page.locator(startButton).getAttribute("aria-expanded"),
          "false",
        );
        assert.equal(
          await page.locator("#reader-nav-s1").isHidden(),
          true,
          "the section panel is hidden",
        );
        assert.equal(
          await page
            .locator('#reader-nav [data-nav-node="guides"] > [data-nav-toggle]')
            .getAttribute("aria-expanded"),
          "true",
          "other sections stay open",
        );
        assert.equal(page.url(), before, "no navigation");
        assert.equal(
          await focused(page, startButton),
          true,
          "focus stays on the Folder button",
        );
        const chevronAfter = await transform();
        assert.notEqual(chevronBefore, chevronAfter, "the chevron rotates");
        assert.equal(
          await page.evaluate((key) => sessionStorage.getItem(key), KEY),
          JSON.stringify(["start"]),
        );
        await shot(page, "desktop-light-tree-folded");
        await page.locator(startButton).click();
        assert.equal(
          await page.locator(startButton).getAttribute("aria-expanded"),
          "true",
        );
        assert.equal(
          await page.evaluate((key) => sessionStorage.getItem(key), KEY),
          null,
        );
        return `chevron ${chevronBefore} → ${chevronAfter}`;
      },
    );

    await check(
      "D04",
      "keyboard: Enter and Space toggle a Folder from its button",
      async () => {
        const before = page.url();
        await page.locator(startButton).focus();
        await page.keyboard.press("Enter");
        assert.equal(
          await page.locator(startButton).getAttribute("aria-expanded"),
          "false",
        );
        assert.equal(page.url(), before, "Enter on a Folder never navigates");
        assert.equal(await focused(page, startButton), true);
        await page.keyboard.press("Space");
        assert.equal(
          await page.locator(startButton).getAttribute("aria-expanded"),
          "true",
        );
        assert.equal(await page.locator("#reader-nav-s1").isVisible(), true);
      },
    );

    await check(
      "D05",
      "keyboard: the parent document's fold button folds its children and never opens the page",
      async () => {
        const before = page.url();
        await page.locator(guideToggle).focus();
        await page.keyboard.press("Enter");
        assert.equal(
          await page.locator(guideToggle).getAttribute("aria-expanded"),
          "false",
        );
        assert.equal(
          await page.locator("#reader-nav-s2-0").isHidden(),
          true,
          "the children are hidden",
        );
        assert.equal(page.url(), before, "still on the same page");
        assert.equal(await focused(page, guideToggle), true);
        assert.equal(
          await page
            .locator(
              '#reader-nav [data-nav-node="guide"] > .nav-parent-row > a.nav-link',
            )
            .getAttribute("href"),
          "/s/tree/en/guide",
          "the link beside it is untouched",
        );
        await page.keyboard.press("Tab");
        assert.equal(await focused(page, guideToggle), false, "Tab moves on");
        await page.keyboard.press("Shift+Tab");
        assert.equal(
          await focused(page, guideToggle),
          true,
          "Shift+Tab comes back",
        );
        await page.keyboard.press("Space");
        assert.equal(
          await page.locator(guideToggle).getAttribute("aria-expanded"),
          "true",
        );
      },
    );

    await check(
      "D06",
      "the parent document link itself still opens the page",
      async () => {
        await page
          .locator(
            '#reader-nav [data-nav-node="guide"] > .nav-parent-row > a.nav-link',
          )
          .click();
        await page.waitForURL(GUIDE);
        await page
          .locator(
            '#reader-nav [data-nav-node="guide"] a.nav-link[aria-current="page"]',
          )
          .waitFor();
        return GUIDE;
      },
    );

    // The guide page is the reading page from here on.
    await check(
      "D07",
      "folded state survives navigation; ancestors of the active page are always open",
      async () => {
        // The nested Folder hides with its section, so fold it first.
        await page
          .locator('#reader-nav [data-nav-node="concepts"] > [data-nav-toggle]')
          .click();
        await page.locator(startButton).click();
        await page.locator(guideToggle).click();
        await page.goto(url(PUBLIC_SITE, "/en/guide/child"), {
          waitUntil: "load",
        });
        assert.equal(
          await page.locator(startButton).getAttribute("aria-expanded"),
          "false",
          "an unrelated Folder stays folded",
        );
        assert.equal(
          await page
            .locator(
              '#reader-nav [data-nav-node="concepts"] > [data-nav-toggle]',
            )
            .getAttribute("aria-expanded"),
          "false",
        );
        assert.equal(
          await page
            .locator('#reader-nav [data-nav-node="guides"] > [data-nav-toggle]')
            .getAttribute("aria-expanded"),
          "true",
          "the top-level group of the active page is open",
        );
        assert.equal(
          await page.locator(guideToggle).getAttribute("aria-expanded"),
          "true",
          "its parent page too",
        );
        assert.equal(
          await page.locator('#reader-nav a[aria-current="page"]').count(),
          2,
          "both navigation nodes of the child document are marked current",
        );
        assert.equal(
          await page
            .locator('#reader-nav a[aria-current="page"]')
            .first()
            .isVisible(),
          true,
          "the active entry is visible",
        );
        assert.equal(
          await page.evaluate((key) => sessionStorage.getItem(key), KEY),
          JSON.stringify(["start", "concepts"]),
          "the corrected set is what gets remembered",
        );
      },
    );

    await check(
      "D07a",
      "the left tree keeps its scroll offset across a page navigation",
      async () => {
        await page.setViewportSize({ width: 1440, height: 360 });
        await page.goto(url(PUBLIC_SITE, "/en/guide/child"), {
          waitUntil: "load",
        });
        const nav = page.locator("#reader-nav");
        const max = await nav.evaluate(
          (element) => element.scrollHeight - element.clientHeight,
        );
        assert.ok(max > 120, `the fixture tree must scroll (max ${max}px)`);
        const before = Math.min(120, max);
        await nav.evaluate((element, top) => {
          element.scrollTop = top;
        }, before);
        const saved = Math.round(
          await nav.evaluate((element) => element.scrollTop),
        );
        assert.equal(saved, before, "the tree is at the chosen offset");

        const intro = page
          .locator("#reader-nav a.nav-link", { hasText: "Introduction" })
          .first();
        await intro.evaluate((element) =>
          (element as HTMLAnchorElement).click(),
        );
        await page.waitForURL(url(PUBLIC_SITE, "/en/intro"));
        const after = Math.round(
          await nav.evaluate((element) => element.scrollTop),
        );
        assert.equal(
          after,
          saved,
          "the same offset is restored before the new page is read",
        );
        assert.equal(
          await page.evaluate((key) => sessionStorage.getItem(key), SCROLL_KEY),
          String(saved),
          "the per-Site scroll key survives the load",
        );
        await page.setViewportSize({ width: 1440, height: 900 });
        return `offset ${saved}px preserved`;
      },
    );

    await check(
      "D08",
      "no-flash restore: the inline script alone applies the folded state before any deferred script",
      async () => {
        const bare = await newContext(
          { width: 1440, height: 900 },
          { blockBundle: true },
        );
        try {
          await bare.page.addInitScript(
            ({ key, value }) =>
              void sessionStorage.setItem(key, JSON.stringify(value)),
            { key: KEY, value: ["guides", "start", "concepts"] },
          );
          await bare.page.goto(url(PUBLIC_SITE, "/en/guide/child"), {
            waitUntil: "domcontentloaded",
          });
          assert.equal(
            await bare.page.locator("[data-copy-anchor]").count(),
            0,
            "the deferred enhancement really is blocked",
          );
          assert.equal(
            await bare.page
              .locator(
                '#reader-nav [data-nav-node="guides"] > [data-nav-toggle]',
              )
              .getAttribute("aria-expanded"),
            "true",
            "the ancestor of the active page is open without the bundle",
          );
          assert.equal(
            await bare.page.locator("#reader-nav-s2").isVisible(),
            true,
          );
          assert.equal(
            await bare.page.locator(startButton).getAttribute("aria-expanded"),
            "false",
          );
          assert.equal(
            await bare.page.locator("#reader-nav-s1").isHidden(),
            true,
          );
          assert.equal(
            await bare.page.locator("#reader-nav-s1").isHidden(),
            true,
            "the drawer tree follows",
          );
          assert.equal(
            await bare.page.evaluate((key) => sessionStorage.getItem(key), KEY),
            JSON.stringify(["start", "concepts"]),
          );
          return "state restored with every deferred script aborted";
        } finally {
          await bare.context.close();
        }
      },
    );

    await check(
      "D09",
      "scrollspy: the TOC follows the headings in the aside and in the drawer copy",
      async () => {
        await page.goto(GUIDE, { waitUntil: "load" });
        const active = (): Promise<string[]> =>
          page.evaluate(() => [
            ...new Set(
              [...document.querySelectorAll(".toc-item.is-active > a")].map(
                (link) => link.getAttribute("data-toc-id") ?? "",
              ),
            ),
          ]);
        assert.equal(await page.locator(".toc-aside [data-toc-id]").count(), 7);
        assert.equal(
          await page.locator("#toc-drawer [data-toc-id]").count(),
          7,
        );
        const tocLabelStyle = await page
          .locator(".toc-aside .toc-item a")
          .first()
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              whiteSpace: style.whiteSpace,
              overflow: style.overflow,
              textOverflow: style.textOverflow,
              title: element.getAttribute("title"),
            };
          });
        assert.deepEqual(
          tocLabelStyle,
          {
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            title: "Overview",
          },
          "TOC labels stay on one line, truncate and keep the full title",
        );
        assert.deepEqual(await active(), []);
        for (const id of ["g-requirements", "g-verify", "g-troubleshoot"]) {
          await page.evaluate(
            (target) =>
              document
                .getElementById(target)
                ?.scrollIntoView({ block: "start" }),
            id,
          );
          await sleep(350);
          assert.deepEqual(await active(), [id]);
          assert.equal(
            await page
              .locator(`.toc-aside [data-toc-id="${id}"]`)
              .getAttribute("aria-current"),
            "location",
          );
          assert.equal(
            await page
              .locator(`#toc-drawer [data-toc-id="${id}"]`)
              .getAttribute("aria-current"),
            "location",
          );
        }
        assert.equal(
          await page
            .locator(".toc-aside .toc-list")
            .evaluate((element) => getComputedStyle(element).borderLeftWidth),
          "0px",
          "the TOC has no guide line",
        );
        assert.equal(
          await page
            .locator(".toc-aside .toc-item.is-active")
            .first()
            .evaluate((element) => getComputedStyle(element).borderLeftWidth),
          "0px",
          "the active TOC row has no rail",
        );
        const activeWeight = await page
          .locator(".toc-item.is-active > a")
          .first()
          .evaluate((element) => getComputedStyle(element).fontWeight);
        assert.equal(activeWeight, "600", "the active TOC row is weighted");
        await shot(page, "desktop-light-scrollspy");
        await scrollReader(page, "end");
        await sleep(350);
        assert.deepEqual(
          await active(),
          ["g-troubleshoot"],
          "the last section counts at the end of the page",
        );
        await scrollReader(page, "top");
        await sleep(350);
        assert.deepEqual(
          await active(),
          [],
          "back above the first heading nothing is current",
        );
        return `active weight ${activeWeight}`;
      },
    );

    await check(
      "D10",
      "`#` copies the full block URL, announces it and leaves the page where it is",
      async () => {
        const before = page.url();
        const anchor = page.locator("#g-install [data-copy-anchor]");
        assert.equal(
          await page.locator(".kdoc-body [data-copy-anchor]").count(),
          7,
          "one per h2–h4 of the body",
        );
        assert.equal(
          await page
            .locator(".kdoc-ref-popover-body [data-copy-anchor]")
            .count(),
          0,
        );
        assert.equal(
          await anchor.getAttribute("aria-label"),
          "Copy the section link: Install",
        );
        await anchor.focus();
        await page.keyboard.press("Enter");
        await page.locator("#reader-toast.is-visible").waitFor();
        assert.equal(
          await page.evaluate(
            () =>
              (window as unknown as { __clipboard: string[] }).__clipboard.at(
                -1,
              ) ?? "",
          ),
          `${GUIDE}#g-install`,
        );
        assert.equal(
          await page.locator("#reader-toast").getAttribute("role"),
          "status",
        );
        assert.equal(
          await page.locator("#reader-toast").textContent(),
          "Section link copied",
        );
        assert.equal(
          await anchor.locator(".anchor-copy-glyph").textContent(),
          "✓",
        );
        assert.equal(page.url(), before, "copying does not navigate");
        assert.equal(
          await focused(page, "#g-install [data-copy-anchor]"),
          true,
        );
        await shot(page, "desktop-light-anchor-copied");
      },
    );

    await check(
      "D11",
      "lightbox: the page's images form one gallery — filmstrip, zoom, rotation, ←/→ keys; Escape returns focus",
      async () => {
        assert.equal(
          await page.locator("[data-lightbox-open]").count(),
          2,
          "the diagram and the pipeline image are triggers",
        );
        assert.equal(
          await page.locator("#g-icon [data-lightbox-open]").count(),
          0,
          "the authored 24px icon is decoration",
        );
        const trigger = page.locator("#g-diagram [data-lightbox-open]");
        await trigger.click();
        await page.locator("#reader-lightbox[open]").waitFor();
        const enlarged = page.locator("[data-lightbox-stage] img");
        await enlarged.evaluate((image) =>
          (image as HTMLImageElement).decode(),
        );
        const size = await enlarged.evaluate((image) => {
          const rect = image.getBoundingClientRect();
          return {
            width: Math.round(rect.width),
            natural: (image as HTMLImageElement).naturalWidth,
          };
        });
        assert.equal(size.natural, 800);
        assert(size.width > 400, "the image is shown enlarged");
        assert.equal(
          await page.locator("#reader-lightbox-title").textContent(),
          "Three-tier deployment architecture",
        );
        assert.equal(
          await enlarged.getAttribute("alt"),
          "Three-tier deployment architecture",
        );
        assert.equal(await focused(page, "[data-lightbox-close]"), true);
        assert.equal(
          await page.evaluate(
            () => getComputedStyle(document.documentElement).overflow,
          ),
          "hidden",
        );
        assert.equal(
          await page.locator("[data-lightbox-counter]").textContent(),
          "1 / 2",
        );
        assert.equal(
          await page.locator("[data-lightbox-prev]").isDisabled(),
          true,
        );
        assert.deepEqual(
          await page
            .locator("[data-lightbox-breadcrumb] button")
            .allTextContents(),
          ["Install", "Requirements"],
          "the breadcrumb follows the headings above the figure",
        );

        // → switches to the pipeline image and updates the whole chrome.
        await page.keyboard.press("ArrowRight");
        await page
          .locator("[data-lightbox-counter]")
          .filter({ hasText: "2 / 2" })
          .waitFor();
        assert.equal(
          await enlarged.getAttribute("alt"),
          "Published pipeline overview",
        );
        assert.equal(
          await page.locator("#reader-lightbox-title").textContent(),
          "Published pipeline overview",
        );
        assert.equal(
          await page.locator("[data-lightbox-prev]").isDisabled(),
          false,
        );
        assert.equal(
          await page.locator("[data-lightbox-next]").isDisabled(),
          true,
        );
        assert.equal(await page.locator(".reader-lightbox-thumb").count(), 2);
        assert.equal(
          await page
            .locator(".reader-lightbox-thumb")
            .nth(1)
            .evaluate((thumb) => thumb.classList.contains("is-current")),
          true,
        );

        // Wheel zoom at the pointer, 90° rotation, then fit resets both.
        await page.mouse.move(720, 450);
        await page.mouse.wheel(0, -240);
        const zoomed = await page
          .locator("[data-lightbox-scale]")
          .textContent();
        assert.notEqual(zoomed, "100%", `wheel zoom applies: ${zoomed}`);
        await page.locator("[data-lightbox-rotate]").click();
        const rotated = await page
          .locator("[data-lightbox-stage] img")
          .evaluate((image) => (image as HTMLElement).style.transform);
        assert.ok(
          rotated.includes("rotate(90deg)"),
          `rotation applies: ${rotated}`,
        );
        await page.locator("[data-lightbox-fit]").click();
        assert.equal(
          await page.locator("[data-lightbox-scale]").textContent(),
          "100%",
        );
        await shot(page, "desktop-light-lightbox");
        await closeLightbox(page);
        assert.equal(
          await focused(page, "#g-diagram [data-lightbox-open]"),
          true,
          "focus returns to the trigger",
        );
        assert.equal(
          await page.locator("[data-lightbox-stage] img").count(),
          0,
        );
        assert.equal(
          await page.evaluate(
            () => getComputedStyle(document.documentElement).overflow,
          ),
          "visible",
        );
        // Keyboard entry, then the two other ways out: the stage background
        // (top-left corner, away from the pills) and the close button.
        await trigger.focus();
        await page.keyboard.press("Enter");
        await page.locator("#reader-lightbox[open]").waitFor();
        await page.mouse.click(8, 8);
        await page
          .locator("#reader-lightbox[open]")
          .waitFor({ state: "hidden" });
        await trigger.click();
        await page.locator("[data-lightbox-close]").click();
        await page
          .locator("#reader-lightbox[open]")
          .waitFor({ state: "hidden" });
        assert.equal(
          await focused(page, "#g-diagram [data-lightbox-open]"),
          true,
        );
        return `${size.width}px wide`;
      },
    );

    await check(
      "D12",
      "Ctrl+K opens the palette from the body, lists suggestions and searches the gateway",
      async () => {
        await page.evaluate(() =>
          (document.activeElement as HTMLElement | null)?.blur?.(),
        );
        await openPalette(page);
        assert.equal(await focused(page, "#quick-search-input"), true);
        assert.equal(
          await page
            .locator("[data-quick-search-mode]")
            .evaluate((node) => getComputedStyle(node).display),
          "none",
          "the empty mode pill is not rendered before a search",
        );
        const suggestions = await paletteRows(page);
        assert.deepEqual(
          suggestions,
          [
            "Introduction",
            "Data model",
            "Guide",
            "Guide child",
            "Deep dive",
            "Even deeper",
            "Standalone",
          ],
          "the reading Locale's documents in nav order",
        );
        await page.keyboard.type("guide");
        await resultRow(page, "How do I reset a password?").waitFor();
        const rows = await paletteRows(page);
        assert.deepEqual(rows, [
          "Guide",
          "指南",
          "How do I reset a password?",
          "Platform API",
        ]);
        assert.equal(
          await page
            .locator(
              '#quick-search-results [role="option"][aria-selected="true"]',
            )
            .count(),
          1,
        );
        assert.equal(
          await page
            .locator("#quick-search-results mark")
            .first()
            .textContent(),
          "Guide",
        );
        assert.deepEqual(
          await page.locator(".quick-search-group-label").allTextContents(),
          ["Documents", "FAQ", "API references"],
        );
        return `${suggestions.length} suggestions; rows ${rows.join(" | ")}`;
      },
    );

    await check(
      "D13",
      "palette keyboard: ↑/↓ move the selection, Esc returns the focus, the trigger opens it",
      async () => {
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        assert.equal(
          await page
            .locator("#quick-search-input")
            .getAttribute("aria-activedescendant"),
          "quick-search-results-option-2",
        );
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("ArrowUp");
        assert.equal(
          await page
            .locator("#quick-search-input")
            .getAttribute("aria-activedescendant"),
          "quick-search-results-option-3",
          "↑ wraps to the last row",
        );
        await shot(page, "desktop-light-palette");
        await closePalette(page);
        assert.equal(
          await page.evaluate(
            () => getComputedStyle(document.documentElement).overflow,
          ),
          "visible",
        );
        await page
          .locator("[data-test='search-entry'][data-quick-search-open]")
          .focus();
        await page.keyboard.press("Enter");
        await page.locator("#quick-search[open]").waitFor();
        assert.equal(
          page.url(),
          GUIDE,
          "the header entry did not navigate to /search",
        );
        await closePalette(page);
        assert.equal(await focused(page, "[data-quick-search-open]"), true);
        await page.keyboard.press("Control+k");
        await page.locator("#quick-search[open]").waitFor();
        await page.keyboard.press("Control+k");
        await page.locator("#quick-search[open]").waitFor({ state: "hidden" });
        assert.deepEqual(desk.errors, []);
      },
    );

    await check(
      "D14",
      "palette: Enter opens the chosen row inside the entrypoint",
      async () => {
        await openPalette(page);
        await page.keyboard.type("reset");
        await resultRow(page, "How do I reset a password?").waitFor();
        const rows = await paletteRows(page);
        assert.ok(
          rows.includes("How do I reset a password?"),
          rows.join(" | "),
        );
        // ↑/↓ to the FAQ row (documents rank first), then open it.
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        assert.equal(
          await page
            .locator("#quick-search-input")
            .getAttribute("aria-activedescendant"),
          "quick-search-results-option-2",
        );
        await page.keyboard.press("Enter");
        await page.waitForURL(url(PUBLIC_SITE, "/en/faq/reset-password"));
        return page.url();
      },
    );

    await check(
      "D15",
      "palette: an unavailable gateway offers a retry; an empty answer hands off to the full page",
      async () => {
        await openPalette(page);
        await page.keyboard.type("boom");
        await page.locator('[data-quick-state="unavailable"]').waitFor();
        assert.equal(
          await page.locator('#quick-search-results [role="option"]').count(),
          0,
        );
        await page.locator("[data-quick-action='retry']").click();
        await page.locator('[data-quick-state="unavailable"]').waitFor();
        await page.fill("#quick-search-input", "zzz-empty");
        await page.locator('[data-quick-state="empty"]').waitFor();
        assert.equal(
          await page.locator("[data-quick-action='full']").getAttribute("href"),
          "/s/tree/search?q=zzz-empty",
        );
        await page.locator("[data-quick-action='full']").click();
        await page.waitForURL(/\/s\/tree\/search\?q=zzz-empty/);
        return "retry and the full-search hand-off work";
      },
    );

    await check(
      "D16",
      "the shortcut is left alone inside a text field",
      async () => {
        await page.locator("[data-search-input]").focus();
        await page.keyboard.press("Control+k");
        await sleep(250);
        assert.equal(await page.locator("#quick-search[open]").count(), 0);
        assert.equal(await focused(page, "[data-search-input]"), true);
      },
    );

    await check(
      "D17",
      "axe (desktop, light): search page; guide page with palette and lightbox open",
      async () => {
        const searchPage = await axe(page);
        await page.goto(GUIDE, { waitUntil: "load" });
        return `search page ${searchPage}; guide ${await scanSurfaces(page)}`;
      },
    );

    await desk.context.close();

    // =======================================================================
    // Desktop, dark
    // =======================================================================
    const dark = await newContext(
      { width: 1440, height: 900 },
      { mode: "dark" },
    );
    await dark.page.goto(GUIDE, { waitUntil: "load" });
    await check(
      "K01",
      "dark mode (1440): page, palette and lightbox on the dark palette, no overflow",
      async () => {
        assert.equal(
          await dark.page.locator("html").getAttribute("data-mode"),
          "dark",
        );
        assert.equal(await overflow(dark.page), 0);
        await shot(dark.page, "desktop-dark-page");
        await openPalette(dark.page);
        await dark.page.keyboard.type("guide");
        await dark.page
          .locator('#quick-search-results [role="option"]')
          .first()
          .waitFor();
        await shot(dark.page, "desktop-dark-palette");
        await closePalette(dark.page);
        await openLightbox(dark.page);
        await shot(dark.page, "desktop-dark-lightbox");
        await closeLightbox(dark.page);
        assert.deepEqual(dark.errors, []);
      },
    );
    await check(
      "K02",
      "axe in dark mode (1440): page, palette open, lightbox open",
      () => scanSurfaces(dark.page),
    );
    await dark.context.close();

    // =======================================================================
    // Mobile 390×844
    // =======================================================================
    const mobile = await newContext({ width: 390, height: 844 });
    const mpage = mobile.page;
    await mpage.goto(GUIDE, { waitUntil: "load" });

    await check(
      "M01",
      "390px: the reading page has no horizontal overflow",
      async () => {
        assert.equal(
          await mpage.locator("#reader-nav").isHidden(),
          true,
          "the desktop sidebar is hidden",
        );
        assert.equal(await overflow(mpage), 0);
        await shot(mpage, "mobile-light-page");
      },
    );

    await check(
      "M02",
      "390px: the drawer tree folds, Escape closes it and returns the focus",
      async () => {
        await mpage.locator("[data-drawer-open]").click();
        await mpage.locator("#reader-nav").waitFor({ state: "visible" });
        assert.equal(await overflow(mpage), 0);
        const drawerToggle =
          '#reader-nav [data-nav-node="guides"] > [data-nav-toggle]';
        await mpage.locator(drawerToggle).click();
        assert.equal(
          await mpage.locator(drawerToggle).getAttribute("aria-expanded"),
          "false",
        );
        assert.equal(await mpage.locator("#reader-nav-s2").isHidden(), true);
        assert.equal(await focused(mpage, drawerToggle), true);
        assert.equal(
          await mpage.evaluate((key) => sessionStorage.getItem(key), KEY),
          JSON.stringify(["guides"]),
        );
        await mpage.locator(drawerToggle).click();
        const toggleSize = await mpage
          .locator(
            '#reader-nav [data-nav-node="guide"] > .nav-parent-row > .nav-branch-toggle',
          )
          .evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return [Math.round(rect.width), Math.round(rect.height)];
          });
        assert.deepEqual(toggleSize, [30, 30]);
        await shot(mpage, "mobile-light-drawer");
        await mpage.keyboard.press("Escape");
        await mpage.locator("#reader-nav").waitFor({ state: "hidden" });
        assert.equal(
          await mpage.locator("[data-drawer-backdrop]").isVisible(),
          false,
          "the drawer backdrop hides with the drawer",
        );
        assert.equal(await focused(mpage, "[data-drawer-open]"), true);
        assert.equal(
          await mpage.evaluate((key) => sessionStorage.getItem(key), KEY),
          null,
        );
      },
    );

    await check(
      "M03",
      "axe at 390px with the navigation drawer open",
      async () => {
        await mpage.locator("[data-drawer-open]").click();
        await mpage.locator("#reader-nav").waitFor({ state: "visible" });
        const scan = await axe(mpage);
        await mpage.keyboard.press("Escape");
        await mpage.locator("#reader-nav").waitFor({ state: "hidden" });
        return scan;
      },
    );

    await check(
      "M04",
      "390px: the palette fits, searches and opens a row",
      async () => {
        await mpage
          .locator("[data-test='search-entry'][data-quick-search-open]")
          .click();
        await mpage.locator("#quick-search[open]").waitFor();
        assert.equal(
          await mpage.locator(".search-kbd").first().isVisible(),
          false,
          "the hint yields to the narrow header",
        );
        await mpage.keyboard.type("reset");
        await resultRow(mpage, "How do I reset a password?").waitFor();
        assert.equal(await overflow(mpage), 0);
        const box = await boxOf(mpage, ".quick-search-panel");
        assert(
          box.left >= 0 && box.right <= 390,
          `panel inside the viewport: ${JSON.stringify(box)}`,
        );
        await shot(mpage, "mobile-light-palette");
        await mpage.keyboard.press("ArrowDown");
        await mpage.keyboard.press("ArrowDown");
        await mpage.keyboard.press("Enter");
        await mpage.waitForURL(url(PUBLIC_SITE, "/en/faq/reset-password"));
        return `panel ${box.width}px wide`;
      },
    );

    await check(
      "M05",
      "390px: the lightbox fits and the `#` controls work by keyboard",
      async () => {
        await mpage.goto(GUIDE, { waitUntil: "load" });
        await mpage.locator("#g-diagram [data-lightbox-open]").click();
        await mpage.locator("#reader-lightbox[open]").waitFor();
        assert.equal(await overflow(mpage), 0);
        const box = await boxOf(mpage, ".reader-lightbox-panel");
        assert(
          box.left >= 0 && box.right <= 390,
          `panel inside the viewport: ${JSON.stringify(box)}`,
        );
        await shot(mpage, "mobile-light-lightbox");
        await closeLightbox(mpage);
        const anchor = mpage.locator("#g-overview [data-copy-anchor]");
        const target = await anchor.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        });
        assert(
          target.width >= 24 && target.height >= 24,
          `anchor control ${JSON.stringify(target)}`,
        );
        await anchor.focus();
        assert.equal(
          await focused(mpage, "#g-overview [data-copy-anchor]"),
          true,
          "the anchor takes focus before Enter",
        );
        await mpage.keyboard.press("Enter");
        await mpage.locator("#reader-toast.is-visible").waitFor();
        assert.equal(
          await mpage.evaluate(
            () =>
              (window as unknown as { __clipboard: string[] }).__clipboard.at(
                -1,
              ) ?? "",
          ),
          `${GUIDE}#g-overview`,
        );
      },
    );

    await check(
      "M06",
      "390px: the TOC drawer follows the reading position",
      async () => {
        // A lightbox left open by a failed earlier check must not mask this one.
        if (await mpage.locator("#reader-lightbox[open]").count()) {
          await mpage.keyboard.press("Escape");
          await mpage
            .locator("#reader-lightbox[open]")
            .waitFor({ state: "hidden" });
        }
        await mpage.evaluate(() =>
          document
            .getElementById("g-verify")
            ?.scrollIntoView({ block: "start" }),
        );
        await sleep(350);
        await mpage.locator("[data-toc-open]").click();
        await mpage.locator("#toc-drawer").waitFor({ state: "visible" });
        assert.equal(
          await mpage
            .locator('#toc-drawer [data-toc-id="g-verify"]')
            .getAttribute("aria-current"),
          "location",
        );
        const background = await mpage
          .locator('#toc-drawer [data-toc-id="g-verify"]')
          .evaluate((element) => getComputedStyle(element).backgroundColor);
        assert.notEqual(
          background,
          "rgba(0, 0, 0, 0)",
          "the active row is highlighted",
        );
        await shot(mpage, "mobile-light-toc-drawer");
        await mpage.keyboard.press("Escape");
        await mpage.locator("#toc-drawer").waitFor({ state: "hidden" });
        assert.equal(
          await mpage.locator("[data-toc-backdrop]").isVisible(),
          false,
          "the TOC backdrop hides with the drawer (a stuck one intercepts every click)",
        );
        assert.equal(await focused(mpage, "[data-toc-open]"), true);
      },
    );

    await check(
      "M07",
      "axe at 390px (light): page, palette open, lightbox open",
      async () => {
        // Same guard: a leftover gallery would eat every click below.
        if (await mpage.locator("#reader-lightbox[open]").count()) {
          await mpage.keyboard.press("Escape");
          await mpage
            .locator("#reader-lightbox[open]")
            .waitFor({ state: "hidden" });
        }
        await scrollReader(mpage, "top");
        const scan = await scanSurfaces(mpage);
        assert.deepEqual(mobile.errors, []);
        return scan;
      },
    );
    await mobile.context.close();

    const mobileDark = await newContext(
      { width: 390, height: 844 },
      { mode: "dark" },
    );
    await mobileDark.page.goto(GUIDE, { waitUntil: "load" });
    await check(
      "M08",
      "390px dark: page, palette and lightbox (axe, no overflow)",
      async () => {
        assert.equal(
          await mobileDark.page.locator("html").getAttribute("data-mode"),
          "dark",
        );
        const scan = await scanSurfaces(mobileDark.page);
        await openPalette(mobileDark.page);
        await shot(mobileDark.page, "mobile-dark-palette");
        await closePalette(mobileDark.page);
        await openLightbox(mobileDark.page);
        await shot(mobileDark.page, "mobile-dark-lightbox");
        await closeLightbox(mobileDark.page);
        return scan;
      },
    );
    await mobileDark.context.close();

    // =======================================================================
    // The other four templates × light/dark × 1440/390
    // =======================================================================
    for (const site of TEMPLATE_SITES) {
      for (const mode of ["light", "dark"] as const) {
        for (const viewport of [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ]) {
          const label = `${site.template} ${mode} ${viewport.width}`;
          await check(
            `T ${label}`,
            "template matrix: tree folds; palette and lightbox open (axe, no overflow)",
            async () => {
              const run = await newContext(viewport, {
                mode,
                scope: site.mountPrefix,
              });
              try {
                const target = run.page;
                await target.goto(url(site, "/en/guide"), {
                  waitUntil: "load",
                });
                assert.equal(
                  await target.locator("html").getAttribute("data-template"),
                  site.template,
                );
                assert.equal(
                  await target.locator("html").getAttribute("data-mode"),
                  mode,
                );
                if (viewport.width > 768) {
                  await target.locator(startButton).click();
                  assert.equal(
                    await target
                      .locator(startButton)
                      .getAttribute("aria-expanded"),
                    "false",
                    "the Folder folds",
                  );
                }
                const scan = await scanSurfaces(target);
                assert.deepEqual(run.errors, []);
                return scan;
              } finally {
                await run.context.close();
              }
            },
          );
        }
      }
    }

    // =======================================================================
    // Restricted Site
    // =======================================================================
    await check(
      "R01",
      "restricted: an anonymous reader gets the login page, never the tree or the palette",
      async () => {
        const anonymous = await browser.newContext({
          viewport: { width: 1440, height: 900 },
        });
        try {
          const anonymousPage = await anonymous.newPage();
          const response = await anonymousPage.goto(
            url(RESTRICTED_SITE, "/en/guide"),
            {
              waitUntil: "load",
            },
          );
          assert.equal(response?.status(), 401);
          assert.match(
            (await anonymousPage.locator("h1").textContent()) ?? "",
            /需要登录/,
          );
          assert.equal(await anonymousPage.locator("#quick-search").count(), 0);
          assert.equal(
            await anonymousPage.locator("[data-nav-toggle]").count(),
            0,
          );
          assert.equal(
            await anonymousPage.locator("text=Troubleshoot").count(),
            0,
            "no published content",
          );
        } finally {
          await anonymous.close();
        }
      },
    );

    const reader = await newContext(
      { width: 1440, height: 900 },
      { scope: RESTRICTED_SITE.mountPrefix, session: true },
    );
    await check(
      "R02",
      "restricted: a signed-in reader searches through the gateway",
      async () => {
        await reader.page.goto(url(RESTRICTED_SITE, "/en/guide"), {
          waitUntil: "load",
        });
        await openPalette(reader.page);
        await reader.page.keyboard.type("guide");
        await resultRow(reader.page, "How do I reset a password?").waitFor();
        assert.deepEqual(await paletteRows(reader.page), [
          "Guide",
          "指南",
          "How do I reset a password?",
          "Platform API",
        ]);
        return axe(reader.page);
      },
    );
    await check(
      "R03",
      "restricted: losing the session turns the next search into a login notice with zero rows",
      async () => {
        await reader.context.clearCookies();
        await reader.page.fill("#quick-search-input", "reset");
        await reader.page.locator('[data-quick-state="needs-login"]').waitFor();
        assert.equal(
          await reader.page
            .locator('#quick-search-results [role="option"]')
            .count(),
          0,
        );
        assert.equal(
          (
            await reader.page.locator("#quick-search-results").textContent()
          )?.includes("reset a password"),
          false,
          "no result title leaks",
        );
        await shot(reader.page, "restricted-needs-login");
        await reader.page.locator("[data-quick-action='reload']").click();
        await reader.page.waitForURL(url(RESTRICTED_SITE, "/en/guide"));
        assert.match(
          (await reader.page.locator("h1").textContent()) ?? "",
          /需要登录/,
        );
      },
    );
    await reader.context.close();

    // =======================================================================
    // Static fixture build: the local-index mode
    // =======================================================================
    const fixtureOrigin = `http://127.0.0.1:${staticSite.port}`;
    const local = await newContext({ width: 1440, height: 900 });
    await check(
      "S01",
      "static build: the serialized index is fetched lazily and the palette searches it",
      async () => {
        const index = await fetch(`${fixtureOrigin}/search-index.json`);
        assert.equal(index.status, 200);
        const entries = (await index.json()) as Array<{
          kind: string;
          title: string;
        }>;
        assert.ok(entries.length > 8);
        const requested: string[] = [];
        local.page.on(
          "request",
          (request) => void requested.push(request.url()),
        );
        await local.page.goto(`${fixtureOrigin}/en/v1/user-guide`, {
          waitUntil: "load",
        });
        assert.equal(
          requested.some((request) => request.endsWith("/search-index.json")),
          false,
          "nothing is fetched before the palette opens",
        );
        await openPalette(local.page);
        assert.deepEqual(await paletteRows(local.page), [
          "Getting Started",
          "User Guide",
          "Create a user",
        ]);
        assert.equal(
          await local.page.locator("[data-quick-search-full]").count(),
          0,
          "no link to a search page without a service",
        );
        await local.page.keyboard.type("user");
        await resultRow(local.page, "获取用户列表").waitFor();
        const rows = await paletteRows(local.page);
        assert.ok(rows.includes("Create a user"), rows.join(" | "));
        assert.ok(
          rows.some((row) => row.includes("用户")),
          `API endpoints are searchable: ${rows.join(" | ")}`,
        );
        assert.ok(
          requested.some((request) => request.endsWith("/search-index.json")),
          "the index was fetched on first search",
        );
        assert.equal(
          await local.page
            .locator("#quick-search-results mark")
            .first()
            .textContent(),
          "User",
        );
        await shot(local.page, "static-local-palette");
        return `${entries.length} index entries; rows ${rows.slice(0, 5).join(" | ")}`;
      },
    );
    await check(
      "S02",
      "static build: Enter opens the row; `#` controls and zoom triggers enhance the page (axe)",
      async () => {
        await local.page.keyboard.press("Enter");
        await local.page.waitForLoadState("load");
        const headings = await local.page
          .locator(".kdoc-body :is(h2,h3,h4)[id]")
          .count();
        assert.equal(
          await local.page.locator("[data-copy-anchor]").count(),
          headings,
          "one `#` control per h2–h4",
        );
        const images = await local.page
          .locator("figure.kdoc-image img.kdoc-image-img")
          .count();
        if (images > 0) {
          // Astro 7/Vite 8 may execute the deferred enhancement module just
          // after `load`; wait for the progressive control instead of racing it.
          await local.page.waitForFunction(
            (expected) =>
              document.querySelectorAll("[data-lightbox-open]").length >=
              expected,
            images,
            { timeout: 5000 },
          );
        }
        assert.equal(
          await local.page.locator("[data-lightbox-open]").count(),
          images,
        );
        if (images > 0) {
          await local.page.locator("[data-lightbox-open]").first().click();
          await local.page.locator("#reader-lightbox[open]").waitFor();
          await closeLightbox(local.page);
        }
        const scan = await axe(local.page);
        assert.deepEqual(local.errors, []);
        return `${headings} headings, ${images} zoom triggers; ${scan}`;
      },
    );
    await local.context.close();
  } finally {
    await browser.close();
    await stack?.stop();
    await staticSite.close();
    fs.writeFileSync(
      reportPath,
      `${JSON.stringify({ date: new Date().toISOString(), results }, null, 2)}\n`,
    );
  }

  const failed = results.filter((result) => result.status === "FAIL");
  console.log(
    `\n${results.length - failed.length} PASS / ${failed.length} FAIL of ${results.length} checks`,
  );
  console.log(`report: ${path.relative(repoRoot, reportPath)}`);
  console.log(`screenshots: ${path.relative(repoRoot, screenshotDir)}/`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
